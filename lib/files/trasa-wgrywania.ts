// Trasa wgrywania plików (app/api/wgraj/[cel]/route.ts). Pliki z przeglądarki nie idą akcją serwera na adresie ekranu,
// bo duży limit treści akcji i proxy w next.config.ts byłby wtedy jeden dla całego panelu (Next kopiuje treść każdego
// żądania przechodzącego przez proxy do pamięci, zanim proxy odpowie). Trasa jest wyłączona z proxy (matcher w proxy.ts),
// więc jej treść nie jest kopiowana, a reszta panelu ma mały limit.
//
// Kolejność, zanim do pamięci trafi choć bajt treści:
//  1. Basic Auth i CSRF tymi samymi funkcjami co proxy.ts (proxy tu nie działa),
//  2. Content-Length ponad limit celu = 413 (bez długości też odmowa: przeglądarka wysyła formularz z długością),
//  3. sesja i uprawnienie celu (`sprawdzDostep`): bez sesji 401, bez uprawnienia 404,
//  4. tylko treść ponad PANEL_BODY_LIMIT_BYTES (duże wgrywanie): najwyżej MAX_ROWNOLEGLYCH naraz w procesie (pamięć
//     kontenera) i jedno naraz na firmę, potem 503. Małe żądanie (formularz bez pliku, małe zdjęcie) nie czeka na cudze
//     wgrywania, a jego odczyt i tak jest przycięty do PANEL_BODY_LIMIT_BYTES,
//  5. treść czytana strumieniem z licznikiem: po przekroczeniu limitu odczyt jest przerywany, nawet gdy klient zaniżył
//     Content-Length; po BEZCZYNNOSC_MS bez nowych bajtów albo po CALY_ODCZYT_MS w sumie też (408), żeby wolny klient
//     nie trzymał miejsca przez domyślne 300 s serwera Node.
// Dopiero potem formularz trafia do tej samej funkcji co dawniej akcja (osłona `readUpload` / `readUploads` w środku).
import { basicAuthResponse } from '@/lib/basic-auth'
import { KOMUNIKAT_CSRF, sprawdzCsrf } from '@/lib/auth/csrf'
import { PANEL_BODY_LIMIT_BYTES, UPLOAD_ROUTE_MAX_BYTES } from '@/lib/files/upload-guard'

export const SCIEZKA_WGRYWANIA = '/api/wgraj/'
/** Równoległe duże wgrywania (treść ponad PANEL_BODY_LIMIT_BYTES) w jednym procesie: każde trzyma w pamięci treść do limitu celu (zdjęcia: 64 MB). */
export const MAX_ROWNOLEGLYCH = 2
/** Odczyt treści: przerwa bez nowych bajtów i cały odczyt (zdjęcia z telefonu na słabym łączu mieszczą się w obu). */
export const BEZCZYNNOSC_MS = 30_000
/**
 * Cały odczyt treści. Komplet UPLOAD_ROUTE_MAX_BYTES (64 MiB = 536,9 Mb) na łączu 2 Mb/s to ok. 268 s, a z narzutem
 * TCP/IP i multipart (ok. 5%) ok. 282 s, więc 4 min ucinały pełne wgranie na wolnym łączu. Górna granica to
 * `requestTimeout` serwera Node: 300 s na całe żądanie (Next go nie zmienia, a serwer zrywa wtedy połączenie bez
 * odpowiedzi). 290 s mieści 64 MiB od ok. 1,9 Mb/s i kończy się przed Node, więc użytkownik dostaje 408 z komunikatem
 * zamiast zerwanego połączenia. Za serwerem pośredniczącym z buforowaniem (Traefik `buffering`) treść przychodzi z
 * sieci lokalnej w ułamku sekundy, a o wolnym łączu decyduje limit czasu odczytu tego serwera.
 */
export const CALY_ODCZYT_MS = 290_000
/** Domyślny `server.requestTimeout` Node (http.Server), którego Next nie nadpisuje. */
export const NODE_REQUEST_TIMEOUT_MS = 300_000

