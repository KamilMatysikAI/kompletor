// Wysyłka wiadomości do klienta z karty zamówienia: jedna wiadomość na formularz, od razu (jak mail próbny z Ustawień
// → Poczta), przez skrzynkę firmy, z „Odpowiedz do” sklepu. Odpowiedź klienta przychodzi na skrzynkę firmy, nie do
// Kompletora. Kanał „wiadomość Allegro” (lib/wiadomosci/kanaly.ts) idzie tą samą drogą bez dziennika maili i limitu
// godzinowego poczty: limit robi osłona adaptera konta, a stan i historia są te same.
//
// Kolejność: uprawnienie `zamowienia.wiadomosci` → zamówienie firmy i konto w trybie pracy (bramka karty; konto
// „Tylko podgląd” nie wysyła) → treść (jedna linia tematu, bez „[uzupełnij: …]”) → klucz danych klientów (treść leży
// zaszyfrowana) → kanał (poczta firmy włączona, adres e-mail w danych zamówienia) → limit godzinowy poczty firmy →
// zajęcie: wiersz OrderMessage SENDING z unikalnym kluczem formularza PRZED wywołaniem serwera (drugie kliknięcie albo
// drugie okno z tym samym formularzem nie wyśle drugi raz) i MailDelivery „wiadomosc:<id>” → wysyłka → wynik.
// Bez ponowień: nieudaną wysyłkę osoba ponawia sama (nowy formularz), zerwaną po wysłaniu treści oznaczamy jako niepewną.
import { randomBytes } from 'node:crypto'
import { Prisma, type PrismaClient } from '@prisma/client'
import { bramkaKarty } from '../karta/bramka'
import { kluczWiadomosciJest, zaszyfrujWiadomosc } from '../klienci/wiadomosc'
import { organizationIdOf } from '../db'
import { maskujAdresyWTekscie, type TransportPoczty } from '../maile/transport'
import type { PocztaFirmy } from '../poczta/ustawienia'
import { kontekstKontaKanalu, ustawieniaMarki } from '../poczta/marka'
import { limitGodzinyWolny, zakoncz, type WynikPrzebiegu } from '../poczta/wysylka'
import type { Env } from '../sekrety'
import { czyKodKanalu, KANAL, KANAL_SPRZEDAZY, mailZTresci, type DepsKanalu, type KodKanalu } from './kanaly'
import { stanWiadomosci } from './lista'
import { jednaLinia, MAKS_TEMATU, MAKS_TRESCI, normalizujTresc, ZNACZNIK_LUKI } from './zmienne'

type Db = PrismaClient

export const UPRAWNIENIE_WIADOMOSCI = 'zamowienia.wiadomosci'
export const KIND_WIADOMOSCI = 'wiadomosc'
const KLUCZ_RE = /^[a-z0-9]{16,64}$/

/** Jednorazowy klucz formularza (ukryte pole); nowy przy każdym wyświetleniu karty. */
export function nowyKluczFormularza(): string {
  return randomBytes(16).toString('hex')
}

export interface ZlecenieWiadomosci {
  orderId: unknown
  klucz: unknown
  szablonId: unknown
  temat: unknown
  tresc: unknown
  /** kanał z formularza; brak = e-mail (formularz sprzed wyboru kanału). */
  kanal?: unknown
  userId: string
  uprawnienia: ReadonlySet<string>
}

export type WynikWiadomosci =
  | { ok: true; stan: 'SENT'; maska: string }
  /** ten sam formularz wysłany wcześniej (drugie kliknięcie): nic nie wyszło drugi raz. */
  | { ok: true; stan: 'JUZ'; maska: string | null }
  /** W_TOKU: ten sam formularz jest właśnie wysyłany (pierwsze kliknięcie jeszcze trwa). */
  | { ok: false; stan: 'ODMOWA' | 'FAILED' | 'UNCERTAIN' | 'W_TOKU'; blad: string }

export interface DepsWiadomosci extends Pick<DepsKanalu, 'registry' | 'secrets' | 'fetch'> {
  transport?: (cfg: PocztaFirmy['smtp']) => TransportPoczty
  env?: Env
  now?: () => Date
}

const odmowa = (blad: string): WynikWiadomosci => ({ ok: false, stan: 'ODMOWA', blad })

const NIEPEWNA_KANAL = 'Połączenie z kanałem sprzedaży zerwane po wysłaniu: wiadomość mogła dojść. Sprawdź wiadomości kupującego w kanale (np. Centrum wiadomości Allegro), zanim wyślesz drugi raz'
const NIEPEWNA = 'Połączenie z serwerem poczty zerwane po wysłaniu treści: wiadomość mogła dojść. Sprawdź w skrzynce nadawczej firmy, zanim wyślesz drugi raz.'

