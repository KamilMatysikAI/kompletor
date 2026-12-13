// Kanały wiadomości do klienta z karty zamówienia. Kanał to zdolność: sprawdza, czy da się nim wysłać (konfiguracja
// firmy albo konta kanału, adres klienta), i wysyła gotową treść. Kanały: e-mail na adres z zamówienia (adres
// zastępczy Allegro odmawiamy: Allegro odrzuca takie maile sprzedawcy) i wiadomość w kanale sprzedaży (Centrum wiadomości Allegro, zdolność
// adaptera `order.message`). Wysyłka (lib/wiadomosci/wysylka.ts) i historia są wspólne dla wszystkich kanałów.
import type { Channel, PrismaClient } from '@prisma/client'
import { type ChannelAccountSettings, createAccountAdapter, loadChannelAccounts } from '../adaptery/konta'
import { hasOrderMessageSender, type OrderMessageResult } from '../adaptery/kontrakt'
import type { AdapterRegistry } from '../adaptery/rejestr'
import { MAKS_WIADOMOSCI_ALLEGRO, WIADOMOSCI_KLUCZ, wiadomosciWlaczone } from '../adaptery/allegro-zapis'
import { defaultRegistry } from '../adaptery/domyslne'
import { appModeOf } from '../db'
import { jestOdlozone } from '../integracje/oslona'
import { stanAllegro } from '../kanaly/allegro-autoryzacja'
import { kontaktDoMaila, loginDoWiadomosci } from '../klienci/wejscia'
import { maskujAdres, transportSmtp, type TransportPoczty, type WynikSmtp } from '../maile/transport'
import type { GotowyMail, KontekstMarki } from '../maile/typy'
import { ukladHtml, ukladTekst } from '../maile/uklad'
import { kontekstKontaKanalu } from '../poczta/marka'
import { numerGlowny } from '../rdzen/waluta'
import { hosting, pocztaFirmy, wysylkaPocztyZEnv, type PocztaFirmy } from '../poczta/ustawienia'
import type { Env, SecretSource } from '../sekrety'
import type { FetchLike } from '../zrodla/http'
import { etykietaFunkcji } from '../zrodla/allegro-zakresy'
import { akapity, MAKS_TRESCI } from './zmienne'

export const KANALY = ['EMAIL', 'ALLEGRO'] as const
export type KodKanalu = (typeof KANALY)[number]

export const NAZWA_KANALU: Record<KodKanalu, string> = { EMAIL: 'e-mail', ALLEGRO: 'wiadomość Allegro' }

export const czyKodKanalu = (v: unknown): v is KodKanalu => typeof v === 'string' && (KANALY as readonly string[]).includes(v)

/** Kanał sprzedaży, w którym da się napisać do kupującego wiadomością w kanale. */
export const KANAL_SPRZEDAZY: Partial<Record<Channel, KodKanalu>> = { ALLEGRO: 'ALLEGRO' }

export interface Tresc {
  temat: string
  tresc: string
}

/** Przygotowany kanał: adresat (tylko w pamięci), maska do zapisu i wysyłka gotowej treści. */
export interface Gotowy {
  maska: string
  wyslij(t: Tresc, id: string): Promise<WynikSmtp>
  /** to, co klient dostanie (podgląd przed wysyłką): temat, HTML, tekst. */
  podglad(t: Tresc): { temat: string; html: string; tekst: string }
}

export type Przygotowanie = { ok: true; gotowy: Gotowy } | { ok: false; blad: string }

export interface ZamowienieKanalu {
  orderId: string
  channel: Channel
  channelAccountId: string
  externalId: string
}

export interface DepsKanalu {
  transport?: (cfg: PocztaFirmy['smtp']) => TransportPoczty
  /** kanał sprzedaży: rejestr adapterów, sekrety i fetch (testy: atrapa) */
  registry?: AdapterRegistry
  secrets?: SecretSource
  fetch?: FetchLike
}

