// Konto hostingu firmy. Instalacja prowadzona dla wielu firm (hosting albo agencja) zapisuje tu przez API
// operatora stan konta firmy, pakiet do pokazania i limity. Firma BEZ wpisu (każdy self-host) = żadnych limitów i żadnej
// zmiany zachowania: każda funkcja niżej dla `null` zwraca „bez skutku”.
//
// Skutki stanów (kontrakt `docs/api-operatora.md`):
//   trial, past_due — baner z terminem; active — nic; suspended — panel tylko do odczytu i eksportu (klient bazy panelu
//   z `default_transaction_read_only`, lib/panel/kontekst.ts i lib/stanowisko/sesja-api.ts), nadawanie i etykiety
//   wstrzymane także w workerze (osłona integracji, lib/integracje/oslona.ts), kanały dalej przyjmują zamówienia;
//   closed — brak logowania (lib/auth/sesje.ts, aktywne przynależności), dane zostają.
// Przekroczony limit = ostrzeżenie na banerze i pole `przekroczenia` dla operatora, bez blokady.
import type { HostingAccount, Prisma, PrismaClient } from '@prisma/client'

export const STANY_HOSTINGU = ['trial', 'active', 'past_due', 'suspended', 'closed'] as const
export type StanHostingu = (typeof STANY_HOSTINGU)[number]

export const MAX_LIMIT = 10_000_000
export const MAX_PAKIET = 60
export const MAX_KOMUNIKAT = 500

export interface LimityHostingu {
  zamowieniaNaMiesiac: number | null
  uzytkownicy: number | null
  kontaKanalow: number | null
}

/** Konto bez dat zapisu: to, co operator zapisuje i co trafia do historii firmy. */
export interface KontoHostinguDane {
  stan: StanHostingu
  pakiet: string | null
  limity: LimityHostingu
  koniecProby: string | null
  terminPlatnosci: string | null
  komunikat: string | null
}

export interface KontoHostinguApi extends KontoHostinguDane {
  utworzone: string
  zmienione: string
}

export class HostingInputError extends Error {
  constructor(
    message: string,
    readonly pole: string,
  ) {
    super(message)
    this.name = 'HostingInputError'
  }
}

export const jestStanem = (v: unknown): v is StanHostingu => typeof v === 'string' && (STANY_HOSTINGU as readonly string[]).includes(v)

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function tekst(v: unknown, pole: string, max: number): string | null {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') throw new HostingInputError(`Pole ${pole} musi być tekstem albo null`, pole)
  // bez znaków sterujących (komunikat trafia na baner panelu)
  const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  if (t.length > max) throw new HostingInputError(`Pole ${pole} może mieć najwyżej ${max} znaków`, pole)
  return t || null
}

function limit(v: unknown, pole: string): number | null {
  if (v === undefined || v === null) return null
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_LIMIT) throw new HostingInputError(`Pole ${pole} musi być liczbą całkowitą 0–${MAX_LIMIT} albo null`, pole)
  return v
}

function data(v: unknown, pole: string): string | null {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v)) throw new HostingInputError(`Pole ${pole} musi być datą ISO albo null`, pole)
  const d = new Date(v)
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2200) throw new HostingInputError(`Pole ${pole} musi być datą ISO albo null`, pole)
  return d.toISOString()
}

const POLA = new Set(['stan', 'pakiet', 'limity', 'koniecProby', 'terminPlatnosci', 'komunikat'])
const POLA_LIMITOW = new Set(['zamowieniaNaMiesiac', 'uzytkownicy', 'kontaKanalow'])

/** Treść PUT konta (kontrakt 4.4): pełny obiekt, pola pominięte = null, nieznane pola = błąd. */
export function parseKontoHostingu(body: unknown): KontoHostinguDane {
  if (!isObj(body)) throw new HostingInputError('Treść musi być obiektem JSON', '')
  for (const k of Object.keys(body)) if (!POLA.has(k)) throw new HostingInputError(`Nieznane pole ${k}`, k)
  if (!jestStanem(body['stan'])) throw new HostingInputError(`Pole stan musi być jednym z: ${STANY_HOSTINGU.join(', ')}`, 'stan')
  const l = body['limity']
  if (l !== undefined && l !== null && !isObj(l)) throw new HostingInputError('Pole limity musi być obiektem albo null', 'limity')
  const lim = isObj(l) ? l : {}
  for (const k of Object.keys(lim)) if (!POLA_LIMITOW.has(k)) throw new HostingInputError(`Nieznane pole limity.${k}`, `limity.${k}`)
  return {
    stan: body['stan'],
    pakiet: tekst(body['pakiet'], 'pakiet', MAX_PAKIET),
    limity: {
      zamowieniaNaMiesiac: limit(lim['zamowieniaNaMiesiac'], 'limity.zamowieniaNaMiesiac'),
      uzytkownicy: limit(lim['uzytkownicy'], 'limity.uzytkownicy'),
      kontaKanalow: limit(lim['kontaKanalow'], 'limity.kontaKanalow'),
    },
    koniecProby: data(body['koniecProby'], 'koniecProby'),
    terminPlatnosci: data(body['terminPlatnosci'], 'terminPlatnosci'),
    komunikat: tekst(body['komunikat'], 'komunikat', MAX_KOMUNIKAT),
  }
}

