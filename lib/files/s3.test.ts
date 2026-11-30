// Podpis AWS Signature V4 (wzorcowe przykłady z dokumentacji S3, „Signature Calculations for the Authorization
// Header: Transferring Payload in a Single Chunk”), konfiguracja z env, klient na atrapie fetch, klucze magazynu
// i limity miejsca. Bez bazy i bez sieci.
import { describe, expect, it } from 'vitest'
import { adresObiektu, BladS3, klientS3, konfiguracjaS3, podpiszV4 } from './s3'
import { kluczObiektu, rodzajMagazynu, sprawdzKlucz } from './magazyn'
import { komunikatBrakuMiejsca, limityZEnv } from './miejsce'

const AWS = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', now: new Date('2013-05-24T00:00:00Z') }
const PUSTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

describe('podpis V4', () => {
  it('GET obiektu z nagłówkiem Range (przykład z dokumentacji AWS)', () => {
    const h = podpiszV4({ ...AWS, method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), headers: { Range: 'bytes=0-9' }, payloadHash: PUSTY })
    expect(h['authorization']).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    )
    expect(h['x-amz-date']).toBe('20130524T000000Z')
  })

  it('GET z parametrami zapytania w kolejności alfabetycznej (lista obiektów, przykład AWS)', () => {
    const h = podpiszV4({ ...AWS, method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J'), headers: {}, payloadHash: PUSTY })
    expect(h['authorization']).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7')
  })
})

const ENV = { S3_ENDPOINT: 'http://minio:9000', S3_BUCKET: 'pliki-test', S3_ACCESS_KEY_ID: 'klucz', S3_SECRET_ACCESS_KEY: 'sekret' }

describe('konfiguracja S3', () => {
  it('domyślnie styl ścieżki, region us-east-1, bez przedrostka', () => {
    expect(konfiguracjaS3(ENV)).toMatchObject({ endpoint: 'http://minio:9000', region: 'us-east-1', styl: 'path', prefix: '', timeoutMs: 30_000, timeoutOdczytuMs: 5_000 })
  })
  it('brak zmiennej = błąd z jej nazwą; zły adres, zasobnik i przedrostek odrzucone', () => {
    expect(() => konfiguracjaS3({ ...ENV, S3_SECRET_ACCESS_KEY: '' })).toThrow(/S3_SECRET_ACCESS_KEY/)
    expect(() => konfiguracjaS3({ ...ENV, S3_ENDPOINT: 'ftp://x' })).toThrow(/S3_ENDPOINT/)
    expect(() => konfiguracjaS3({ ...ENV, S3_ENDPOINT: 'https://x/zasobnik' })).toThrow(/bez ścieżki/)
    expect(() => konfiguracjaS3({ ...ENV, S3_BUCKET: 'Zły_Zasobnik' })).toThrow(/S3_BUCKET/)
    expect(() => konfiguracjaS3({ ...ENV, S3_PREFIX: '../x/' })).toThrow(/S3_PREFIX/)
  })
  it('adres obiektu: ścieżka albo host zasobnika, z przedrostkiem', () => {
    expect(adresObiektu(konfiguracjaS3({ ...ENV, S3_PREFIX: 'kompletor/' }), 'firma_a/zdjecia/x/o').toString()).toBe('http://minio:9000/pliki-test/kompletor/firma_a/zdjecia/x/o')
    expect(adresObiektu(konfiguracjaS3({ ...ENV, S3_ENDPOINT: 'https://s3.example.com', S3_STYLE: 'virtual' }), 'f/a').toString()).toBe('https://pliki-test.s3.example.com/f/a')
  })
})

