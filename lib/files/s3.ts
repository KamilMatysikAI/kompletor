// Klient zasobnika zgodnego z S3 (AWS S3, Cloudflare R2, MinIO, Backblaze B2, Hetzner): tylko trzy operacje na
// obiekcie (PUT, GET, DELETE), podpis AWS Signature V4 liczony tutaj na node:crypto.
//
// Dlaczego bez SDK: @aws-sdk/client-s3 to kilkadziesiąt paczek i kilka MB w obrazie, a magazyn plików potrzebuje trzech
// żądań HTTP. Podpis V4 to kilkadziesiąt linii, które da się sprawdzić wzorcowym przykładem z dokumentacji AWS
// (test w s3.test.ts); mniej zależności to też mniej do przeglądu w publicznym repo na AGPL.
//
// Adres zasobnika podaje administrator instalacji w zmiennych środowiskowych (nie użytkownik), więc żądania idą
// zwykłym fetch, bez osłony adresów wewnętrznych: MinIO w tej samej sieci Dockera jest typowym przypadkiem.
import { createHash, createHmac } from 'node:crypto'

export interface KonfiguracjaS3 {
  /** adres usługi, np. https://s3.eu-central-1.amazonaws.com albo http://minio:9000 */
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  /** przedrostek kluczy w zasobniku (np. „kompletor/”), może być pusty */
  prefix: string
  /** „path” = endpoint/bucket/klucz (MinIO, R2), „virtual” = bucket.endpoint/klucz (AWS) */
  styl: 'path' | 'virtual'
  /** limit zapisu i usunięcia */
  timeoutMs: number
  /**
   * limit odczytu (krótszy): odczyt idzie m.in. z wydruków magazynu, które nie mogą czekać na zasobnik, który nie
   * odpowiada; plik do wydruku to kilka KB, pełne zdjęcie kilkaset KB
   */
  timeoutOdczytuMs: number
}

/** Bajty obiektu w zasobniku: interfejs, który magazyn plików woła (w testach podmieniany atrapą). */
export interface ObiektyS3 {
  put(klucz: string, bajty: Buffer, mime: string): Promise<void>
  get(klucz: string): Promise<Buffer | null>
  delete(klucz: string): Promise<void>
}

export class BladS3 extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'BladS3'
  }
}