/** Wiersz bazy → dane konta (stan spoza listy, np. ręczny SQL bez CHECK, czytamy jako `suspended`: bezpieczniej). */
export function daneZWiersza(r: HostingAccount): KontoHostinguDane {
  return {
    stan: jestStanem(r.stan) ? r.stan : 'suspended',
    pakiet: r.pakiet,
    limity: { zamowieniaNaMiesiac: r.limitZamowienMiesiac, uzytkownicy: r.limitUzytkownikow, kontaKanalow: r.limitKontKanalow },
    koniecProby: r.koniecProby?.toISOString() ?? null,
    terminPlatnosci: r.terminPlatnosci?.toISOString() ?? null,
    komunikat: r.komunikat,
  }
}

export function apiZWiersza(r: HostingAccount): KontoHostinguApi {
  return { ...daneZWiersza(r), utworzone: r.createdAt.toISOString(), zmienione: r.updatedAt.toISOString() }
}

/** Dane konta → pola wiersza (bez organizationId). */
export function wierszZDanych(d: KontoHostinguDane) {
  return {
    stan: d.stan,
    pakiet: d.pakiet,
    limitZamowienMiesiac: d.limity.zamowieniaNaMiesiac,
    limitUzytkownikow: d.limity.uzytkownicy,
    limitKontKanalow: d.limity.kontaKanalow,
    koniecProby: d.koniecProby ? new Date(d.koniecProby) : null,
    terminPlatnosci: d.terminPlatnosci ? new Date(d.terminPlatnosci) : null,
    komunikat: d.komunikat,
  }
}

export const takieSame = (a: KontoHostinguDane | null, b: KontoHostinguDane | null): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Konto hostingu firmy klienta bazy (RLS: tylko własny wiersz); brak = null. */
export async function kontoHostinguFirmy(db: PrismaClient): Promise<KontoHostinguDane | null> {
  const r = await db.hostingAccount.findFirst()
  return r ? daneZWiersza(r) : null
}

/** Stan z dołączonej relacji `hostingAccount` (null = firma bez hostingu; stan spoza listy = `suspended`). */
export const stanZWiersza = (r: { stan: string } | null | undefined): StanHostingu | null => (r ? (jestStanem(r.stan) ? r.stan : 'suspended') : null)

/** Stan konta firmy klienta bazy albo null (firma bez hostingu). Jedno zapytanie po kluczu. */
export async function stanHostinguFirmy(db: PrismaClient): Promise<StanHostingu | null> {
  const r = await db.hostingAccount.findFirst({ select: { stan: true } })
  if (!r) return null
  return jestStanem(r.stan) ? r.stan : 'suspended'
}

// ─── Skutki dla panelu ─────────────────────────────────────────────────────────

export const KOMUNIKAT_ZAWIESZENIA =
  'Konto firmy jest zawieszone. Panel działa tylko do odczytu i eksportu: zamówienia ze sklepów dalej wpadają, ale zmiany, druk i nadawanie etykiet są wstrzymane do odwieszenia konta.'
export const KOMUNIKAT_ZAMKNIECIA = 'Konto firmy jest zamknięte. Logowanie jest wyłączone, dane zostają zachowane. Skontaktuj się z dostawcą Kompletora.'

/** Panel firmy w tym stanie tylko czyta (zapis do bazy odrzuca Postgres). */
export const tylkoOdczyt = (stan: StanHostingu | null | undefined): boolean => stan === 'suspended' || stan === 'closed'

