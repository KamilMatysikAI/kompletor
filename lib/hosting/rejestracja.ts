// Publiczna rejestracja firmy w wersji hostowanej (regulamin § 7). Tylko `APP_MODE=hosted`
// i `REJESTRACJA_OTWARTA=1`; inaczej strony /rejestracja odpowiadają 404, a ten moduł nie dotyka bazy. Self-host
// i firmy od operatora: zero zmian.
//
// Przebieg: formularz (nazwa firmy, NIP, e-mail, zgody; bez hasła) → zawsze ta sama odpowiedź „sprawdź skrzynkę”.
// Rozgałęzienie zależne od bazy (konto już jest, NIP ma firmę, limit) i mail idą PO odpowiedzi (`poOdpowiedzi`,
// w akcji `after()` z Next), więc ani treść, ani czas odpowiedzi nie zdradzają, czy adres ma konto. Link z maila
// (token 32 B, w bazie tylko SHA-256, ważny 24 h) prowadzi na stronę z przyciskiem: firma powstaje dopiero akcją POST
// (skanery linków w poczcie otwierają linki same). Hasło właściciel ustawia dopiero tam, po kliknięciu linku: przed
// potwierdzeniem w bazie nie ma żadnego skrótu hasła, więc cudza próba z tym samym adresem nie przejmie konta (dostaje
// je ten, kto ma dostęp do skrzynki). Potwierdzenie w jednej transakcji z blokadą NIP-u i wiersza rejestracji:
// drugi klik i równoległe kliknięcia dają jedną firmę, dwie próby z jednym NIP-em też.
//
// Każda próba kończąca się mailem (link, „masz już konto”, „NIP zajęty”) zostawia wiersz, a limity na adres (godzina,
// doba) i sufit instalacji liczą się z tych wierszy przed każdą wysyłką: seria formularzy nie zasypie cudzej skrzynki.
//
// Firma: preset nowej firmy (jak kreator i API operatora), właściciel z hasłem ze strony potwierdzenia,
// konto hostingu `trial` z pakietem Start do końca okresu próbnego (+1 miesiąc), akceptacje dokumentów z wersją,
// chwilą, osobą i IP, wpisy w historii firmy. Mail idzie pocztą platformy (RESET_SMTP_*, ta sama co reset hasła);
// bez niej formularz mówi wprost, że rejestracja chwilowo nie działa (stan instalacji, nie konta).
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { appModeOf } from '../db'
import { hashPassword, MIN_PASSWORD_LENGTH } from '../auth/hasla'
import { MSG_RESET_ROZNE } from '../auth/reset-hasla'
import { SlidingLimiter } from '../auth/limiter'
import { createUserWithHash, isValidEmail, normalizeEmail, startSession, tokenHash } from '../auth/sesje'
import { isTokenShape, panelBaseUrl } from '../auth/zaproszenia'
import { escapeHtml } from '../maile/formaty'
import { maskujAdres, poprawnyAdres, transportSmtp, type KonfiguracjaSmtp, type TransportPoczty } from '../maile/transport'
import type { GotowyMail } from '../maile/typy'
import { applyOrgPresetTx, presetNowejFirmy } from '../organizacje'
import { pocztaInstalacji } from '../poczta/instalacja'
import { poprawnyNip } from '../ksef/fa3/builder'
import { dokumentyZEnv, type Dokument, type RodzajDokumentu } from './dokumenty'
import { wierszZDanych, type KontoHostinguDane } from './konto'

type Env = Record<string, string | undefined>

export const REJESTRACJA_TTL_MS = 24 * 3600_000
/** Formularz wysłany szybciej niż w 3 s po otwarciu = bot (człowiek nie wpisze w tym czasie NIP-u i hasła dwa razy). */
export const MIN_CZAS_WYPELNIENIA_MS = 3_000
/** Znacznik formularza starszy niż doba = strona otwarta dawno: prośba o odświeżenie (bez zapisu). */
export const MAX_WIEK_FORMULARZA_MS = 24 * 3600_000
export const LIMIT_IP = 5
export const OKNO_IP_MS = 15 * 60_000
export const rejestracjaIpLimiter = new SlidingLimiter(LIMIT_IP, OKNO_IP_MS)
/**
 * Ile maili rejestracji (każdego rodzaju) na adres w godzinie i w dobie (z bazy). Limitu na sam NIP nie ma: NIP jest
 * jawny, więc taki licznik pozwalałby obcemu blokować rejestrację cudzej firmy; dwie próby z jednym NIP-em rozstrzyga
 * blokada NIP-u przy potwierdzeniu.
 */
export const LIMIT_EMAIL_NA_GODZINE = 3
export const LIMIT_EMAIL_NA_DOBE = 6
/**
 * Sufit całej instalacji: więcej maili rejestracji w godzinie = fala nadużyć. Formularz mówi wtedy wprost „chwilowo
 * przeciążona” (stan instalacji, nie adresu), maila nie ma, a operator (`REJESTRACJA_POWIADOMIENIE`) dostaje
 * najwyżej jeden mail na godzinę.
 */
export const LIMIT_INSTALACJI_NA_GODZINE = 200
export const ODSTEP_ALARMU_SUFITU_MS = 3600_000
/** Chwila ostatniego maila operatora o sufice (pamięć procesu). */
export const alarmSufituProcesu = { ostatni: 0 }
/** Polityka prywatności aplikacji (link przy formularzu); adres można nadpisać zmienną. */
export const POLITYKA_PRYWATNOSCI_DOMYSLNA = 'https://kompletor.pl/polityka-prywatnosci-aplikacji/'
export function politykaPrywatnosciUrl(env: Env): string {
  const v = (env['DOKUMENT_POLITYKA_PRYWATNOSCI_URL'] ?? '').trim()
  return /^https?:\/\/[^\s]+$/.test(v) ? v : POLITYKA_PRYWATNOSCI_DOMYSLNA
}
export const potwierdzIpLimiter = new SlidingLimiter(20, 60_000)