export interface KanalWiadomosci {
  kod: KodKanalu
  /** Najdłuższa treść, jaką kanał przyjmie. */
  maksTresci: number
  /** Czy kanał wysyła HTML w układzie maili firmy (e-mail), czy sam tekst (wiadomość w kanale sprzedaży). */
  html: boolean
  /** Konfiguracja firmy albo konta kanału, bez danych klienta: null = kanał gotowy, tekst = dlaczego nie (ekran karty). */
  dostepnosc(db: PrismaClient, env: Env, o: Pick<ZamowienieKanalu, 'channel' | 'channelAccountId'>, deps?: DepsKanalu): Promise<string | null>
  przygotuj(db: PrismaClient, env: Env, o: ZamowienieKanalu, deps?: DepsKanalu): Promise<Przygotowanie>
}

/** Mail z treści: akapity rozdzielone pustą linią, nagłówek = temat, układ i stopka jak w pozostałych mailach firmy. */
export function mailZTresci(t: Tresc, kontekst: KontekstMarki): GotowyMail {
  const tresc = { temat: t.temat, podglad: akapity(t.tresc)[0]?.slice(0, 120) ?? '', naglowek: t.temat, bloki: akapity(t.tresc).map((a) => ({ typ: 'akapit' as const, tekst: a })) }
  return {
    rodzaj: 'zwrot-przyjety', // rodzaj tylko dla typu; wiadomość z karty nie jest szablonem kodu (MailDelivery.kind = „wiadomosc”)
    odbiorca: 'klient',
    do: null,
    odpowiedzDo: kontekst.sklep.odpowiedzDo,
    temat: t.temat,
    html: ukladHtml(tresc, kontekst, 'klient'),
    tekst: ukladTekst(tresc, kontekst, 'klient'),
    zalaczniki: [],
  }
}

async function konfiguracja(db: PrismaClient, env: Env): Promise<{ ok: true; poczta: PocztaFirmy } | { ok: false; blad: string }> {
  let instancja: boolean
  try {
    instancja = wysylkaPocztyZEnv(env)
  } catch (e) {
    return { ok: false, blad: e instanceof Error ? e.message : String(e) }
  }
  if (!instancja) return { ok: false, blad: 'Wysyłka maili na tej instalacji Kompletora jest wyłączona (włącza ją administrator).' }
  const cfg = await pocztaFirmy(db, env)
  if (!cfg.ok) return { ok: false, blad: `${cfg.brak}.` }
  if (!cfg.poczta.enabled) return { ok: false, blad: 'Wysyłka maili firmy jest wyłączona: włączysz ją w Ustawienia → Komunikacja i poczta → Poczta.' }
  return { ok: true, poczta: cfg.poczta }
}

/** Adres zastępczy kupującego z Allegro (…@allegromail.pl). */
export const adresZastepczyAllegro = (email: string | null | undefined): boolean => !!email && /@allegromail\.pl$/i.test(email.trim())

/**
 * Mail z karty na adres zastępczy Allegro: serwer poczty go przyjmuje („wysłane”), a Allegro odrzuca jako niezgodny z
 * zasadami i kupujący nic nie dostaje. Dlatego odmowa przed wysyłką, z drogą do wiadomości w Centrum wiadomości.
 */
export const EMAIL_NA_ADRES_ALLEGRO =
  'E-mail z karty nie dojdzie do kupującego z Allegro: Allegro odrzuca maile sprzedawcy wysłane na adres zastępczy (…@allegromail.pl). Napisz jako „wiadomość Allegro” albo w Centrum wiadomości Allegro.'