describe('klient S3 (atrapa fetch)', () => {
  it('PUT z typem i podpisem, GET 404 = null, DELETE 404 bez błędu, odmowa z kodem błędu', async () => {
    const zadania: { method: string; url: string; headers: Record<string, string> }[] = []
    const odp: Response[] = [new Response(null, { status: 200 }), new Response('', { status: 404 }), new Response('', { status: 404 }), new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })]
    const f = (async (url: URL, init: RequestInit) => {
      zadania.push({ method: init.method!, url: url.toString(), headers: init.headers as Record<string, string> })
      return odp.shift()!
    }) as unknown as typeof fetch
    const k = klientS3(konfiguracjaS3(ENV), f)
    await k.put('firma_a/x', Buffer.from('abc'), 'image/webp')
    expect(await k.get('firma_a/x')).toBeNull()
    await k.delete('firma_a/x')
    await expect(k.get('firma_a/x')).rejects.toThrow(/HTTP 403 AccessDenied/)
    expect(zadania[0]).toMatchObject({ method: 'PUT', url: 'http://minio:9000/pliki-test/firma_a/x' })
    expect(zadania[0]!.headers['content-type']).toBe('image/webp')
    expect(zadania[0]!.headers['authorization']).toMatch(/^AWS4-HMAC-SHA256 Credential=klucz\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/)
    expect(zadania[0]!.headers['host']).toBeUndefined()
  })

  it('odczyt z krótszym limitem czasu; zerwany odczyt treści = BladS3 bez statusu (awaria połączenia)', async () => {
    const limity: number[] = []
    const f = (async (_url: URL, init: RequestInit) => {
      limity.push(init.method === 'GET' ? 1 : 0)
      const body = new ReadableStream({ start: (c) => c.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError')) })
      return new Response(body, { status: 200 })
    }) as unknown as typeof fetch
    const k = klientS3({ ...konfiguracjaS3(ENV), timeoutOdczytuMs: 5 }, f)
    const e = await k.get('firma_a/x').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(BladS3)
    expect((e as BladS3).status).toBeUndefined()
    expect(limity).toEqual([1])
  })
})

describe('klucze magazynu', () => {
  it('klucz obiektu zaczyna się od firmy; zła ścieżka i firma odrzucone', () => {
    expect(kluczObiektu({ organizationId: 'firma_a', sciezka: 'zdjecia/abc/o' })).toBe('firma_a/zdjecia/abc/o')
    for (const sciezka of ['../firma_b/x', 'zdjecia/../../x', '/zdjecia/x', 'Zdjecia/x', 'zdjecia//x', ''])
      expect(() => sprawdzKlucz({ organizationId: 'firma_a', sciezka })).toThrow(/ścieżka/)
    expect(() => sprawdzKlucz({ organizationId: 'firma/a', sciezka: 'x' })).toThrow(/firmy/)
  })
  it('rodzaj magazynu z env: domyślnie baza, nieznany = błąd', () => {
    expect(rodzajMagazynu({})).toBe('baza')
    expect(rodzajMagazynu({ MAGAZYN_PLIKOW: 's3' })).toBe('s3')
    expect(() => rodzajMagazynu({ MAGAZYN_PLIKOW: 'dysk' })).toThrow(/MAGAZYN_PLIKOW/)
  })
})

describe('limity miejsca', () => {
  it('self-host bez limitów nawet z ustawionymi zmiennymi; hosted z limitem w MB', () => {
    expect(limityZEnv({ LIMIT_MIEJSCA_FIRMY_MB: '10', LIMIT_PRODUKTOW_FIRMY: '5' })).toBeNull()
    expect(limityZEnv({ APP_MODE: 'hosted' })).toBeNull()
    expect(limityZEnv({ APP_MODE: 'hosted', LIMIT_MIEJSCA_FIRMY_MB: '10' })).toEqual({ bajty: 10 * 1024 * 1024, produkty: null })
    expect(() => limityZEnv({ APP_MODE: 'hosted', LIMIT_PRODUKTOW_FIRMY: '-1' })).toThrow(/LIMIT_PRODUKTOW_FIRMY/)
  })
  it('komunikat po polsku z zajętością i limitem', () => {
    expect(komunikatBrakuMiejsca({ aktywne: 1 * 1024 * 1024, archiwum: 0.5 * 1024 * 1024 }, 2 * 1024 * 1024)).toBe(
      'Brak miejsca na pliki firmy: zajęte 1,5 MB z 2 MB w pakiecie (zdjęcia w użyciu 1 MB, archiwum usuniętych zdjęć 0,5 MB). Usunięcie zdjęcia nie zwalnia miejsca, bo zdjęcie trafia do archiwum. Zmień pakiet na większy albo napisz do operatora instalacji.',
    )
  })
})