/**
 * Wynik ponownego przesłania formularza, który już ma próbę: zależy od stanu tej próby, bez kolejnej wysyłki.
 * Wysłana = „już wyszła”; w toku = poczekaj; nieudana = jej błąd (nowa próba to świadome ponowne wysłanie z karty);
 * niepewna albo porzucona w toku = „mogła dojść”, bez zielonego sukcesu.
 */
export function wynikPoprzedniejProby(r: { state: string; recipient: string | null; error: string | null; createdAt: Date; channel?: string | null }, now: Date): WynikWiadomosci {
  if (r.state === 'SENT') return { ok: true, stan: 'JUZ', maska: r.recipient }
  const stan = stanWiadomosci(r.state, r.createdAt, now)
  if (stan === 'SENDING') return { ok: false, stan: 'W_TOKU', blad: 'Ta wiadomość jest właśnie wysyłana (drugie kliknięcie nic nie wysłało): odśwież kartę za chwilę i sprawdź wynik w historii wiadomości.' }
  if (stan === 'FAILED') {
    const powod = r.error ? ` (${maskujAdresyWTekscie(r.error)})` : ''
    return { ok: false, stan: 'FAILED', blad: `Ta wiadomość nie wyszła przy pierwszej próbie${powod}; drugie kliknięcie nic nie wysłało. Żeby spróbować jeszcze raz, napisz ją ponownie z karty: to będzie nowa próba.` }
  }
  // wiadomość w kanale sprzedaży: „sprawdź w kanale”, nie tekst o serwerze poczty
  const niepewna = r.channel && r.channel !== 'EMAIL' ? `${NIEPEWNA_KANAL}.` : NIEPEWNA
  return { ok: false, stan: 'UNCERTAIN', blad: `${niepewna} Drugie kliknięcie nic nie wysłało.` }
}

/** Kanał z formularza: znany kod albo e-mail (formularz bez wyboru). Wiadomość w kanale tylko dla jego zamówień. */
export function kanalZFormularza(v: unknown, channel: string): KodKanalu | null {
  if (v === undefined || v === null || v === '') return 'EMAIL'
  if (!czyKodKanalu(v)) return null
  if (v !== 'EMAIL' && KANAL_SPRZEDAZY[channel as keyof typeof KANAL_SPRZEDAZY] !== v) return null
  return v
}

/** Temat i treść z formularza po sprawdzeniu; błąd = tekst dla osoby. */
export function sprawdzTresc(tematWe: unknown, trescWe: unknown, maksTresci: number = MAKS_TRESCI): { ok: true; temat: string; tresc: string } | { ok: false; blad: string } {
  const temat = jednaLinia(String(tematWe ?? ''))
  const tresc = normalizujTresc(String(trescWe ?? ''))
  if (!temat || temat.length > MAKS_TEMATU) return { ok: false, blad: `Temat: od 1 do ${MAKS_TEMATU} znaków.` }
  if (!tresc || tresc.length > maksTresci) return { ok: false, blad: `Treść: od 1 do ${maksTresci} znaków${maksTresci < MAKS_TRESCI ? ' (limit kanału)' : ''}.` }
  if (temat.includes(ZNACZNIK_LUKI) || tresc.includes(ZNACZNIK_LUKI)) return { ok: false, blad: 'W wiadomości zostało „[uzupełnij: …]”: wpisz brakującą informację albo usuń to miejsce.' }
  if (/\{\{|\}\}/.test(temat) || /\{\{|\}\}/.test(tresc)) return { ok: false, blad: 'W wiadomości zostały nawiasy {{…}}: zmienne wstawia wybór szablonu, w gotowej treści wpisz zwykły tekst.' }
  return { ok: true, temat, tresc }
}