/** Pakiet okresu próbnego: Start (cennik kompletor-www `src/data/cennik.ts`: do 300 zamówień miesięcznie). */
export const PAKIET_PROBNY = { pakiet: 'Start', limity: { zamowieniaNaMiesiac: 300, uzytkownicy: null, kontaKanalow: null } } as const
export const POLE_PULAPKA = 'strona_www'

export const MSG_WYSLANO = (email: string) =>
  `Sprawdź skrzynkę ${email}. Wysłaliśmy link do potwierdzenia adresu (ważny 24 godziny). Firma powstanie po kliknięciu linku. Nie ma maila? Zajrzyj do spamu albo wypełnij formularz jeszcze raz za kilka minut.`
export const MSG_LIMIT = 'Za dużo prób z tego adresu sieci. Spróbuj ponownie za kwadrans.'
export const MSG_PRZECIAZONA = 'Rejestracja jest chwilowo przeciążona, spróbuj za kilkanaście minut.'
export const MSG_NIEDOSTEPNA = 'Rejestracja chwilowo nie działa. Spróbuj później albo napisz do nas: pomoc@kompletor.pl.'
export const MSG_ODSWIEZ = 'Formularz był otwarty zbyt długo. Odśwież stronę i wypełnij go jeszcze raz.'
export const MSG_DOKUMENTY_ZMIENIONE = 'W międzyczasie zmieniła się wersja regulaminu albo umowy powierzenia. Odśwież stronę, przeczytaj dokumenty i zaznacz zgody jeszcze raz.'
export const MSG_LINK_NIEWAZNY = 'Link wygasł, został już użyty albo firma powstała z innego linku. Załóż konto jeszcze raz albo zaloguj się, jeśli firma już powstała.'
export const MSG_JUZ_POTWIERDZONE = 'Ten link został już użyty, a firma jest założona. Zaloguj się adresem e-mail i hasłem ustawionym przy potwierdzeniu.'
export const MSG_HASLO_SLABE = `Hasło musi mieć co najmniej ${MIN_PASSWORD_LENGTH} znaków.`
export const MSG_HASLO_ROZNE = MSG_RESET_ROZNE
export const MSG_SESJA_PADLA = 'Firma założona. Zaloguj się adresem e-mail i hasłem ustawionym przed chwilą.'
export const MSG_KONTO_ISTNIEJE = 'Pod tym adresem jest już konto w Kompletorze. Zaloguj się nim; nową firmę dla istniejącego konta zakłada obsługa Kompletora.'
export const MSG_BLAD = 'Nie udało się założyć firmy (baza danych nie odpowiada). Spróbuj za minutę tym samym linkiem.'

/** Czy rejestracja jest włączona na tej instalacji. */
export function rejestracjaOtwarta(env: Env): boolean {
  return appModeOf(env) === 'hosted' && (env['REJESTRACJA_OTWARTA'] ?? '').trim() === '1'
}

/** NIP z formularza: bez spacji, myślników i przedrostka PL. */
export function normalizujNipFormularza(v: string): string {
  return v.replace(/[\s-]/g, '').replace(/^PL/i, '')
}

/** Data końca okresu próbnego: ten sam dzień i godzina miesiąc później (31 stycznia → ostatni dzień lutego). */
export function koniecOkresuProbnego(od: Date): Date {
  const d = new Date(od.getTime())
  const dzien = d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() + 1)
  const ostatni = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(dzien, ostatni))
  return d
}

// ── znacznik czasu formularza (podpisany, żeby bot nie podał dowolnego) ──

const kluczProcesu = randomBytes(32)
function kluczZnacznika(env: Env): Buffer {
  const material = (env['APP_ENCRYPTION_KEYS'] ?? env['APP_ENCRYPTION_KEY'] ?? '').trim()
  // bez klucza głównego (tylko instalacje testowe): klucz procesu; restart między otwarciem a wysłaniem = „odśwież stronę”
  return material ? createHash('sha256').update(`kompletor-rejestracja-znacznik:${material}`).digest() : kluczProcesu
}

export function znacznikFormularza(env: Env, now: Date): string {
  const t = String(now.getTime())
  return `${t}.${createHmac('sha256', kluczZnacznika(env)).update(t).digest('base64url')}`
}