export const KOMUNIKAT_ZA_DUZY = 'Pliki są za duże, żeby wgrać je jednym razem: wgraj je w kilku turach.'
export const KOMUNIKAT_ZAJETE = 'Trwa inne wgrywanie plików. Spróbuj ponownie za chwilę.'
export const KOMUNIKAT_ZA_WOLNO = 'Wgrywanie trwało za długo. Sprawdź połączenie i spróbuj ponownie.'

/** Odpowiedź trasy dla `fetch` z panelu. Formularz bez skryptu (logo) dostaje zamiast tego przekierowanie 303. */
export type OdpowiedzWgrywania<S = unknown> = { stan: S } | { przekierowanie: string } | { blad: string }

export interface CelWgrywania<S = unknown> {
  /** Najwięcej bajtów całej treści żądania (pliki razem z polami formularza). */
  maxBajtow: number
  /** Sesja i uprawnienie przed odczytem treści: `Response` = odmowa (401/403/404), `firma` = klucz limitu na firmę. */
  sprawdzDostep: () => Promise<Response | { firma: string } | null>
  /** Ta sama funkcja co akcja serwera; `redirect()` w środku = przekierowanie. */
  wykonaj: (form: FormData) => Promise<S>
  /** Formularz bez skryptu: dokąd wrócić z komunikatem błędu trasy (413, 503). */
  adresBledu?: (komunikat: string) => string
}

let wTrakcie = 0
const firmyWTrakcie = new Set<string>()
/** Tylko dla testów. */
export const _licznikWgrywan = () => wTrakcie

export class TrescZaDuza extends Error {}
export class TrescZaWolna extends Error {}

/** Treść żądania strumieniem, przerwana po `max` bajtach (`TrescZaDuza`) albo po limicie czasu (`TrescZaWolna`). */
export async function czytajTrescZLimitem(
  body: ReadableStream<Uint8Array> | null,
  max: number,
  czas: { bezczynnoscMs: number; calyMs: number } = { bezczynnoscMs: BEZCZYNNOSC_MS, calyMs: CALY_ODCZYT_MS },
): Promise<Uint8Array<ArrayBuffer>> {
  if (!body) return new Uint8Array(0)
  const reader = body.getReader()
  const kawalki: Uint8Array[] = []
  let razem = 0
  const koniec = Date.now() + czas.calyMs
  for (;;) {
    let t: ReturnType<typeof setTimeout> | undefined
    const stoper = new Promise<never>((_, rej) => {
      t = setTimeout(() => rej(new TrescZaWolna()), Math.max(0, Math.min(czas.bezczynnoscMs, koniec - Date.now())))
    })
    let r: ReadableStreamReadResult<Uint8Array>
    try {
      r = await Promise.race([reader.read(), stoper])
    } catch (e) {
      if (e instanceof TrescZaWolna) await reader.cancel().catch(() => {})
      throw e
    } finally {
      clearTimeout(t)
    }
    const { done, value } = r
    if (done) break
    razem += value.byteLength
    if (razem > max) {
      await reader.cancel().catch(() => {})
      throw new TrescZaDuza()
    }
    kawalki.push(value)
  }
  const out = new Uint8Array(razem)
  let o = 0
  for (const k of kawalki) {
    out.set(k, o)
    o += k.byteLength
  }
  return out
}

function dlugoscZNaglowka(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw.trim())) return null
  return Number(raw.trim())
}

// adres z digest NEXT_REDIRECT: `NEXT_REDIRECT;replace;/adres;307;`
function adresPrzekierowania(e: unknown): string | null {
  const d = (e as { digest?: unknown } | null)?.digest
  if (typeof d !== 'string' || !d.startsWith('NEXT_REDIRECT;')) return null
  const czesci = d.split(';')
  return czesci.slice(2, -2).join(';') || null
}

function czyFetch(req: Request): boolean {
  return (req.headers.get('accept') ?? '').includes('application/json')
}

function przekieruj(adres: string): Response {
  return new Response(null, { status: 303, headers: { location: adres, 'cache-control': 'no-store' } })
}

function odpowiedz(req: Request, cel: CelWgrywania | null, status: number, komunikat: string): Response {
  if (!czyFetch(req) && cel?.adresBledu) return przekieruj(cel.adresBledu(komunikat))
  return Response.json({ blad: komunikat } satisfies OdpowiedzWgrywania, { status, headers: { 'cache-control': 'no-store' } })
}

