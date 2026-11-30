// Dyspozytor z przypiętym adresem: połączenie idzie pod adres zwrócony przez wstrzyknięty resolver (ten, który
// przeszedł kontrolę), a nie pod wynik osobnego zapytania DNS systemu.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bladPrzypiecia, przypietyDispatcher, przypietyFetch } from './przypiete'

let serwer: http.Server
let port = 0
const hosty: string[] = []

beforeAll(async () => {
  serwer = http.createServer((req, res) => {
    hosty.push(String(req.headers.host))
    res.end('ok')
  })
  await new Promise<void>((r) => serwer.listen(0, '127.0.0.1', () => r()))
  port = (serwer.address() as AddressInfo).port
})
afterAll(() => new Promise<void>((r) => serwer.close(() => r())))

describe('przypiety dispatcher', () => {
  it('łączy się z adresem z resolvera (nazwa nie istnieje w DNS systemu), nagłówek Host zostaje nazwą', async () => {
    const zapytania: string[] = []
    const d = przypietyDispatcher(async (h) => (zapytania.push(h), ['127.0.0.1']), () => false)
    const res = await przypietyFetch(`http://nie-istnieje.invalid:${port}/x`, { dispatcher: d })
    expect(await res.text()).toBe('ok')
    expect(zapytania).toEqual(['nie-istnieje.invalid'])
    expect(hosty.at(-1)).toBe(`nie-istnieje.invalid:${port}`)
    await d.close()
  })

  it('adres zablokowany przy łączeniu = brak połączenia, błąd rozpoznawalny', async () => {
    const przed = hosty.length
    const d = przypietyDispatcher(async () => ['127.0.0.1'], (ip) => ip.startsWith('127.'))
    const e = await przypietyFetch(`http://nie-istnieje.invalid:${port}/x`, { dispatcher: d }).catch((x: unknown) => x)
    expect(bladPrzypiecia(e)).toBe(true)
    expect(hosty.length).toBe(przed)
    await d.close()
  })
})