/** Chwila otwarcia formularza ze znacznika albo null (podrobiony, uszkodzony). */
export function czasZnacznika(env: Env, znacznik: string): number | null {
  const m = /^(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(znacznik)
  if (!m) return null
  const ok = Buffer.from(createHmac('sha256', kluczZnacznika(env)).update(m[1]!).digest('base64url'))
  const dany = Buffer.from(m[2]!)
  return ok.length === dany.length && timingSafeEqual(ok, dany) ? Number(m[1]) : null
}

// ── formularz ──

export interface FormularzRejestracji {
  nazwa: string
  nip: string
  email: string
  zgodaRegulamin: boolean
  zgodaPowierzenie: boolean
  zgodaMarketing: boolean
  /** wersje dokumentów pokazane przy zgodach (pola ukryte) */
  wersje: Partial<Record<RodzajDokumentu, string>>
  znacznik: string
  pulapka: string
}

export type PoleRejestracji = 'nazwa' | 'nip' | 'email' | 'zgodaRegulamin' | 'zgodaPowierzenie'

export interface DaneRejestracji {
  nazwa: string
  nip: string
  email: string
  zgodaMarketing: boolean
  dokumenty: { dokument: RodzajDokumentu; wersja: string }[]
}

/** Walidacja pól (bez bazy): błędy formatu wracają przy polach, bo nie zdradzają niczego o kontach. */
export function sprawdzFormularz(f: FormularzRejestracji): { ok: true; dane: Omit<DaneRejestracji, 'dokumenty'> } | { ok: false; bledy: Partial<Record<PoleRejestracji, string>> } {
  const bledy: Partial<Record<PoleRejestracji, string>> = {}
  const nazwa = f.nazwa.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!nazwa) bledy.nazwa = 'Podaj nazwę firmy.'
  else if (nazwa.length > 120) bledy.nazwa = 'Nazwa firmy może mieć najwyżej 120 znaków.'
  const nip = normalizujNipFormularza(f.nip)
  if (!nip) bledy.nip = 'Podaj NIP firmy.'
  else if (!poprawnyNip(nip)) bledy.nip = 'NIP jest niepoprawny (sprawdź cyfry).'
  const email = normalizeEmail(f.email)
  if (!isValidEmail(email) || !poprawnyAdres(email)) bledy.email = 'Podaj poprawny adres e-mail.'
  if (!f.zgodaRegulamin) bledy.zgodaRegulamin = 'Zaakceptuj regulamin, żeby założyć konto.'
  if (!f.zgodaPowierzenie) bledy.zgodaPowierzenie = 'Zaakceptuj umowę powierzenia, żeby założyć konto.'
  if (Object.keys(bledy).length) return { ok: false, bledy }
  return { ok: true, dane: { nazwa, nip, email, zgodaMarketing: f.zgodaMarketing } }
}

// ── poczta platformy ──

export interface DepsPoczty {
  transport?: (cfg: KonfiguracjaSmtp) => TransportPoczty
}

interface MailPlatformy {
  temat: string
  akapity: string[]
  przycisk?: { tekst: string; link: string }
}

function zlozMail(m: MailPlatformy, odpowiedzDo: string): GotowyMail {
  const html = [
    '<!doctype html><html lang="pl"><body style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2328">',
    ...m.akapity.map((a) => `<p>${escapeHtml(a)}</p>`),
    m.przycisk
      ? `<p><a href="${escapeHtml(m.przycisk.link)}" style="display:inline-block;background:#1f6feb;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${escapeHtml(m.przycisk.tekst)}</a></p><p style="font-size:13px;color:#59636e">Przycisk nie działa? Skopiuj adres do przeglądarki:<br>${escapeHtml(m.przycisk.link)}</p>`
      : '',
    '<p style="font-size:13px;color:#59636e">Kompletor, zamówienia i wysyłki</p></body></html>',
  ].join('')
  const tekst = [...m.akapity, ...(m.przycisk ? [`${m.przycisk.tekst}: ${m.przycisk.link}`] : []), '', 'Kompletor, zamówienia i wysyłki'].join('\n')
  // transport czyta temat, treść i załączniki; rodzaj tylko dla typu (mail platformy, bez szablonu firmy)
  return { rodzaj: 'zaproszenie', odbiorca: 'klient', do: null, odpowiedzDo, temat: m.temat, html, tekst, zalaczniki: [] }
}

/** Jedna próba wysyłki pocztą platformy; true = serwer przyjął mail. Błąd tylko do logu, bez adresu i linku. */
async function wyslijPlatforma(env: Env, doAdresu: string, m: MailPlatformy, id: string, deps: DepsPoczty, log: (s: string) => void): Promise<boolean> {
  const inst = pocztaInstalacji(env)
  if (!inst.ok) {
    log(`[rejestracja] mail do ${maskujAdres(doAdresu)} nie wyszedł: ${inst.brak}`)
    return false
  }
  try {
    const mail = zlozMail(m, inst.poczta.nadawca.email)
    const res = await (deps.transport ?? ((c: KonfiguracjaSmtp) => transportSmtp(c, { tylkoPubliczne: true })))(inst.poczta.smtp).wyslij(mail, {
      od: inst.poczta.nadawca,
      do: doAdresu,
      odpowiedzDo: inst.poczta.nadawca.email,
      id,
    })
    if (res.kind === 'SENT') return true
    log(`[rejestracja] mail do ${maskujAdres(doAdresu)} nie wyszedł (${res.kind})`)
  } catch (e) {
    log(`[rejestracja] mail do ${maskujAdres(doAdresu)} nie wyszedł (${e instanceof Error ? e.name : 'błąd'})`)
  }
  return false
}

// ── wysłanie formularza ──

export interface DepsRejestracji extends DepsPoczty {
  env: Env
  now?: Date
  ipLimiter?: SlidingLimiter
  log?: (m: string) => void
  /** Praca po odpowiedzi (w akcji Next: `after`). Domyślnie od razu w tle. */
  poOdpowiedzi?: (fn: () => Promise<void>) => void
  /** Stan alarmu sufitu instalacji (testy podają własny; domyślnie pamięć procesu). */
  alarmSufitu?: { ostatni: number }
}

/**
 * Sufit instalacji: ostrzeżenie w logu zawsze, mail do operatora (`REJESTRACJA_POWIADOMIENIE`) najwyżej raz na godzinę.
 * Bez adresów z formularzy: tylko liczba i chwila.
 */