export async function wyslijWiadomosc(db: Db, z: ZlecenieWiadomosci, deps: DepsWiadomosci = {}): Promise<WynikWiadomosci> {
  const organizationId = organizationIdOf(db)
  const env = deps.env ?? process.env
  const now = (deps.now ?? (() => new Date()))()
  if (!z.uprawnienia.has(UPRAWNIENIE_WIADOMOSCI)) return odmowa('Brak uprawnienia do wysyłania wiadomości do klienta.')
  const klucz = String(z.klucz ?? '')
  if (!KLUCZ_RE.test(klucz)) return odmowa('Formularz wygasł: otwórz kartę zamówienia ponownie.')
  // drugie kliknięcie tego samego formularza: wynik pierwszego, bez kolejnej wysyłki
  const POPRZEDNIA = { state: true, recipient: true, error: true, createdAt: true, channel: true } as const
  const byla = await db.orderMessage.findFirst({ where: { formKey: klucz }, select: POPRZEDNIA })
  if (byla) return wynikPoprzedniejProby(byla, now)

  const b = await bramkaKarty(db, z.orderId, (id) => db.order.findUnique({ where: { id }, select: { id: true, channel: true, channelAccountId: true, externalId: true } }), env)
  if (!b.ok) return odmowa(b.blad)
  const kodKanalu = kanalZFormularza(z.kanal, b.o.channel)
  if (!kodKanalu) return odmowa('Tym kanałem nie da się napisać do klienta tego zamówienia.')
  const kanal = KANAL[kodKanalu]
  const email = kodKanalu === 'EMAIL'
  const t = sprawdzTresc(z.temat, z.tresc, kanal.maksTresci)
  if (!t.ok) return odmowa(t.blad)
  if (!kluczWiadomosciJest(env)) return odmowa('Brak klucza szyfrowania danych klientów na tej instalacji: wiadomości nie da się bezpiecznie zapisać, więc nie wychodzi.')

  const szablonId = String(z.szablonId ?? '')
  const szablon = szablonId ? await db.orderMessageTemplate.findFirst({ where: { id: szablonId, enabled: true }, select: { id: true, name: true } }) : null
  const p = await kanal.przygotuj(db, env, { orderId: b.o.id, channel: b.o.channel, channelAccountId: b.o.channelAccountId, externalId: b.o.externalId }, { transport: deps.transport, registry: deps.registry, secrets: deps.secrets, fetch: deps.fetch })
  if (!p.ok) return odmowa(p.blad)
  // limit godzinowy i dziennik dostarczeń są pocztowe; kanał sprzedaży ma limit konta w osłonie adaptera
  if (email && !(await limitGodzinyWolny(db, now))) return odmowa('Limit maili firmy na tę godzinę wyczerpany: spróbuj za kilkanaście minut.')

  // zajęcie przed wywołaniem serwera: unikalny klucz formularza w firmie
  const id = `w${randomBytes(12).toString('hex')}`
  try {
    await db.orderMessage.create({
      data: {
        id,
        orderId: b.o.id,
        channel: kodKanalu,
        formKey: klucz,
        templateId: szablon?.id ?? null,
        templateName: szablon?.name ?? null,
        subject: t.temat,
        ...zaszyfrujWiadomosc(env, organizationId, id, t.tresc),
        recipient: p.gotowy.maska,
        state: 'SENDING',
        actorId: `user:${z.userId}`,
      },
    })
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const r = await db.orderMessage.findFirst({ where: { formKey: klucz }, select: POPRZEDNIA })
      // wiersz zajęty równolegle; brak odczytu (RLS, wyścig z czyszczeniem) = nic nie wiemy, więc „w toku”, nie sukces
      return r ? wynikPoprzedniejProby(r, now) : { ok: false, stan: 'W_TOKU', blad: 'Ta wiadomość jest właśnie wysyłana (drugie kliknięcie nic nie wysłało): odśwież kartę za chwilę.' }
    }
    throw e
  }
  const delivery = email ? await db.mailDelivery.create({ data: { dedupeKey: `${KIND_WIADOMOSCI}:${id}`, kind: KIND_WIADOMOSCI, state: 'SENDING', attempts: 1, lastAttemptAt: now, recipient: p.gotowy.maska }, select: { id: true } }) : null
  if (delivery) await db.orderMessage.update({ where: { id }, data: { mailDeliveryId: delivery.id } })

  let res: Awaited<ReturnType<typeof p.gotowy.wyslij>>
  try {
    res = await p.gotowy.wyslij({ temat: t.temat, tresc: t.tresc }, id)
  } catch (e) {
    // wyjątek poza transportem (transport sam klasyfikuje błędy serwera): mail mógł wyjść, bez ponowienia
    res = { kind: 'UNCERTAIN', error: e instanceof Error ? e.name : 'błąd wysyłki' }
  }
  // stan wiadomości najpierw: błąd zapisu dostarczenia niżej nie może zostawić wysłanej wiadomości „w trakcie wysyłki”
  const blad = res.kind === 'SENT' ? null : maskujAdresyWTekscie(res.error).slice(0, 300)
  if (res.kind === 'SENT') await db.orderMessage.update({ where: { id }, data: { state: 'SENT', sentAt: now } })
  else await db.orderMessage.update({ where: { id }, data: { state: res.kind === 'UNCERTAIN' ? 'UNCERTAIN' : 'FAILED', error: blad } })
  // zapis MailDelivery, alerty i wyłączenie poczty przy złym loginie: wspólne z wysyłką z planu
  const out: WynikPrzebiegu = { skipped: null, sent: 0, retry: 0, failed: 0, uncertain: 0, waiting: 0, skippedPlans: 0, stale: 0, deferred: 0, errors: [], disabled: false }
  if (delivery) try {
    await zakoncz(db, { deliveryId: delivery.id, planId: null, ref: b.o.id, nazwa: 'Wiadomość do klienta', maska: p.gotowy.maska }, 1, res, now, out)
    // wiadomości z karty nie ponawia worker: ponowienie robi osoba nowym formularzem
    if (res.kind !== 'SENT') await db.mailDelivery.updateMany({ where: { id: delivery.id }, data: { nextAttemptAt: null } })
  } catch (e) {
    // wynik dla osoby zależy od serwera poczty, nie od tego zapisu (MailDelivery bez planu i tak nie wraca do ponowień)
    console.error('wiadomość do klienta: zapis dostarczenia nieudany', e instanceof Error ? e.name : 'błąd')
  }

  if (res.kind === 'SENT') return { ok: true, stan: 'SENT', maska: p.gotowy.maska }
  if (!email) {
    if (res.kind === 'UNCERTAIN') return { ok: false, stan: 'UNCERTAIN', blad: `${NIEPEWNA_KANAL} (${blad}).` }
    return { ok: false, stan: 'FAILED', blad: `Wiadomość nie wyszła: ${blad}${res.kind === 'RETRY' ? '; spróbuj ponownie za chwilę' : ''}.` }
  }
  if (res.kind === 'UNCERTAIN') return { ok: false, stan: 'UNCERTAIN', blad: NIEPEWNA }
  const powod =
    res.kind === 'AUTH'
      ? 'serwer poczty odrzucił login albo hasło; wysyłka maili firmy wyłączona do poprawy w Ustawienia → Komunikacja i poczta → Poczta'
      : res.kind === 'KONFIGURACJA'
        ? 'serwer poczty nie przyjmuje maili przy obecnych ustawieniach; wysyłka maili firmy wyłączona do poprawy w Ustawienia → Komunikacja i poczta → Poczta'
        : res.kind === 'REJECTED'
          ? `serwer poczty odrzucił wiadomość (${blad})`
          : `serwer poczty nie przyjął wiadomości (${blad}); spróbuj ponownie za chwilę`
  return { ok: false, stan: 'FAILED', blad: `Wiadomość nie wyszła: ${powod}.` }
}