// Formularz bez skryptu (logo) nie pokazuje surowego JSON-a odmowy: bez sesji wraca na logowanie (jak z proxy), inna
// odmowa wraca na ekran formularza z komunikatem.
async function odmowaDostepu(req: Request, cel: CelWgrywania, odmowa: Response): Promise<Response> {
  if (czyFetch(req) || !cel.adresBledu) return odmowa
  if (odmowa.status === 401) return przekieruj('/logowanie')
  const j = (await odmowa.json().catch(() => null)) as { error?: unknown } | null
  return przekieruj(cel.adresBledu(typeof j?.error === 'string' ? j.error : 'Brak dostępu.'))
}

/** Cała obsługa POST trasy wgrywania dla znalezionego celu (`null` = nie ma takiego celu, 404). */
export async function obsluzWgrywanie(req: Request, cel: CelWgrywania | null, env: Record<string, string | undefined> = process.env): Promise<Response> {
  const pathname = new URL(req.url).pathname
  const basic = basicAuthResponse(pathname, req.headers.get('authorization'), env)
  if (basic) return basic
  const csrf = sprawdzCsrf(req.method, pathname, req.headers, env)
  if (!csrf.ok) return odpowiedz(req, cel, 403, KOMUNIKAT_CSRF)
  if (!cel) return Response.json({ blad: 'Nie znaleziono' } satisfies OdpowiedzWgrywania, { status: 404 })
  const max = Math.min(cel.maxBajtow, UPLOAD_ROUTE_MAX_BYTES)
  const dlugosc = dlugoscZNaglowka(req.headers.get('content-length'))
  if (dlugosc === null) return odpowiedz(req, cel, 411, 'Brak długości treści żądania.')
  if (dlugosc > max) return odpowiedz(req, cel, 413, KOMUNIKAT_ZA_DUZY)
  const dostep = await cel.sprawdzDostep()
  if (dostep instanceof Response) return odmowaDostepu(req, cel, dostep)
  // duże wgrywanie trzyma w pamięci do `max` bajtów: miejsce w procesie i jedno na firmę; małe idzie bez kolejki
  const ciezkie = dlugosc > PANEL_BODY_LIMIT_BYTES
  const firma = dostep?.firma ?? null
  if (ciezkie && (wTrakcie >= MAX_ROWNOLEGLYCH || (firma !== null && firmyWTrakcie.has(firma)))) return odpowiedz(req, cel, 503, KOMUNIKAT_ZAJETE)
  if (ciezkie) {
    wTrakcie += 1
    if (firma !== null) firmyWTrakcie.add(firma)
  }
  try {
    let tresc: Uint8Array<ArrayBuffer> | null
    try {
      tresc = await czytajTrescZLimitem(req.body, ciezkie ? max : Math.min(max, PANEL_BODY_LIMIT_BYTES))
    } catch (e) {
      if (e instanceof TrescZaDuza) return odpowiedz(req, cel, 413, KOMUNIKAT_ZA_DUZY)
      if (e instanceof TrescZaWolna) return odpowiedz(req, cel, 408, KOMUNIKAT_ZA_WOLNO)
      throw e
    }
    let form: FormData
    try {
      form = await new Response(tresc, { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData()
    } catch {
      return odpowiedz(req, cel, 400, 'Nie udało się odczytać formularza. Wybierz pliki jeszcze raz.')
    }
    // surowa treść nie jest już potrzebna: nie trzymamy jej obok plików z formularza przez cały czas akcji
    tresc = null
    try {
      const stan = await cel.wykonaj(form)
      return Response.json({ stan } satisfies OdpowiedzWgrywania, { headers: { 'cache-control': 'no-store' } })
    } catch (e) {
      const adres = adresPrzekierowania(e)
      if (!adres) throw e
      if (!czyFetch(req)) return przekieruj(adres)
      return Response.json({ przekierowanie: adres } satisfies OdpowiedzWgrywania, { headers: { 'cache-control': 'no-store' } })
    }
  } finally {
    if (ciezkie) {
      wTrakcie -= 1
      if (firma !== null) firmyWTrakcie.delete(firma)
    }
  }
}
