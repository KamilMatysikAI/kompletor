// bramka API operatora (token, limity, autor) i okres liczników — bez bazy.
import { beforeEach, describe, expect, it } from 'vitest'
import { aktorOperatora, OPERATOR_FAILED_PER_IP, OPERATOR_PER_MINUTE, operatorToken, requireOperator, resetOperatorLimiters, tokenPasuje, trescJson, TrescError } from './dostep'
import { parseOkres } from './zuzycie'

const TOKEN = 'o'.repeat(40)
const env = { OPERATOR_API_TOKEN: TOKEN }
const req = (auth: string | null, ip = '198.51.100.20', extra: Record<string, string> = {}) =>
  new Request('http://localhost/api/operator/v1/firmy', { headers: { 'x-forwarded-for': ip, ...(auth ? { authorization: auth } : {}), ...extra } })

beforeEach(() => resetOperatorLimiters())

describe('requireOperator', () => {
  it('bez tokenu w env (albo za krótkiego) każda trasa = 404, także z nagłówkiem', async () => {
    for (const e of [{}, { OPERATOR_API_TOKEN: 'krotki' }, { OPERATOR_API_TOKEN: '   ' }]) {
      const r = requireOperator(req(`Bearer ${TOKEN}`), { env: e })
      expect(r).toBeInstanceOf(Response)
      expect((r as Response).status).toBe(404)
    }
    expect(operatorToken({ OPERATOR_API_TOKEN: ` ${TOKEN} ` })).toBe(TOKEN)
  })
  it('zły albo brak tokenu = 401; dobry = kontekst z autorem', async () => {
    expect((requireOperator(req(null), { env }) as Response).status).toBe(401)
    expect((requireOperator(req(`Bearer ${TOKEN}x`), { env }) as Response).status).toBe(401)
    expect((requireOperator(req(`Basic ${TOKEN}`), { env }) as Response).status).toBe(401)
    expect(requireOperator(req(`Bearer ${TOKEN}`), { env })).toEqual({ aktor: 'operator' })
    expect(requireOperator(req(`bearer ${TOKEN}`, undefined, { 'kompletor-operator-osoba': 'admin@example.com' }), { env })).toEqual({ aktor: 'operator:admin@example.com' })
  })
  it('porównanie po skrótach: różne długości nie rzucają', () => {
    expect(tokenPasuje(TOKEN, TOKEN)).toBe(true)
    expect(tokenPasuje(TOKEN, 'x')).toBe(false)
    expect(tokenPasuje(TOKEN, null)).toBe(false)
  })
  it('30 nieudanych prób z IP = 429 z Retry-After dla złych tokenów; poprawny token z tego IP przechodzi (r2)', () => {
    const now = () => 1_000_000
    for (let i = 0; i < OPERATOR_FAILED_PER_IP; i++) expect((requireOperator(req('Bearer zly'), { env, now }) as Response).status).toBe(401)
    const r = requireOperator(req('Bearer zly'), { env, now }) as Response
    expect(r.status).toBe(429)
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((requireOperator(req(null), { env, now }) as Response).status).toBe(429)
    expect(requireOperator(req(`Bearer ${TOKEN}`), { env, now })).toEqual({ aktor: 'operator' })
    expect(requireOperator(req(`Bearer ${TOKEN}`, '198.51.100.21'), { env, now })).toEqual({ aktor: 'operator' })
  })
  it('bez adresu klienta (sieć wewnętrzna, brak X-Forwarded-For): złe próby nie blokują nikogo (r2)', () => {
    const now = () => 2_000_000
    const bezIp = (auth: string | null) => new Request('http://localhost/api/operator/v1/firmy', { headers: auth ? { authorization: auth } : {} })
    for (let i = 0; i < OPERATOR_FAILED_PER_IP * 2; i++) expect((requireOperator(bezIp('Bearer zly'), { env, now }) as Response).status).toBe(401)
    expect(requireOperator(bezIp(`Bearer ${TOKEN}`), { env, now })).toEqual({ aktor: 'operator' })
  })
  it('120 żądań na minutę na instalację, potem 429', async () => {
    const now = () => 5_000_000
    for (let i = 0; i < OPERATOR_PER_MINUTE; i++) expect(requireOperator(req(`Bearer ${TOKEN}`), { env, now })).toEqual({ aktor: 'operator' })
    const r = requireOperator(req(`Bearer ${TOKEN}`), { env, now }) as Response
    expect(r.status).toBe(429)
    expect(await r.json()).toMatchObject({ ponowZaSekund: expect.any(Number) })
    expect(requireOperator(req(`Bearer ${TOKEN}`), { env, now: () => 5_000_000 + 61_000 })).toEqual({ aktor: 'operator' })
  })
  it('autor: tylko bezpieczne znaki, max 64', () => {
    const h = (v: string) => ({ get: (n: string) => (n === 'kompletor-operator-osoba' ? v : null) })
    expect(aktorOperatora(h('<script>a b</script>'))).toBe('operator:scriptabscript')
    expect(aktorOperatora(h('ąę'))).toBe('operator')
    expect(aktorOperatora(h('x'.repeat(100)))).toBe(`operator:${'x'.repeat(64)}`)
  })
})