export const kanalEmail: KanalWiadomosci = {
  kod: 'EMAIL',
  maksTresci: MAKS_TRESCI,
  html: true,
  async dostepnosc(db, env) {
    const k = await konfiguracja(db, env)
    return k.ok ? null : k.blad
  },
  async przygotuj(db, env, o, deps = {}) {
    const k = await konfiguracja(db, env)
    if (!k.ok) return k
    const kontakt = await kontaktDoMaila(db, o.orderId, { env })
    if (kontakt.stan !== 'OK') return { ok: false, blad: `Zamówienie nie ma adresu e-mail do wysyłki (${kontakt.powod}).` }
    if (adresZastepczyAllegro(kontakt.email)) return { ok: false, blad: EMAIL_NA_ADRES_ALLEGRO }
    const { kontekst, nadawca } = await kontekstKontaKanalu(db, k.poczta, o.channel, o.channelAccountId)
    const transport = (deps.transport ?? ((c) => transportSmtp(c, { tylkoPubliczne: hosting(env) })))(k.poczta.smtp)
    const adres = kontakt.email
    return {
      ok: true,
      gotowy: {
        maska: maskujAdres(adres),
        podglad: (t) => {
          const m = mailZTresci(t, kontekst)
          return { temat: m.temat, html: m.html, tekst: m.tekst }
        },
        wyslij: (t, id) => {
          const m = mailZTresci(t, kontekst)
          return transport.wyslij(m, { od: nadawca, do: adres, odpowiedzDo: m.odpowiedzDo, id: `wiadomosc:${id}` })
        },
      },
    }
  },
}

// ─── Wiadomość Allegro ──────────────────────────────────────────

const FUNKCJA = etykietaFunkcji('wiadomosci')
/** Maska adresata wiadomości w kanale: bez loginu kupującego. */
export const MASKA_ALLEGRO = 'kupujący w Centrum wiadomości Allegro'

const sekretyDomyslne = (env: Env): SecretSource => ({ env, envFallback: appModeOf(env) === 'self-host' })

/** Konto kanału zamówienia z zapisem i włączonymi wiadomościami: konto albo powód, dlaczego wiadomość nie wyjdzie. */
async function kontoWiadomosci(db: PrismaClient, env: Env, o: Pick<ZamowienieKanalu, 'channel' | 'channelAccountId'>, deps: DepsKanalu): Promise<{ blad: string } | { acc: ChannelAccountSettings; registry: AdapterRegistry }> {
  if (o.channel !== 'ALLEGRO') return { blad: 'Wiadomość w kanale sprzedaży jest tylko dla zamówień z Allegro.' }
  const acc = (await loadChannelAccounts(db, { activeOnly: false })).find((a) => a.channel === o.channel && a.channelAccountId === o.channelAccountId)
  if (!acc || !acc.active) return { blad: 'Konto Allegro tego zamówienia jest nieaktywne.' }
  if (acc.wylaczonePoBledach) return { blad: 'Konto Allegro jest wyłączone po błędach: włącz je ponownie w szczegółach konta.' }
  const registry = deps.registry ?? defaultRegistry()
  const def = registry.get(acc.adapterKey)
  const ustawienie = 'Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → konto Allegro'
  if (!def || def.manifest.readOnly || !def.manifest.capabilities.includes('order.message') || !def.manifest.config.some((f) => f.key === WIADOMOSCI_KLUCZ))
    return { blad: `Konto Allegro działa w wersji tylko do odczytu: wiadomości wysyła wersja z zapisem (${ustawienie}).` }
  if (acc.config['zapisWlaczony'] !== true) return { blad: `Zapis do Allegro jest wyłączony na tym koncie (${ustawienie}).` }
  if (!wiadomosciWlaczone(acc.config)) return { blad: `Wiadomości do kupujących są wyłączone na tym koncie: włączysz je w ${ustawienie}, „Wiadomości do kupujących z Kompletora”.` }
  const stan = await stanAllegro(db, { channel: acc.channel, channelAccountId: acc.channelAccountId }, deps.secrets ?? sekretyDomyslne(env)).catch(() => null)
  if (!stan?.polaczone || stan.odrzucone) return { blad: `Konto nie jest połączone z Allegro: „Połącz ponownie z Allegro” w ${ustawienie}.` }
  // zakres nieznany (para tokenów sprzed zapisu zakresu) = próbujemy; brak 403 rozstrzyga sama wysyłka
  if (stan.funkcje && !stan.funkcje.includes('wiadomosci')) return { blad: `Połączenie z Allegro nie ma funkcji „${FUNKCJA}”: „Połącz ponownie z Allegro” z zaznaczoną funkcją (${ustawienie}).` }
  return { acc, registry }
}

