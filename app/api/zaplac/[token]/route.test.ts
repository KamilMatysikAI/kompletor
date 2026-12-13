// „Zapłać przez PayU”: 303 do bramki albo z powrotem na stronę linku z kodem błędu, nagłówki prywatności, GET 405,
// nieudana próba zgadywania liczona do limitu adresu. Logika linku podmieniona (testy integracyjne linku).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rozpocznij = vi.fn()
const zapiszNieudane = vi.fn()
vi.mock('@/lib/platnosci-online/link', () => ({
  MSG_BRAMKA_NIEDOSTEPNA: 'bramka',
  MSG_ZA_DUZO_PROB: 'limit',
  rozpocznijPlatnosc: (...a: unknown[]) => rozpocznij(...a),
  zapiszNieudane: (...a: unknown[]) => zapiszNieudane(...a),
}))

const { GET, POST } = await import('./route')

const TOKEN = 'A'.repeat(43)
const ctx = { params: Promise.resolve({ token: TOKEN }) }
const zadanie = () => new Request(`https://panel.example.com/api/zaplac/${TOKEN}`, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.5' } })

function naglowkiPrywatnosci(r: Response) {
  expect(r.headers.get('referrer-policy')).toBe('no-referrer')
  expect(r.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  expect(r.headers.get('cache-control')).toBe('no-store')
}

beforeEach(() => {
  rozpocznij.mockReset()
  zapiszNieudane.mockReset()
})

describe('POST /api/zaplac/[token]', () => {
  it('sukces = 303 do bramki PayU z nagłówkami prywatności', async () => {
    rozpocznij.mockResolvedValue({ ok: true, url: 'https://merch.snd.payu.example/pay/?orderId=X' })
    const r = await POST(zadanie(), ctx)
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toBe('https://merch.snd.payu.example/pay/?orderId=X')
    naglowkiPrywatnosci(r)
    expect(rozpocznij).toHaveBeenCalledWith(TOKEN, { ip: expect.any(String) })
  })

  it('odmowa = 303 na stronę linku z kodem: nieaktualny, limit, bramka; zgadywanie liczone do limitu adresu', async () => {
    rozpocznij.mockResolvedValueOnce({ ok: false, blad: 'cokolwiek', zgadywanie: true })
    const r = await POST(zadanie(), ctx)
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toBe(`/zaplac/${TOKEN}?blad=nieaktualny`)
    naglowkiPrywatnosci(r)
    expect(zapiszNieudane).toHaveBeenCalledTimes(1)
    rozpocznij.mockResolvedValueOnce({ ok: false, blad: 'limit', limit: true })
    expect((await POST(zadanie(), ctx)).headers.get('location')).toBe(`/zaplac/${TOKEN}?blad=limit`)
    rozpocznij.mockResolvedValueOnce({ ok: false, blad: 'bramka' })
    expect((await POST(zadanie(), ctx)).headers.get('location')).toBe(`/zaplac/${TOKEN}?blad=bramka`)
    expect(zapiszNieudane).toHaveBeenCalledTimes(1)
  })

  it('wyjątek = powrót z kodem „bramka”', async () => {
    rozpocznij.mockRejectedValueOnce(new Error('baza'))
    const r = await POST(zadanie(), ctx)
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toBe(`/zaplac/${TOKEN}?blad=bramka`)
  })

  it('GET = 405 z Allow: POST i nagłówkami prywatności, bez rozpoczęcia płatności', () => {
    const r = GET()
    expect(r.status).toBe(405)
    expect(r.headers.get('allow')).toBe('POST')
    naglowkiPrywatnosci(r)
    expect(rozpocznij).not.toHaveBeenCalled()
  })
})
