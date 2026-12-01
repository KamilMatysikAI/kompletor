// Treść żądań przez fetch undici z przypiętym adresem (tryb hostowany): multipart z globalnego `FormData` musi dojść
// jako `multipart/form-data` z granicą zgodną z treścią i nazwą pliku. Atrapa to prawdziwy serwer HTTP, który jak
// Mirakl odrzuca 415 wszystko inne (fetch undici z pakietu nie rozpoznaje `FormData` z wbudowanego fetch Node i wysyła
// `[object FormData]` jako text/plain).
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Throttle } from '../zrodla/http'
import { MiraklWriter } from '../zrodla/mirakl'
import { przypietyDispatcher, przypietyFetch } from './przypiete'

let serwer: http.Server
let port = 0
const odebrane: { ct: string; tresc: string; metoda: string }[] = []

/** 415, gdy typ treści nie jest multipart z granicą obecną w treści albo część `file` nie ma nazwy pliku. */
function sprawdzMultipart(ct: string, tresc: string): boolean {
  const m = /^multipart\/form-data;\s*boundary=("?)([^";]+)\1/i.exec(ct)
  if (!m) return false
  const granica = `--${m[2]}`
  if (!tresc.startsWith(granica) || !tresc.trimEnd().endsWith(`${granica}--`)) return false
  return /Content-Disposition: form-data; name="file"; filename="[^"]+"/.test(tresc)
}

beforeAll(async () => {
  serwer = http.createServer((req, res) => {
    const czesci: Buffer[] = []
    req.on('data', (c: Buffer) => czesci.push(c))
    req.on('end', () => {
      const ct = String(req.headers['content-type'] ?? '')
      const tresc = Buffer.concat(czesci).toString('utf8')
      odebrane.push({ ct, tresc, metoda: String(req.method) })
      if (req.url?.includes('/imports') && !sprawdzMultipart(ct, tresc)) {
        res.writeHead(415, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ message: 'Unsupported Media Type', status: 415 }))
        return
      }
      res.writeHead(201, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ import_id: 4242, ct }))
    })
  })
  await new Promise<void>((r) => serwer.listen(0, '127.0.0.1', () => r()))
  port = (serwer.address() as AddressInfo).port
})
afterAll(() => new Promise<void>((r) => serwer.close(() => r())))

const formularz = () => {
  const f = new FormData()
  f.append('file', new Blob(['"offer-sku";"quantity"\n"A-1";"3"\n'], { type: 'text/csv' }), 'stany-test.csv')
  return f
}

describe('fetch z przypiętym adresem: treść żądania', () => {
  it('FormData idzie jako multipart z granicą i nazwą pliku', async () => {
    const d = przypietyDispatcher(async () => ['127.0.0.1'], () => false)
    const res = await przypietyFetch(`http://sklep.invalid:${port}/api/offers/stock/imports`, { method: 'POST', body: formularz(), dispatcher: d })
    expect(res.status).toBe(201)
    const o = odebrane.at(-1)!
    expect(o.ct).toMatch(/^multipart\/form-data; boundary=/)
    expect(o.tresc).toContain('"A-1";"3"')
    await d.close()
  })

  it('nagłówki wywołującego zostają (Authorization), typ treści ustawia multipart', async () => {
    const d = przypietyDispatcher(async () => ['127.0.0.1'], () => false)
    const naglowki = new Headers({ Authorization: 'klucz', Accept: 'application/json' })
    const res = await przypietyFetch(`http://sklep.invalid:${port}/api/offers/imports`, { method: 'POST', headers: naglowki, body: formularz(), dispatcher: d })
    expect(res.status).toBe(201)
    await d.close()
  })

  it('import stanów Empik (STO01) przez MiraklWriter na tym transporcie: 201 i import_id', async () => {
    const d = przypietyDispatcher(async () => ['127.0.0.1'], () => false)
    const f = (u: string, i?: RequestInit) => przypietyFetch(u, { ...(i ?? {}), dispatcher: d })
    const w = new MiraklWriter(`http://mirakl.invalid:${port}/api`, 'klucz-testowy', f, new Throttle(0))
    const r = await w.send('POST', '/offers/stock/imports', formularz())
    expect(r.status).toBe(201)
    expect(r.body?.['import_id']).toBe(4242)
    await d.close()
  })

  it('pozostałe rodzaje treści bez zmian: JSON, tekst, bajty, URLSearchParams, Blob', async () => {
    const d = przypietyDispatcher(async () => ['127.0.0.1'], () => false)
    const u = `http://sklep.invalid:${port}/x`
    const przypadki: [BodyInit, string | null, string][] = [
      [JSON.stringify({ a: 1 }), 'text/plain;charset=UTF-8', '{"a":1}'],
      [new Uint8Array([65, 66]), null, 'AB'],
      [new URLSearchParams({ a: '1' }), 'application/x-www-form-urlencoded;charset=UTF-8', 'a=1'],
      [new Blob(['%PDF'], { type: 'application/pdf' }), 'application/pdf', '%PDF'],
    ]
    for (const [body, ct, tresc] of przypadki) {
      await przypietyFetch(u, { method: 'POST', body, dispatcher: d })
      const o = odebrane.at(-1)!
      if (ct) expect(o.ct).toBe(ct)
      expect(o.tresc).toBe(tresc)
    }
    // jawny typ treści wywołującego nie jest nadpisywany
    await przypietyFetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', dispatcher: d })
    expect(odebrane.at(-1)!.ct).toBe('application/json')
    await d.close()
  })
})