async function alarmSufitu(env: Env, now: Date, deps: DepsRejestracji, log: (m: string) => void): Promise<void> {
  log(`[rejestracja] UWAGA: sufit ${LIMIT_INSTALACJI_NA_GODZINE} maili rejestracji na godzinę, bez wysyłki`)
  const adres = (env['REJESTRACJA_POWIADOMIENIE'] ?? '').trim()
  if (!adres || !poprawnyAdres(adres)) return
  const stan = deps.alarmSufitu ?? alarmSufituProcesu
  if (stan.ostatni && now.getTime() - stan.ostatni < ODSTEP_ALARMU_SUFITU_MS) return
  stan.ostatni = now.getTime()
  await wyslijPlatforma(
    env,
    adres,
    {
      temat: 'Kompletor: rejestracja chwilowo przeciążona',
      akapity: [
        `W ostatniej godzinie wyszło ${LIMIT_INSTALACJI_NA_GODZINE} maili rejestracji (sufit instalacji). Formularz pokazuje „chwilowo przeciążona” i nie wysyła maili, dopóki licznik z ostatniej godziny nie spadnie.`,
        `Chwila: ${now.toISOString()}. Najpewniej fala nadużyć: sprawdź w bazie wiersze „Registration” z ostatniej godziny (adresy IP). Kolejny taki mail najwcześniej za godzinę.`,
      ],
    },
    `rejestracja-sufit:${now.getTime()}`,
    deps,
    log,
  )
}

export type WynikFormularza =
  | { ok: true; message: string }
  | { ok: false; message: string | null; bledy?: Partial<Record<PoleRejestracji, string>> }

/** Wynik pracy po odpowiedzi (do logu i testów; osoba w formularzu go nie widzi). */
export type WynikPrzetwarzania = 'link' | 'konto-istnieje' | 'nip-zajety' | 'limit' | 'bot' | 'blad'

/**
 * Wysłanie formularza. Kolejność: wyłącznik, pola, limit IP, dokumenty i poczta platformy (stan instalacji), znacznik
 * czasu. Pułapka i zbyt szybkie wypełnienie = ta sama odpowiedź co sukces, bez zapisu.
 */
export async function wyslijFormularz(
  sys: PrismaClient,
  f: FormularzRejestracji,
  ctx: { ip: string },
  deps: DepsRejestracji,
  wynik?: (w: WynikPrzetwarzania) => void,
): Promise<WynikFormularza> {
  const env = deps.env
  const now = deps.now ?? new Date()
  const log = deps.log ?? ((m: string) => console.warn(m))
  if (!rejestracjaOtwarta(env)) return { ok: false, message: MSG_NIEDOSTEPNA }
  const s = sprawdzFormularz(f)
  if (!s.ok) return { ok: false, message: null, bledy: s.bledy }
  // limit IP po walidacji pól: literówki w NIP-ie nie zjadają prób, a do bazy i poczty idą tylko poprawne formularze
  if (!(deps.ipLimiter ?? rejestracjaIpLimiter).hit(ctx.ip, now.getTime())) return { ok: false, message: MSG_LIMIT }
  const dok = dokumentyZEnv(env)
  const inst = pocztaInstalacji(env)
  if (!dok.aktywne || !inst.ok) {
    log(`[rejestracja] formularz nieczynny: ${!dok.aktywne ? `dokumenty (${dok.powod ?? 'DOKUMENTY_AKCEPTACJA wyłączone'})` : (inst as { brak: string }).brak}`)
    return { ok: false, message: MSG_NIEDOSTEPNA }
  }
  for (const d of dok.dokumenty) if (f.wersje[d.rodzaj] !== d.wersja) return { ok: false, message: MSG_DOKUMENTY_ZMIENIONE }
  const t0 = czasZnacznika(env, f.znacznik)
  if (t0 !== null && now.getTime() - t0 > MAX_WIEK_FORMULARZA_MS) return { ok: false, message: MSG_ODSWIEZ }
  const ok = { ok: true as const, message: MSG_WYSLANO(s.dane.email) }
  if (f.pulapka.trim() !== '' || t0 === null || now.getTime() - t0 < MIN_CZAS_WYPELNIENIA_MS) {
    log('[rejestracja] odrzucona po cichu (pole-pułapka albo zbyt szybkie wypełnienie)')
    wynik?.('bot')
    return ok
  }
  // sufit instalacji przed odpowiedzią: jawny komunikat (nie zależy od adresu ani NIP-u, więc niczego nie zdradza);
  // błąd odczytu = zwykła ścieżka, sufit sprawdzi jeszcze transakcja po odpowiedzi
  const wInstalacji = await sys.registration.count({ where: { createdAt: { gte: new Date(now.getTime() - 3600_000) } } }).catch(() => null)
  if (wInstalacji !== null && wInstalacji >= LIMIT_INSTALACJI_NA_GODZINE) {
    ;(deps.poOdpowiedzi ?? ((fn) => void fn()))(() => alarmSufitu(env, now, deps, log).catch(() => undefined))
    return { ok: false, message: MSG_PRZECIAZONA }
  }
  const dane: DaneRejestracji = { ...s.dane, dokumenty: dok.dokumenty.map((d) => ({ dokument: d.rodzaj, wersja: d.wersja })) }
  const praca = async () => {
    const w = await przetworzRejestracje(sys, dane, { ip: ctx.ip }, { ...deps, now }).catch((e: unknown) => {
      log(`[rejestracja] błąd: ${e instanceof Error ? e.name : 'błąd'}`)
      return 'blad' as const
    })
    wynik?.(w)
  }
  ;(deps.poOdpowiedzi ?? ((fn) => void fn()))(praca)
  return ok
}

type KlientOdczytu = Pick<PrismaClient, 'registration' | '$queryRaw'> | Prisma.TransactionClient