/** Konfiguracja z env (`S3_*`); brak wymaganej zmiennej = błąd z nazwą zmiennej (start instalacji, nie pierwszy plik). */
export function konfiguracjaS3(env: Record<string, string | undefined> = process.env): KonfiguracjaS3 {
  const wymagane = (n: string) => {
    const v = env[n]?.trim()
    if (!v) throw new Error(`MAGAZYN_PLIKOW=s3 wymaga zmiennej ${n} (docs/instalacja.md, „Magazyn plików”)`)
    return v
  }
  const endpoint = wymagane('S3_ENDPOINT').replace(/\/+$/, '')
  let u: URL
  try {
    u = new URL(endpoint)
  } catch {
    throw new Error('S3_ENDPOINT musi być adresem http(s)://…')
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('S3_ENDPOINT musi być adresem http(s)://…')
  if (u.pathname !== '/' && u.pathname !== '') throw new Error('S3_ENDPOINT bez ścieżki (nazwę zasobnika podaj w S3_BUCKET)')
  const styl = (env['S3_STYLE']?.trim() || 'path') as KonfiguracjaS3['styl']
  if (styl !== 'path' && styl !== 'virtual') throw new Error('S3_STYLE musi być „path” albo „virtual”')
  const bucket = wymagane('S3_BUCKET')
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('S3_BUCKET: nazwa zasobnika z małych liter, cyfr, kropek i myślników')
  const prefix = env['S3_PREFIX']?.trim() ?? ''
  if (prefix && !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*\/$/.test(prefix)) throw new Error('S3_PREFIX: np. „kompletor/” (zakończony ukośnikiem, bez „..”)')
  if (prefix.split('/').includes('..')) throw new Error('S3_PREFIX bez „..”')
  return {
    endpoint: u.origin,
    region: env['S3_REGION']?.trim() || 'us-east-1',
    bucket,
    accessKeyId: wymagane('S3_ACCESS_KEY_ID'),
    secretAccessKey: wymagane('S3_SECRET_ACCESS_KEY'),
    prefix,
    styl,
    timeoutMs: 30_000,
    timeoutOdczytuMs: 5_000,
  }
}

const sha256 = (d: string | Buffer) => createHash('sha256').update(d).digest('hex')
const hmac = (k: Buffer | string, d: string) => createHmac('sha256', k).update(d).digest()

/** Kodowanie ścieżki wg S3 (RFC 3986, „/” zostaje). */
export const kodujSciezke = (p: string) => p.split('/').map((s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/')

export interface DoPodpisu {
  method: string
  url: URL
  /** nagłówki podpisywane (bez authorization); host, x-amz-date i x-amz-content-sha256 dokłada podpis */
  headers: Record<string, string>
  payloadHash: string
  accessKeyId: string
  secretAccessKey: string
  region: string
  now: Date
}

/** Nagłówki żądania z podpisem AWS Signature V4 (usługa s3). */
export function podpiszV4(r: DoPodpisu): Record<string, string> {
  const amzDate = r.now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const dzien = amzDate.slice(0, 8)
  const naglowki: Record<string, string> = {}
  for (const [k, v] of Object.entries(r.headers)) naglowki[k.toLowerCase()] = v.trim().replace(/\s+/g, ' ')
  naglowki['host'] = r.url.host
  naglowki['x-amz-date'] = amzDate
  naglowki['x-amz-content-sha256'] = r.payloadHash
  const nazwy = Object.keys(naglowki).sort()
  const zapytanie = [...r.url.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const kanoniczne = [r.method, r.url.pathname || '/', zapytanie, nazwy.map((n) => `${n}:${naglowki[n]}\n`).join(''), nazwy.join(';'), r.payloadHash].join('\n')
  const zakres = `${dzien}/${r.region}/s3/aws4_request`
  const doPodpisu = ['AWS4-HMAC-SHA256', amzDate, zakres, sha256(kanoniczne)].join('\n')
  const klucz = hmac(hmac(hmac(hmac(`AWS4${r.secretAccessKey}`, dzien), r.region), 's3'), 'aws4_request')
  const podpis = createHmac('sha256', klucz).update(doPodpisu).digest('hex')
  return { ...naglowki, authorization: `AWS4-HMAC-SHA256 Credential=${r.accessKeyId}/${zakres}, SignedHeaders=${nazwy.join(';')}, Signature=${podpis}` }
}

/** Adres obiektu w zasobniku. */
export function adresObiektu(k: KonfiguracjaS3, klucz: string): URL {
  const sciezka = kodujSciezke(`${k.prefix}${klucz}`)
  if (k.styl === 'virtual') {
    const u = new URL(k.endpoint)
    u.hostname = `${k.bucket}.${u.hostname}`
    u.pathname = `/${sciezka}`
    return u
  }
  return new URL(`${k.endpoint}/${k.bucket}/${sciezka}`)
}

/** Klient obiektów S3 na fetch. */
export function klientS3(k: KonfiguracjaS3, f: typeof fetch = fetch): ObiektyS3 {
  const zadanie = async (method: 'PUT' | 'GET' | 'DELETE', klucz: string, body?: Buffer, mime?: string) => {
    const url = adresObiektu(k, klucz)
    const headers = podpiszV4({
      method,
      url,
      headers: mime ? { 'content-type': mime } : {},
      payloadHash: sha256(body ?? ''),
      accessKeyId: k.accessKeyId,
      secretAccessKey: k.secretAccessKey,
      region: k.region,
      now: new Date(),
    })
    delete headers['host'] // ustawia fetch
    try {
      return await f(url, { method, headers, ...(body ? { body: new Uint8Array(body) } : {}), signal: AbortSignal.timeout(method === 'GET' ? k.timeoutOdczytuMs : k.timeoutMs), redirect: 'error' })
    } catch (e) {
      throw new BladS3(`zasobnik plików nie odpowiada (${method}): ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const blad = async (r: Response, op: string) => {
    const tresc = (await r.text().catch(() => '')).slice(0, 300)
    const kod = /<Code>([^<]{1,80})<\/Code>/.exec(tresc)?.[1]
    return new BladS3(`zasobnik plików odrzucił ${op}: HTTP ${r.status}${kod ? ` ${kod}` : ''}`, r.status)
  }
  return {
    async put(klucz, bajty, mime) {
      const r = await zadanie('PUT', klucz, bajty, mime)
      if (!r.ok) throw await blad(r, 'zapis')
      await r.arrayBuffer().catch(() => undefined)
    },
    async get(klucz) {
      const r = await zadanie('GET', klucz)
      if (r.status === 404) {
        await r.arrayBuffer().catch(() => undefined)
        return null
      }
      if (!r.ok) throw await blad(r, 'odczyt')
      try {
        return Buffer.from(await r.arrayBuffer())
      } catch (e) {
        // limit czasu albo zerwane połączenie w trakcie treści: ta sama awaria co brak odpowiedzi (bez statusu)
        throw new BladS3(`zasobnik plików nie odpowiada (GET): ${e instanceof Error ? e.message : String(e)}`)
      }
    },
    async delete(klucz) {
      const r = await zadanie('DELETE', klucz)
      if (!r.ok && r.status !== 404) throw await blad(r, 'usunięcie')
      await r.arrayBuffer().catch(() => undefined)
    },
  }
}