/**
 * Podgląd wiadomości przed wysyłką: temat, HTML i tekst w układzie maili firmy (marka sklepu z Ustawień → Poczta).
 * Bez adresu klienta i bez odczytu danych klienta; ostrzeżenia, gdy treść nie przejdzie sprawdzenia przed wysyłką.
 */
export async function podgladWiadomosci(db: Db, orderId: string, temat: unknown, tresc: unknown, kanalWe?: unknown): Promise<{ ok: true; temat: string; html: string; tekst: string; ostrzezenie: string | null } | { ok: false; blad: string }> {
  organizationIdOf(db)
  const o = await db.order.findUnique({ where: { id: String(orderId) }, select: { channel: true, channelAccountId: true } })
  if (!o) return { ok: false, blad: 'Nie ma takiego zamówienia.' }
  const tt = jednaLinia(String(temat ?? ''))
  const tr = normalizujTresc(String(tresc ?? ''))
  if (!tt && !tr) return { ok: false, blad: 'Wpisz temat i treść, żeby zobaczyć podgląd.' }
  const kod = kanalZFormularza(kanalWe, o.channel)
  if (!kod) return { ok: false, blad: 'Tym kanałem nie da się napisać do klienta tego zamówienia.' }
  if (!KANAL[kod].html) {
    // kanał sprzedaży: kupujący dostaje sam tekst, bez nagłówka i stopki maila
    const s = sprawdzTresc(tt, tr, KANAL[kod].maksTresci)
    return { ok: true, temat: tt || '(bez tematu)', html: '', tekst: tr || '(bez treści)', ostrzezenie: s.ok ? ostrzezenieKanalu(tr) : s.blad }
  }
  const { kontekst } = await kontekstKontaKanalu(db, await ustawieniaMarki(db), o.channel, o.channelAccountId)
  const m = mailZTresci({ temat: tt || '(bez tematu)', tresc: tr || '(bez treści)' }, kontekst)
  const s = sprawdzTresc(tt, tr)
  return { ok: true, temat: m.temat, html: m.html, tekst: m.tekst, ostrzezenie: s.ok ? null : s.blad }
}

const ADRES_RE = /\b(https?:\/\/|www\.)\S+|[^\s@]+@[^\s@]+\.[a-z]{2,}/i

/**
 * Zasady Allegro dla wiadomości od sprzedawcy: bez kierowania poza Allegro (adresy stron, e-maile). Kompletor nie
 * blokuje treści (Allegro filtruje samo), tylko ostrzega w podglądzie.
 */
export function ostrzezenieKanalu(tresc: string): string | null {
  return ADRES_RE.test(tresc) ? 'W treści jest adres strony albo e-mail: Allegro może zatrzymać wiadomość, która kieruje kupującego poza Allegro.' : null
}