/** Czy NIP ma już firmę: potwierdzona rejestracja albo firma z tym NIP-em w profilu (także firmy od operatora). */
async function nipZajety(db: KlientOdczytu, nip: string): Promise<boolean> {
  if (await db.registration.findFirst({ where: { nip, confirmedAt: { not: null } }, select: { id: true } })) return true
  const r = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "Organization" WHERE regexp_replace(coalesce(settings->'firma'->>'nip', ''), '[^0-9]', '', 'g') = ${nip}`
  return Number(r[0]?.n ?? 0) > 0
}

type RodzajProby = 'link' | 'konto' | 'nip'

const MAIL_KONTO = (base: string): MailPlatformy => ({
  temat: 'Masz już konto w Kompletorze',
  akapity: [
    'Dzień dobry,',
    'ktoś (być może Ty) próbował założyć w Kompletorze nową firmę na ten adres e-mail. Pod tym adresem jest już konto, więc nowe nie powstało.',
    'Zaloguj się swoim hasłem. Nie pamiętasz hasła? Na stronie logowania kliknij „Nie pamiętam hasła”. Jeśli to nie Ty, zignoruj tę wiadomość.',
  ],
  przycisk: { tekst: 'Przejdź do logowania', link: `${base}/logowanie` },
})

const MAIL_NIP = (nip: string): MailPlatformy => ({
  temat: 'Firma z tym NIP-em ma już konto w Kompletorze',
  akapity: [
    'Dzień dobry,',
    `firma z NIP-em ${nip} ma już konto w Kompletorze, więc nowe nie powstało. Okres próbny przysługuje raz na firmę (NIP).`,
    'Jeśli pracujesz w tej firmie, poproś jej właściciela o zaproszenie (Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia). W innej sprawie odpisz na tę wiadomość.',
  ],
})

/**
 * Praca po odpowiedzi formularza: konto już jest → mail „zaloguj się”; NIP ma firmę → mail „okres próbny raz na NIP”;
 * inaczej nowa rejestracja i mail z linkiem. Starsze linki tego adresu zostają ważne (cofanie nie chroniło niczego,
 * a pozwalało obcemu psuć link właściciela); firmę zakłada pierwszy potwierdzony, a potwierdzenie zamyka pozostałe.
 * Przed każdym mailem, w transakcji z blokadą adresu, licznik prób na adres (godzina, doba) i sufit instalacji; każda
 * wysyłka zostawia wiersz, więc licznik nie zależy od wyniku. Przekroczenie = nic (cicho, log bez adresu).
 */
export async function przetworzRejestracje(sys: PrismaClient, dane: DaneRejestracji, ctx: { ip: string }, deps: DepsRejestracji): Promise<WynikPrzetwarzania> {
  const env = deps.env
  const now = deps.now ?? new Date()
  const log = deps.log ?? ((m: string) => console.warn(m))
  const base = panelBaseUrl(env)
  if (!base) {
    log('[rejestracja] brak PANEL_URL: link nie powstanie')
    return 'blad'
  }
  const rodzaj: RodzajProby = (await sys.user.findUnique({ where: { email: dane.email }, select: { id: true } }))
    ? 'konto'
    : (await nipZajety(sys, dane.nip))
      ? 'nip'
      : 'link'
  const link = rodzaj === 'link'
  const token = randomBytes(32).toString('base64url') // przy próbie odmownej losowy i nigdy niewysłany
  const godzineTemu = new Date(now.getTime() - 3600_000)
  const dobeTemu = new Date(now.getTime() - 24 * 3600_000)
  const zapis = await sys.$transaction(async (tx) => {
    // blokada adresu: równoległe formularze z jednym adresem liczą się po kolei, nie obok siebie
    await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtextextended(${'rejestracja-adres:' + dane.email}, 0))) s`
    const [wGodzinie, wDobie, wInstalacji] = await Promise.all([
      tx.registration.count({ where: { email: dane.email, createdAt: { gte: godzineTemu } } }),
      tx.registration.count({ where: { email: dane.email, createdAt: { gte: dobeTemu } } }),
      tx.registration.count({ where: { createdAt: { gte: godzineTemu } } }),
    ])
    if (wGodzinie >= LIMIT_EMAIL_NA_GODZINE || wDobie >= LIMIT_EMAIL_NA_DOBE) return { limit: 'adres' as const }
    if (wInstalacji >= LIMIT_INSTALACJI_NA_GODZINE) return { limit: 'instalacja' as const }
    return tx.registration.create({
      data: {
        email: dane.email,
        nip: dane.nip,
        // próba odmowna bez nazwy, zgód i dokumentów: wiersz służy tylko licznikowi
        nazwa: link ? dane.nazwa : '',
        rodzaj,
        zgodaMarketing: link && dane.zgodaMarketing,
        zgodaMarketingAt: link && dane.zgodaMarketing ? now : null,
        dokumenty: (link ? dane.dokumenty : []) as unknown as Prisma.InputJsonValue,
        ip: ctx.ip.slice(0, 64),
        tokenHash: tokenHash(token),
        expiresAt: new Date(now.getTime() + REJESTRACJA_TTL_MS),
        revokedAt: link ? null : now,
        createdAt: now,
      },
      select: { id: true },
    })
  })
  if ('limit' in zapis) {
    if (zapis.limit === 'instalacja') await alarmSufitu(env, now, deps, log)
    else log('[rejestracja] limit prób na adres: bez maila')
    return 'limit'
  }
  if (rodzaj === 'konto') {
    await wyslijPlatforma(env, dane.email, MAIL_KONTO(base), `rejestracja-konto:${zapis.id}`, deps, log)
    return 'konto-istnieje'
  }
  if (rodzaj === 'nip') {
    await wyslijPlatforma(env, dane.email, MAIL_NIP(dane.nip), `rejestracja-nip:${zapis.id}`, deps, log)
    return 'nip-zajety'
  }
  const adres = `${base}/rejestracja/potwierdz?t=${encodeURIComponent(token)}`
  const wyslane = await wyslijPlatforma(
    env,
    dane.email,
    {
      temat: 'Potwierdź adres i załóż firmę w Kompletorze',
      akapity: [
        'Dzień dobry,',
        `dziękujemy za rejestrację firmy „${dane.nazwa}” w Kompletorze. Kliknij przycisk, żeby potwierdzić adres e-mail i ustawić hasło. Firma powstanie od razu, a pierwszy miesiąc jest bezpłatny.`,
        'Link działa 24 godziny i tylko raz. Jeśli to nie Ty zakładałeś konto, zignoruj tę wiadomość: bez kliknięcia nic nie powstanie.',
      ],
      przycisk: { tekst: 'Potwierdź i załóż firmę', link: adres },
    },
    `rejestracja:${zapis.id}`,
    deps,
    log,
  )
  return wyslane ? 'link' : 'blad'
}