/**
 * r2: zapis panelu klientem SYSTEMOWYM (osoby, zaproszenia: tabele poza rolą aplikacji) nie
 * przechodzi przez klienta tylko do odczytu, więc stan konta sprawdza sam, w swojej transakcji: świeży odczyt po blokadzie
 * wiersza firmy `FOR KEY SHARE` (równoległa zmiana stanu przez operatora czeka na koniec zapisu). true = firma zawieszona albo zamknięta,
 * zapis odmówiony. Firma bez konta hostingu = false. Strażnik: lib/hosting/zawieszenie-straznik.test.ts.
 */
export async function zapisFirmyWstrzymany(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, organizationId: string): Promise<boolean> {
  // najpierw wiersz firmy (FOR KEY SHARE), potem konto bez blokady: ta sama kolejność co zapis operatora (FOR UPDATE na
  // firmie, potem konto), więc równoległa zmiana stanu czeka na koniec zapisu i nie ma zakleszczenia; zamyka też wyścig
  // z zakładaniem konta, gdy jego wiersza jeszcze nie ma
  await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE id = ${organizationId} FOR KEY SHARE`
  const r = await tx.$queryRaw<{ stan: string }[]>`SELECT stan FROM "HostingAccount" WHERE "organizationId" = ${organizationId}`
  const stan = r[0]?.stan
  if (stan === undefined) return false
  return tylkoOdczyt(jestStanem(stan) ? stan : 'suspended')
}

export interface ZuzycieDoBanera {
  zamowieniaWMiesiacu: number
  uzytkownicy: number
  kontaKanalow: number
}

export interface Baner {
  rodzaj: 'info' | 'ostrzezenie' | 'blokada'
  tytul: string
  tresc: string[]
}

const dzien = (iso: string) => new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso))

/** Przekroczenia limitów (null = bez limitu, nigdy nie przekroczony). */
export function przekroczenia(limity: LimityHostingu | null, z: ZuzycieDoBanera): { zamowienia: boolean; uzytkownicy: boolean; kontaKanalow: boolean } {
  const ponad = (lim: number | null | undefined, n: number) => lim !== null && lim !== undefined && n > lim
  return {
    zamowienia: ponad(limity?.zamowieniaNaMiesiac, z.zamowieniaWMiesiacu),
    uzytkownicy: ponad(limity?.uzytkownicy, z.uzytkownicy),
    kontaKanalow: ponad(limity?.kontaKanalow, z.kontaKanalow),
  }
}

/** Baner panelu dla konta (null = brak banera; firma bez konta zawsze null). Czysta funkcja: testy bez bazy. */
/** Od ilu dni przed końcem okresu próbnego baner ostrzega. */
export const OSTRZEZENIE_PRZED_KONCEM_PROBY_MS = 7 * 24 * 3600_000

const dataPolska = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)

/**
 * Miesiąc (RRRR-MM) pierwszego płatnego okresu: zaczyna się dzień po dniu końca próby w polskim kalendarzu (jak
 * `trialUntil` operatora). Pierwsza faktura wychodzi po końcu tego miesiąca, więc pasek „okres próbny zakończony”
 * znika razem z nim. Liczone na dacie kalendarzowej (południe UTC), bez przesunięć czasu letniego.
 */
export function miesiacPierwszegoOkresu(koniecProby: string): string | null {
  const t = new Date(koniecProby)
  if (!Number.isFinite(t.getTime())) return null
  const [r, m, d] = dataPolska(t).split('-').map(Number) as [number, number, number]
  const nastepny = new Date(Date.UTC(r, m - 1, d + 1, 12))
  return nastepny.toISOString().slice(0, 7)
}

/** Treść paska po okresie próbnym (konto `active` w miesiącu pierwszego okresu albo stare `past_due` bez terminu). */
export const PO_PROBIE_TYTUL = 'Okres próbny zakończony'
export const PO_PROBIE_TRESC = [
  'Pierwszą fakturę wystawimy po zakończeniu miesiąca, z terminem płatności 7 dni.',
  'Konto działa dalej i zamówienia przychodzą bez przerwy. Pakiet i sposób płatności (miesięcznie albo rocznie) wybierzesz w Ustawieniach → Dokumenty i faktury → Rozliczenia.',
]

/** Czy `now` jest po końcu próby i nie później niż w miesiącu pierwszego płatnego okresu (okno paska „po próbie”). */
function poProbieWOknie(koniecProby: string | null | undefined, now: Date): boolean {
  if (!koniecProby) return false
  const t = new Date(koniecProby).getTime()
  if (!Number.isFinite(t) || t > now.getTime()) return false
  const m = miesiacPierwszegoOkresu(koniecProby)
  return m !== null && dataPolska(now).slice(0, 7) <= m
}

export function banerHostingu(konto: KontoHostinguDane | null, z: ZuzycieDoBanera | null, now: Date = new Date()): Baner | null {
  if (!konto) return null
  const tresc: string[] = []
  let rodzaj: Baner['rodzaj'] = 'info'
  let tytul = ''
  if (konto.stan === 'active' && konto.koniecProby && new Date(konto.koniecProby).getTime() <= now.getTime()) {
    // po okresie próbnym, do końca miesiąca pierwszego okresu (wtedy wychodzi pierwsza faktura): sama informacja
    if (poProbieWOknie(konto.koniecProby, now)) {
      tytul = PO_PROBIE_TYTUL
      tresc.push(...PO_PROBIE_TRESC)
    }
  } else if (konto.stan === 'suspended' || konto.stan === 'closed') {
    rodzaj = 'blokada'
    tytul = 'Konto zawieszone: tylko odczyt'
    tresc.push(KOMUNIKAT_ZAWIESZENIA)
  } else if (konto.stan === 'past_due') {
    if (konto.terminPlatnosci) {
      rodzaj = 'ostrzezenie'
      tytul = `Zaległa płatność, termin ${dzien(konto.terminPlatnosci)}`
      tresc.push('Po terminie konto może zostać zawieszone (panel tylko do odczytu).')
    } else if (poProbieWOknie(konto.koniecProby, now)) {
      // zapas dla kont, którym worker sprzed zmiany ustawił past_due po próbie (bez faktury nie ma zaległości), tylko
      // w tym samym oknie co `active` po próbie; pierwszy przebieg operatora i tak zdejmuje je do active
      tytul = PO_PROBIE_TYTUL
      tresc.push(...PO_PROBIE_TRESC)
    } else {
      // zaległość ustawiona ręcznie przez operatora bez terminu (np. firma działająca od miesięcy): ostrzeżenie bez daty
      rodzaj = 'ostrzezenie'
      tytul = 'Zaległa płatność'
      tresc.push('Po terminie konto może zostać zawieszone (panel tylko do odczytu).')
    }
  } else if (konto.stan === 'trial') {
    tytul = konto.koniecProby ? `Okres próbny do ${dzien(konto.koniecProby)}` : 'Okres próbny'
    // od 7 dni przed końcem ostrzeżenie z datą; po dacie (zanim worker zmieni stan) już „skończył się”
    const koniec = konto.koniecProby ? new Date(konto.koniecProby).getTime() : NaN
    if (Number.isFinite(koniec) && koniec <= now.getTime()) {
      // po dacie, zanim worker albo operator przestawi na active: ta sama informacja co po przestawieniu
      tytul = PO_PROBIE_TYTUL
      tresc.push(...PO_PROBIE_TRESC)
    } else if (Number.isFinite(koniec) && koniec - now.getTime() <= OSTRZEZENIE_PRZED_KONCEM_PROBY_MS) {
      rodzaj = 'ostrzezenie'
      tytul = `Okres próbny kończy się ${dzien(konto.koniecProby!)}`
      tresc.push('Potem konto działa dalej, a za pakiet płacisz z dołu, fakturą z terminem 7 dni. Pakiet i sposób płatności (miesięcznie albo rocznie) wybierzesz w Ustawieniach → Dokumenty i faktury → Rozliczenia.')
    }
  }
  if (z) {
    const p = przekroczenia(konto.limity, z)
    const l = konto.limity
    const nad: string[] = []
    if (p.zamowienia) nad.push(`zamówienia w tym miesiącu: ${z.zamowieniaWMiesiacu} z ${l.zamowieniaNaMiesiac}`)
    if (p.uzytkownicy) nad.push(`użytkownicy: ${z.uzytkownicy} z ${l.uzytkownicy}`)
    if (p.kontaKanalow) nad.push(`konta sklepów: ${z.kontaKanalow} z ${l.kontaKanalow}`)
    if (nad.length) {
      if (rodzaj === 'info') rodzaj = 'ostrzezenie'
      if (!tytul) tytul = 'Przekroczony limit pakietu'
      tresc.push(`Przekroczony limit pakietu${konto.pakiet ? ` „${konto.pakiet}”` : ''} (${nad.join('; ')}). Kompletor działa dalej bez przerw, dopłatę ustala dostawca.`)
    }
  }
  if (konto.komunikat) {
    tresc.push(konto.komunikat)
    if (!tytul) tytul = 'Wiadomość od dostawcy'
  }
  if (!tytul) return null
  return { rodzaj, tytul, tresc }
}