describe('trescJson', () => {
  const r = (body: string, headers: Record<string, string> = {}) => new Request('http://localhost/x', { method: 'PUT', body, headers })
  it('poprawny JSON, zły JSON = 400, ponad 16 KB = 413', async () => {
    expect(await trescJson(r('{"a":1}'))).toEqual({ a: 1 })
    await expect(trescJson(r('{'))).rejects.toMatchObject({ status: 400 })
    await expect(trescJson(r('"' + 'x'.repeat(17 * 1024) + '"'))).rejects.toBeInstanceOf(TrescError)
    await expect(trescJson(r('{}', { 'content-length': String(20 * 1024) }))).rejects.toMatchObject({ status: 413 })
  })
})

describe('parseOkres', () => {
  const q = (s: string) => new URLSearchParams(s)
  it('domyślnie bieżący miesiąc w Polsce (granice o północy czasu polskiego)', () => {
    const o = parseOkres(q(''), new Date('2026-11-12T12:00:00Z'))
    expect(o).toEqual({ od: new Date('2026-10-31T23:00:00Z'), do: new Date('2026-11-30T23:00:00Z'), pelnyMiesiac: true })
    // 31 października 23:30 UTC to już listopad w Polsce
    expect(parseOkres(q(''), new Date('2026-10-31T23:30:00Z')).od).toEqual(new Date('2026-10-31T23:00:00Z'))
  })
  it('miesiac=RRRR-MM, w tym grudzień i miesiąc ze zmianą czasu', () => {
    expect(parseOkres(q('miesiac=2026-12'), new Date())).toEqual({ od: new Date('2026-11-30T23:00:00Z'), do: new Date('2026-12-31T23:00:00Z'), pelnyMiesiac: true })
    expect(parseOkres(q('miesiac=2026-03'), new Date())).toEqual({ od: new Date('2026-02-28T23:00:00Z'), do: new Date('2026-03-31T22:00:00Z'), pelnyMiesiac: true })
  })
  it('od/do: dowolny okres (bez oceny limitu), błędy z polem', () => {
    expect(parseOkres(q('od=2026-11-01T00:00:00Z&do=2026-11-02T00:00:00Z'), new Date()).pelnyMiesiac).toBe(false)
    expect(() => parseOkres(q('miesiac=2026-13'), new Date())).toThrow(/RRRR-MM/)
    expect(() => parseOkres(q('miesiac=2026-11&od=2026-11-01'), new Date())).toThrow()
    expect(() => parseOkres(q('od=2026-11-02&do=2026-11-01'), new Date())).toThrow(/po od/)
    expect(() => parseOkres(q('od=2025-01-01&do=2026-11-01'), new Date())).toThrow(/366/)
    expect(() => parseOkres(q('od=x&do=2026-11-01'), new Date())).toThrow(/od/)
  })
  it('od/do tylko w formacie ISO (r2): rok sam albo data słowna = błąd', () => {
    expect(() => parseOkres(q('od=2026&do=2026-11-01'), new Date())).toThrow(/od/)
    expect(() => parseOkres(q('od=1 Jan 2026&do=2026-11-01'), new Date())).toThrow(/od/)
    expect(() => parseOkres(q('od=2026-11-01&do=Nov 2 2026'), new Date())).toThrow(/do/)
    expect(parseOkres(q('od=2026-11-01&do=2026-11-02T10:00:00Z'), new Date()).od).toEqual(new Date('2026-11-01T00:00:00Z'))
  })
})