// ── potwierdzenie ──

/** Strona potwierdzenia (GET): nazwa firmy z ważnej rejestracji albo null. Nic nie zapisuje. */
export async function rejestracjaDoPotwierdzenia(sys: PrismaClient, token: string | null | undefined, now = new Date()): Promise<{ nazwa: string } | null> {
  if (!isTokenShape(token)) return null
  const r = await sys.registration.findUnique({ where: { tokenHash: tokenHash(token) }, select: { nazwa: true, confirmedAt: true, revokedAt: true, expiresAt: true } })
  if (!r || r.confirmedAt || r.revokedAt || r.expiresAt <= now) return null
  return { nazwa: r.nazwa }
}

export type WynikPotwierdzenia =
  | { ok: true; organizationId: string; slug: string; nazwa: string; userId: string; email: string; nip: string; sesja: { token: string; expiresAt: Date } }
  | { ok: false; powod: 'wylaczona' | 'niewazny' | 'uzyty' | 'konto-istnieje' | 'limit' | 'haslo' | 'blad'; message: string }

const PL: Record<string, string> = { ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' }

/** Slug firmy z nazwy + 6 losowych znaków (nazwy się powtarzają; slug nie zdradza liczby firm). */
export function slugRejestracji(nazwa: string, los: string = randomBytes(6).toString('hex').slice(0, 6)): string {
  const rdzen = nazwa
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (z) => PL[z]!)
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '')
  return `${rdzen || 'firma'}-${los}`
}

export interface DepsPotwierdzenia extends DepsPoczty {
  env: Env
  now?: Date
  ipLimiter?: SlidingLimiter
  log?: (m: string) => void
  userAgent?: string | null
  /** Powiadomienie operatora po odpowiedzi (w akcji Next: `after`). */
  poOdpowiedzi?: (fn: () => Promise<void>) => void
  /** Skrót hasła (testy: szybka atrapa). */
  hash?: (haslo: string) => Promise<string>
}

/** Hasło ze strony potwierdzenia: te same reguły co przy ustawianiu hasła z linku resetu i z zaproszenia. */
export function sprawdzHaslo(haslo: string, powtorz: string): string | null {
  if (haslo.length < MIN_PASSWORD_LENGTH || haslo.length > 1024) return MSG_HASLO_SLABE
  if (haslo !== powtorz) return MSG_HASLO_ROZNE
  return null
}

/**
 * Potwierdzenie linkiem (POST) z hasłem ustawianym na tej samej stronie. Jedna transakcja z blokadą NIP-u i wiersza
 * rejestracji: drugi i każdy równoległy klik czeka na pierwszy i dostaje „link już użyty”, a dwie próby z jednym NIP-em
 * (różne adresy) dają jedną firmę. Po transakcji (po odpowiedzi) mail do operatora i sesja właściciela.
 */
