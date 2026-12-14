// Trasa powiadomień PayU: limit treści (nagłówek i strumień bez Content-Length), błąd strumienia ≠ „za duże”,
// przekazanie podpisu z obu nazw nagłówka, GET 405. Logika powiadomienia podmieniona (testy integracyjne linku).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const obsluz = vi.fn()
vi.mock('@/lib/platnosci-online/link', () => ({ MAX_POWIADOMIENIA_B: 64 * 1024, obsluzPowiadomieniePayu: (...a: unknown[]) => obsluz(...a) }))

const { GET, POST } = await import('./route')

const URL_TRASY = 'https://panel.example.com/api/platnosci/payu/notify'

/** Strumień z kawałków, bez Content-Length; `blad` = zerwanie po kawałkach. */
function strumien(kawalki: Uint8Array[], blad = false): ReadableStream<Uint8Array> {
  let i = 0
  return new ReadableStream({
    pull(c) {
      if (i < kawalki.length) c.enqueue(kawalki[i++]!)
      else if (blad) c.error(new TypeError('połączenie zerwane'))
      else c.close()
    },
  })
}

const zadanie = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request(URL_TRASY, { method: 'POST', body, headers, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) } as RequestInit)

beforeEach(() => {
  obsluz.mockReset()
  obsluz.mockResolvedValue({ status: 200, body: { ok: true } })
})

describe('POST /api/platnosci/payu/notify', () => {
  it('przekazuje treść i podpis (OpenPayu-Signature albo X-OpenPayU-Signature), zwraca kod z obsługi', async () => {
    const r = await POST(zadanie('{"order":{}}', { 'OpenPayu-Signature': 'signature=abc;algorithm=MD5' }))
    expect(r.status).toBe(200)
    expect(obsluz).toHaveBeenLastCalledWith({ cialo: '{"order":{}}', naglowek: 'signature=abc;algorithm=MD5' })
    obsluz.mockResolvedValueOnce({ status: 400, body: { error: 'Nieprawidłowy podpis PayU.' } })
    const r2 = await POST(zadanie('{}', { 'X-OpenPayU-Signature': 'signature=def' }))
    expect(r2.status).toBe(400)
    expect(obsluz).toHaveBeenLastCalledWith({ cialo: '{}', naglowek: 'signature=def' })
  })

  it('za duży Content-Length = 413 bez czytania; strumień > 64 KB bez Content-Length = 413', async () => {
    expect((await POST(zadanie('x', { 'Content-Length': String(64 * 1024 + 1) }))).status).toBe(413)
    const kawalek = new Uint8Array(16 * 1024).fill(120)
    const r = await POST(zadanie(strumien([kawalek, kawalek, kawalek, kawalek, kawalek])))
    expect(r.status).toBe(413)
    expect(obsluz).not.toHaveBeenCalled()
  })

  it('zerwany strumień = 400, nie „za duże”', async () => {
    const r = await POST(zadanie(strumien([new TextEncoder().encode('{"ord')], true)))
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ error: 'Nie udało się odczytać powiadomienia.' })
    expect(obsluz).not.toHaveBeenCalled()
  })

  it('wyjątek w obsłudze = 500 (PayU ponawia), bez szczegółów błędu', async () => {
    obsluz.mockRejectedValueOnce(new Error('szczegół wewnętrzny'))
    const r = await POST(zadanie('{}'))
    expect(r.status).toBe(500)
    expect(JSON.stringify(await r.json())).not.toContain('szczegół')
  })

  it('GET = 405 z Allow: POST', () => {
    const r = GET()
    expect(r.status).toBe(405)
    expect(r.headers.get('allow')).toBe('POST')
  })
})