/**
 * Numer formularza zakupu w Allegro dla zamówienia z karty: paczka dodatkowa i dosyłka (`…#paczka-n`, `…#dosle-n`,
 * także kilka dopisków z rzędu) piszą w wątku zamówienia głównego, bo Allegro zna tylko numer formularza.
 */
export function numerFormularzaAllegro(externalId: string): string {
  return numerGlowny(externalId) ?? externalId
}

/** Wynik adaptera → wynik wysyłki wspólny z pocztą (stany wiadomości i komunikaty dla osoby). */
export function wynikKanalu(r: OrderMessageResult): WynikSmtp {
  if (r.kind === 'OK') return { kind: 'SENT', messageId: r.messageId }
  if (r.kind === 'NIEJEDNOZNACZNY') return { kind: 'UNCERTAIN', error: r.message }
  if (r.kind === 'PRZEJSCIOWY') return { kind: 'RETRY', error: r.message }
  return { kind: 'REJECTED', error: r.message }
}

export const kanalAllegro: KanalWiadomosci = {
  kod: 'ALLEGRO',
  maksTresci: MAKS_WIADOMOSCI_ALLEGRO,
  html: false,
  async dostepnosc(db, env, o, deps = {}) {
    const k = await kontoWiadomosci(db, env, o, deps)
    return 'blad' in k ? k.blad : null
  },
  async przygotuj(db, env, o, deps = {}) {
    const k = await kontoWiadomosci(db, env, o, deps)
    if ('blad' in k) return { ok: false, blad: k.blad }
    const secrets = deps.secrets ?? sekretyDomyslne(env)
    // login tylko od hosta (dane klienta, w razie braku zapis z kanału przez bramkę odbiorcy); adapter nic nie doczytuje
    const l = await loginDoWiadomosci(db, o.orderId, { env, registry: k.registry, secrets, fetch: deps.fetch })
    if ('nigdy' in l) return { ok: false, blad: `Do tego klienta nie da się napisać (${l.nigdy}).` }
    if ('brak' in l) return { ok: false, blad: `Wiadomość Allegro nie wyjdzie: brak loginu kupującego (${l.brak}). Napisz w Centrum wiadomości Allegro.` }
    return {
      ok: true,
      gotowy: {
        maska: MASKA_ALLEGRO,
        // Allegro przyjmuje sam tekst: temat zostaje w historii Kompletora, kupujący widzi treść
        podglad: (t) => ({ temat: t.temat, html: '', tekst: t.tresc }),
        wyslij: async (t) => {
          const komunikat = (e: unknown) => (e instanceof Error ? e.message.slice(0, 300) : 'błąd konta Allegro')
          let adapter: Awaited<ReturnType<typeof createAccountAdapter>>
          try {
            adapter = await createAccountAdapter(db, k.registry, k.acc, secrets, { fetch: deps.fetch, oslona: { interaktywne: true } })
          } catch (e) {
            // adapter nie powstał: nic nie wyszło
            return { kind: 'RETRY', error: komunikat(e) }
          }
          if (!hasOrderMessageSender(adapter)) return { kind: 'REJECTED', error: 'konto Allegro nie wysyła wiadomości (wersja adaptera bez tej funkcji)' }
          try {
            return wynikKanalu(await adapter.sendOrderMessage({ externalId: numerFormularzaAllegro(o.externalId), login: l.login, text: t.tresc }))
          } catch (e) {
            // osłona odłożyła wywołanie (limit, konto wyłączone) przed żądaniem: nic nie wyszło; każdy inny wyjątek mógł
            // przyjść po wysłaniu żądania, więc „mogła dojść”, bez ponowienia
            return jestOdlozone(e) ? { kind: 'RETRY', error: komunikat(e) } : { kind: 'UNCERTAIN', error: komunikat(e) }
          }
        },
      },
    }
  },
}

export const KANAL: Record<KodKanalu, KanalWiadomosci> = { EMAIL: kanalEmail, ALLEGRO: kanalAllegro }
