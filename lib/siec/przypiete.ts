// Połączenie z adresem przypiętym do sprawdzenia: nazwa hosta jest rozwiązywana dokładnie raz, przy łączeniu, i każdy
// zwrócony adres przechodzi kontrolę, zanim powstanie gniazdo. Osobne „sprawdź DNS, potem fetch” zostawia okno, w którym
// domena z TTL 0 odpowiada najpierw adresem publicznym, a przy połączeniu wewnętrznym (DNS rebinding).
// TLS dostaje nazwę hosta z adresu (SNI i weryfikacja certyfikatu bez zmian), podmieniamy wyłącznie `lookup`.
import type { LookupAddress } from 'node:dns'
import { Agent, fetch as undiciFetch } from 'undici'

export type Resolver = (host: string) => Promise<string[]>

/** Kod błędu z `lookup`, gdy któryś adres jest zablokowany albo nazwa nie ma adresów. */
export const KOD_ZABLOKOWANY = 'EADRESZABLOKOWANY'

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

/**
 * `lookup` w kształcie `dns.lookup` dla `net`/`tls`: rozwiązuje nazwę wstrzykniętym resolverem, odmawia, gdy którykolwiek
 * adres jest zablokowany (`zablokowany`), i oddaje do połączenia dokładnie te adresy, które sprawdził.
 */
export function przypietyLookup(resolve: Resolver, zablokowany: (ip: string) => boolean, komunikat = 'adres wskazuje sieć wewnętrzną') {
  return (hostname: string, options: { all?: boolean } | number | undefined, cb: LookupCb) => {
    const all = typeof options === 'object' && options !== null && options.all === true
    resolve(hostname).then(
      (ips) => {
        if (!ips.length || ips.some(zablokowany)) return cb(Object.assign(new Error(komunikat), { code: KOD_ZABLOKOWANY }), all ? [] : '', 4)
        const fam = (ip: string) => (ip.includes(':') ? 6 : 4)
        if (all) return cb(null, ips.map((address) => ({ address, family: fam(address) })))
        return cb(null, ips[0]!, fam(ips[0]!))
      },
      (e: NodeJS.ErrnoException) => cb(e, all ? [] : '', 4),
    )
  }
}

/** Dyspozytor undici, którego każde nowe połączenie (także po przekierowaniu) przechodzi `przypietyLookup`. */
export function przypietyDispatcher(resolve: Resolver, zablokowany: (ip: string) => boolean): Agent {
  return new Agent({ connect: { lookup: przypietyLookup(resolve, zablokowany) as never } })
}

/** Kod błędu przypięcia w łańcuchu przyczyn błędu `fetch` (undici owija błąd gniazda w `TypeError: fetch failed`). */
export function bladPrzypiecia(e: unknown): boolean {
  for (let x: unknown = e, i = 0; x && i < 5; x = (x as { cause?: unknown }).cause, i++) {
    if ((x as { code?: unknown }).code === KOD_ZABLOKOWANY) return true
  }
  return false
}

type PrzypietyInit = RequestInit & { dispatcher?: Agent }

/**
 * `FormData` z wbudowanego fetch Node to inna klasa niż `FormData` pakietu undici: fetch undici jej nie rozpoznaje
 * i wysyła `String(body)` („[object FormData]”) jako text/plain, a Mirakl/Empik odpowiada 415. Serializujemy ją
 * wbudowanym `Response` (ten sam algorytm co wbudowany fetch): bajty multipart i typ treści z granicą zgodną z treścią.
 * Jawny `Content-Type` wywołującego zostaje, jak w fetch.
 */
async function trescDlaUndici(init: PrzypietyInit | undefined): Promise<PrzypietyInit | undefined> {
  if (!init || !(init.body instanceof FormData)) return init
  const zserializowana = new Response(init.body)
  const naglowki = new Headers(init.headers)
  if (!naglowki.has('content-type')) naglowki.set('content-type', zserializowana.headers.get('content-type')!)
  return { ...init, headers: naglowki, body: new Uint8Array(await zserializowana.arrayBuffer()) }
}

/** fetch undici (zgodny z dyspozytorem z tej samej wersji pakietu, niezależnie od wersji Node). */
export const przypietyFetch = async (url: string, init?: PrzypietyInit): Promise<Response> =>
  (undiciFetch as unknown as (url: string, init?: PrzypietyInit) => Promise<Response>)(url, await trescDlaUndici(init))
