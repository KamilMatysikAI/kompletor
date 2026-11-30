// fetchWithTimeout: limit czasu obejmuje czytanie treści, nie tylko nagłówki; limit rozmiaru treści. Prawdziwy
// serwer HTTP na 127.0.0.1 (zawieszone połączenie da się odtworzyć tylko na gnieździe).
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DOMYSLNY_LIMIT_ODPOWIEDZI_B, fetchWithTimeout, SourceError } from './http'

let serwer: Server
let baza = ''
const otwarte = new Set<import('node:http').ServerResponse>()

beforeAll(async () => {
  serwer = createServer((req, res) => {
    if (req.url === '/milczy') {
      // nagłówki i kawałek treści, potem cisza bez zamknięcia połączenia
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.write('{"a":')
      otwarte.add(res)
      return
    }
    if (req.url === '/duza') {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      const kawalek = Buffer.alloc(64 * 1024, 0x61)
      let n = 0
      const pisz = () => {
        while (n < 40) {
          n++
          if (!res.write(kawalek)) return void res.once('drain', pisz)
        }
        res.end()
      }
      pisz()
      return
    }
    if (req.url === '/duza-naglowek') {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': String(10 * 1024 * 1024) })
      res.write('x')
      otwarte.add(res)
      return
    }
    if (req.url === '/pusta') {
      res.writeHead(204)
      res.end()
      return
    }
    res.writeHead(201, { 'Content-Type': 'application/json', 'X-Test': 'tak' })
    res.end(JSON.stringify({ ok: 'zażółć' }))
  })
  await new Promise<void>((r) => serwer.listen(0, '127.0.0.1', r))
  baza = `http://127.0.0.1:${(serwer.address() as AddressInfo).port}`
})

afterAll(async () => {
  for (const r of otwarte) r.destroy()
  serwer.closeAllConnections()
  await new Promise<void>((r) => serwer.close(() => r()))
})

describe('fetchWithTimeout', () => {
  it('serwer wysyła nagłówki i milknie: czytanie treści kończy się po limicie czasu przejściowym SourceError', async () => {
    const start = Date.now()
    const res = await fetchWithTimeout(fetch, `${baza}/milczy`, {}, 300)
    expect(res.status).toBe(200)
    const blad = await res.json().then(
      () => null,
      (e: unknown) => e,
    )
    expect(Date.now() - start).toBeLessThan(5_000)
    expect(blad).toBeInstanceOf(SourceError)
    expect((blad as SourceError).retryable).toBe(true)
    expect((blad as SourceError).message).toMatch(/czas/)
  }, 10_000)

  it('treść większa niż limit: błąd bez ponawiania, reszta nie jest pobierana', async () => {
    const res = await fetchWithTimeout(fetch, `${baza}/duza`, {}, 5_000, { maxBajtow: 1024 * 1024 })
    const blad = await res.text().then(
      () => null,
      (e: unknown) => e,
    )
    expect(blad).toBeInstanceOf(SourceError)
    expect((blad as SourceError).retryable).toBe(false)
    expect((blad as SourceError).message).toMatch(/większa niż 1 MB/)
    // limit podniesiony dla znanej dużej odpowiedzi
    const duza = await fetchWithTimeout(fetch, `${baza}/duza`, {}, 5_000, { maxBajtow: 4 * 1024 * 1024 })
    expect((await duza.arrayBuffer()).byteLength).toBe(40 * 64 * 1024)
  })

  it('Content-Length ponad limit: odmowa od razu, bez czekania na treść', async () => {
    const res = await fetchWithTimeout(fetch, `${baza}/duza-naglowek`, {}, 5_000, { maxBajtow: 1024 })
    await expect(res.text()).rejects.toMatchObject({ name: 'SourceError', retryable: false })
  })

  it('zwykła odpowiedź: status, nagłówki i treść bez zmian; 204 bez treści; domyślny limit rozsądny', async () => {
    const res = await fetchWithTimeout(fetch, `${baza}/ok`, { method: 'POST', body: '{}' }, 2_000)
    expect(res.status).toBe(201)
    expect(res.ok).toBe(true)
    expect(res.headers.get('x-test')).toBe('tak')
    expect(await res.json()).toEqual({ ok: 'zażółć' })
    const pusta = await fetchWithTimeout(fetch, `${baza}/pusta`, {}, 2_000)
    expect(pusta.status).toBe(204)
    expect(await pusta.text()).toBe('')
    expect(DOMYSLNY_LIMIT_ODPOWIEDZI_B).toBeGreaterThanOrEqual(20 * 1024 * 1024)
  })

  it('atrapa bez strumienia treści (testy adapterów) przechodzi bez zmian', async () => {
    const atrapa = { ok: true, status: 200, json: async () => ({ a: 1 }) } as unknown as Response
    const res = await fetchWithTimeout(async () => atrapa, 'http://example.test/', {}, 1_000)
    expect(res).toBe(atrapa)
  })

  it('brak odpowiedzi przed limitem czasu: przejściowy SourceError jak dotąd', async () => {
    const czeka = (_: string, init?: RequestInit) => new Promise<Response>((_, odrzuc) => init?.signal?.addEventListener('abort', () => odrzuc(new Error('aborted'))))
    await expect(fetchWithTimeout(czeka, 'http://example.test/', {}, 50)).rejects.toMatchObject({ name: 'SourceError', retryable: true })
  })
})