export async function potwierdzRejestracje(
  sys: PrismaClient,
  token: string,
  haslo: { haslo: string; powtorz: string },
  ctx: { ip: string },
  deps: DepsPotwierdzenia,
): Promise<WynikPotwierdzenia> {
  const env = deps.env
  const now = deps.now ?? new Date()
  const log = deps.log ?? ((m: string) => console.warn(m))
  if (!rejestracjaOtwarta(env)) return { ok: false, powod: 'wylaczona', message: MSG_NIEDOSTEPNA }
  if (!(deps.ipLimiter ?? potwierdzIpLimiter).hit(ctx.ip, now.getTime())) return { ok: false, powod: 'limit', message: MSG_LIMIT }
  if (!isTokenShape(token)) return { ok: false, powod: 'niewazny', message: MSG_LINK_NIEWAZNY }
  const hash = tokenHash(token)
  // tani odczyt przed argon2: zły albo użyty link nie kosztuje liczenia skrótu
  const wstepnie = await sys.registration.findUnique({ where: { tokenHash: hash }, select: { confirmedAt: true, revokedAt: true, expiresAt: true } }).catch(() => undefined)
  if (wstepnie === undefined) return { ok: false, powod: 'blad', message: MSG_BLAD }
  if (wstepnie?.confirmedAt) return { ok: false, powod: 'uzyty', message: MSG_JUZ_POTWIERDZONE }
  if (!wstepnie || wstepnie.revokedAt || wstepnie.expiresAt <= now) return { ok: false, powod: 'niewazny', message: MSG_LINK_NIEWAZNY }
  const zleHaslo = sprawdzHaslo(haslo.haslo, haslo.powtorz)
  if (zleHaslo) return { ok: false, powod: 'haslo', message: zleHaslo }
  const passwordHash = await (deps.hash ?? hashPassword)(haslo.haslo)
  // bezpiecznik: konto właściciela nigdy z pustym skrótem
  if (!passwordHash) return { ok: false, powod: 'blad', message: MSG_BLAD }
  type Wynik = Exclude<WynikPotwierdzenia, { ok: true }> | { ok: true; organizationId: string; slug: string; nazwa: string; userId: string; email: string; nip: string }
  let w: Wynik
  try {
    w = await sys.$transaction(
      async (tx): Promise<Wynik> => {
        const wiersz = await tx.registration.findUnique({ where: { tokenHash: hash }, select: { id: true, nip: true } })
        if (!wiersz) return { ok: false, powod: 'niewazny', message: MSG_LINK_NIEWAZNY }
        // blokada NIP-u: dwie równoległe próby z jednym NIP-em (różne adresy) idą po kolei, druga widzi firmę pierwszej
        await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtextextended(${'rejestracja-nip:' + wiersz.nip}, 0))) s`
        await tx.$queryRaw`SELECT id FROM "Registration" WHERE id = ${wiersz.id} FOR UPDATE`
        const r = await tx.registration.findUniqueOrThrow({ where: { id: wiersz.id } })
        if (r.confirmedAt) return { ok: false, powod: 'uzyty', message: MSG_JUZ_POTWIERDZONE }
        if (r.revokedAt || r.expiresAt <= now || r.rodzaj !== 'link') return { ok: false, powod: 'niewazny', message: MSG_LINK_NIEWAZNY }
        // konto z tym adresem powstało między formularzem a kliknięciem (np. zaproszenie): hasła nie podmieniamy
        if (await tx.user.findUnique({ where: { email: r.email }, select: { id: true } })) {
          await tx.registration.update({ where: { id: r.id }, data: { revokedAt: now } })
          return { ok: false, powod: 'konto-istnieje', message: MSG_KONTO_ISTNIEJE }
        }
        // okres próbny raz na NIP: firma z tym NIP-em powstała w międzyczasie (inna rejestracja albo operator)
        if (await nipZajety(tx, r.nip)) {
          await tx.registration.update({ where: { id: r.id }, data: { revokedAt: now } })
          return { ok: false, powod: 'niewazny', message: 'Firma z tym NIP-em ma już konto w Kompletorze. Poproś jej właściciela o zaproszenie.' }
        }
        let slug = slugRejestracji(r.nazwa)
        if (await tx.organization.findFirst({ where: { OR: [{ slug }, { id: slug.replace(/-/g, '_') }] }, select: { id: true } })) slug = slugRejestracji(r.nazwa)
        const p = presetNowejFirmy({ slug, name: r.nazwa })
        const settings = { ...((p.settings ?? {}) as Record<string, unknown>), firma: { nazwa: r.nazwa, nip: r.nip } }
        await tx.organization.create({ data: { id: p.id, slug: p.slug, name: p.name, settings: settings as Prisma.InputJsonValue } })
        await applyOrgPresetTx(tx, { ...p, settings })
        const imie = r.email.split('@')[0]!.slice(0, 120)
        const user = await createUserWithHash(tx, { email: r.email, name: imie, passwordHash })
        await tx.membership.create({ data: { organizationId: p.id, userId: user.id, role: 'WLASCICIEL', permissions: [], deniedPermissions: [] } })
        const konto: KontoHostinguDane = {
          stan: 'trial',
          pakiet: PAKIET_PROBNY.pakiet,
          limity: { ...PAKIET_PROBNY.limity },
          koniecProby: koniecOkresuProbnego(now).toISOString(),
          terminPlatnosci: null,
          komunikat: null,
        }
        await tx.hostingAccount.create({ data: { organizationId: p.id, ...wierszZDanych(konto) } })
        const dokumenty = (Array.isArray(r.dokumenty) ? r.dokumenty : []) as { dokument: string; wersja: string }[]
        await tx.documentAcceptance.createMany({
          data: dokumenty.map((d) => ({ organizationId: p.id, dokument: d.dokument, wersja: d.wersja, userId: user.id, email: r.email, imie, ip: r.ip, acceptedAt: now })),
          skipDuplicates: true,
        })
        const zgodaMarketing = { zgoda: r.zgodaMarketing, przy: r.zgodaMarketingAt?.toISOString() ?? null }
        await tx.auditLog.createMany({
          data: [
            { organizationId: p.id, entity: 'Organization', entityId: p.id, actorId: user.id, after: { nazwa: p.name, slug: p.slug, nip: r.nip, zalozona: 'rejestracja', zgodaMarketing } },
            { organizationId: p.id, entity: 'HostingAccount', entityId: p.id, actorId: user.id, after: konto as unknown as Prisma.InputJsonValue },
            { organizationId: p.id, entity: 'DocumentAcceptance', entityId: user.id, actorId: user.id, after: { dokumenty, ip: r.ip, przy: 'rejestracja' } },
          ],
        })
        await tx.registration.update({ where: { id: r.id }, data: { confirmedAt: now, organizationId: p.id } })
        // pozostałe otwarte linki tego adresu i tego NIP-u: zamknięte (i tak skończyłyby się „konto już jest” / „NIP zajęty”)
        await tx.registration.updateMany({
          where: { id: { not: r.id }, confirmedAt: null, revokedAt: null, OR: [{ email: r.email }, { nip: r.nip }] },
          data: { revokedAt: now },
        })
        return { ok: true, organizationId: p.id, slug: p.slug, nazwa: p.name, userId: user.id, email: r.email, nip: r.nip }
      },
      { timeout: 30_000, maxWait: 30_000 },
    )
  } catch (e) {
    // równoległe założenie firmy z tym samym adresem (unikalność konta) albo kolizja sluga: link zostaje ważny
    log(`[rejestracja] potwierdzenie: ${e instanceof Error ? e.name : 'błąd'}${(e as { code?: string })?.code ? ` ${(e as { code?: string }).code}` : ''}`)
    return { ok: false, powod: 'blad', message: MSG_BLAD }
  }
  if (!w.ok) return w
  const adresOperatora = (env['REJESTRACJA_POWIADOMIENIE'] ?? '').trim()
  if (adresOperatora && poprawnyAdres(adresOperatora)) {
    const firma = w
    const fn = async () => {
      await wyslijPlatforma(
        env,
        adresOperatora,
        {
          temat: `Nowa firma w Kompletorze: ${firma.nazwa.slice(0, 80)}`,
          akapity: [`Nowa rejestracja (okres próbny do ${koniecOkresuProbnego(now).toISOString().slice(0, 10)}).`, `Firma: ${firma.nazwa}`, `NIP: ${firma.nip}`, `E-mail właściciela: ${firma.email}`],
        },
        `rejestracja-operator:${firma.organizationId}`,
        deps,
        log,
      )
    }
    ;(deps.poOdpowiedzi ?? ((f) => void f()))(fn)
  }
  // firma już jest: gdy sesja nie powstanie (baza mrugnęła), osoba dostaje „zaloguj się” zamiast błędu serwera
  try {
    const sesja = await startSession(sys, { userId: w.userId, organizationId: w.organizationId, now, userAgent: deps.userAgent ?? null })
    return { ...w, sesja }
  } catch (e) {
    log(`[rejestracja] sesja po założeniu firmy: ${e instanceof Error ? e.name : 'błąd'}`)
    return { ok: false, powod: 'uzyty', message: MSG_SESJA_PADLA }
  }
}

// ── koniec okresu próbnego (worker, klient systemowy) ──

/**
 * Konta `trial` FIRM Z REJESTRACJI (wiersz `Registration` z `organizationId`) po dacie końca próby → `active`
 * (rozliczanie z dołu; regulamin § 7 ust. 6 i § 12). Zaległości tu nie ma: `past_due` z terminem ustawia wyłącznie
 * operator przez API, dzień po terminie nieopłaconej faktury. Informację o końcu próby pokazuje baner (`banerHostingu`
 * z `koniecProby`), więc pole `komunikat` zostaje nietknięte (należy do operatora). Firmy od operatora (także z okresem
 * próbnym ustawionym ręcznie) i self-host: zero zmian, ich stan prowadzi operator. Warunek `stan = trial` w zapisie:
 * powtórka i nakładka z przebiegiem operatora nic nie zmieniają. Każda firma osobno: błąd jednej nie zatrzymuje reszty.
 */
export async function zakonczOkresyProbne(sys: PrismaClient, now: Date, log: (m: string) => void = (m) => console.warn(m)): Promise<number> {
  const zRejestracji = { organization: { registration: { isNot: null } } } as const
  const konta = await sys.hostingAccount.findMany({ where: { stan: 'trial', koniecProby: { lt: now }, ...zRejestracji }, select: { organizationId: true, koniecProby: true }, take: 500 })
  let n = 0
  for (const k of konta) {
    try {
      const zmienione = await sys.$transaction(async (tx) => {
        const u = await tx.hostingAccount.updateMany({
          where: { organizationId: k.organizationId, stan: 'trial', koniecProby: { lt: now }, ...zRejestracji },
          data: { stan: 'active' },
        })
        if (u.count) {
          await tx.auditLog.create({
            data: { organizationId: k.organizationId, entity: 'HostingAccount', entityId: k.organizationId, actorId: 'system:koniec-proby', after: { stan: 'active', koniecProby: k.koniecProby?.toISOString() ?? null } },
          })
        }
        return u.count
      })
      n += zmienione
    } catch (e) {
      log(`[hosting] koniec próby ${k.organizationId}: ${e instanceof Error ? e.name : 'błąd'}`)
    }
  }
  return n
}

/**
 * Firmy z rejestracji, które nie mają jeszcze żadnego konta kanału ani zamówienia: harmonogram workera ich pomija
 * (model obciążenia koszt robią zadania okresowe każdej firmy). Firmy od operatora i self-host: nigdy.
 */
export async function firmyUspione(sys: PrismaClient): Promise<Set<string>> {
  const r = await sys.$queryRaw<{ id: string }[]>`
    SELECT r."organizationId" AS id FROM "Registration" r
    WHERE r."organizationId" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "ChannelConfig" c WHERE c."organizationId" = r."organizationId")
      AND NOT EXISTS (SELECT 1 FROM "Order" o WHERE o."organizationId" = r."organizationId")`
  return new Set(r.map((x) => x.id))
}

/** Tylko do typów stron: dokumenty pokazywane przy zgodach. */
export type { Dokument }

/** Po ilu dniach znika niepotwierdzona rejestracja (polityka prywatności hostingu: 30 dni). */
export const REJESTRACJA_PRZECHOWANIE_MS = 30 * 24 * 3600_000

/**
 * Sprzątanie rejestracji (worker raz na dobę, klient systemowy; zwraca liczbę usuniętych wierszy, jak kroki sprzątania
 * kont). Niepotwierdzone (wygasłe, zastąpione, porzucone, próby odmowne z licznika) starsze niż 30 dni: usunięte w
 * całości. Hasła przed potwierdzeniem nie trzymamy wcale, więc nie ma czego czyścić wcześniej. Potwierdzone zostają
 * (ślad założenia firmy i „okres próbny raz na NIP”).
 */
export async function sprzatajRejestracje(sys: PrismaClient, now = new Date()): Promise<number> {
  const r = await sys.registration.deleteMany({ where: { confirmedAt: null, createdAt: { lt: new Date(now.getTime() - REJESTRACJA_PRZECHOWANIE_MS) } } })
  return r.count
}
