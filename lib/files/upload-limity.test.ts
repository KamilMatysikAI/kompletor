// limity uploadu w jednym łańcuchu. Plik ≤ IMAGE_POLICY.maxBytes, pliki razem ≤ UPLOAD_REQUEST_MAX_BYTES (osłona),
// treść żądania trasy wgrywania ≤ UPLOAD_ROUTE_MAX_BYTES (liczona strumieniem, trochę więcej niż osłona, żeby za duże
// pliki dostały komunikat osłony). Reszta panelu (akcje serwera i klon treści dla proxy w next.config.ts) ma mały
// PANEL_BODY_LIMIT_BYTES: pliki nie idą akcją, a trasa wgrywania jest poza proxy.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PUBLIC_FORM_BODY_MAX_BYTES } from '../auth/limit-tresci'
import nextConfig from '../../next.config'
import { CSV_POLICY, IMAGE_POLICY, PANEL_BODY_LIMIT_BYTES, readUploads, UPLOAD_REQUEST_MAX_BYTES, UPLOAD_ROUTE_MAX_BYTES, UPLOAD_ROUTE_MAX_BYTES_CYFROWE } from './upload-guard'
import { LOGO_POLICY } from '../firma/logo'
import { ZDJECIE_ZWROTU_POLICY } from '../zwroty/zdjecie'
import { config as proxyConfig } from '../../proxy'

function bajty(v: unknown): number {
  if (typeof v === 'number') return v
  const m = /^(\d+)(kb|mb|gb)$/i.exec(String(v))
  if (!m) throw new Error(`nieznany limit ${String(v)}`)
  return Number(m[1]) * 1024 ** { kb: 1, mb: 2, gb: 3 }[m[2]!.toLowerCase() as 'kb' | 'mb' | 'gb']
}

describe('limity uploadu: osłona ↔ next.config.ts', () => {
  it('akcje serwera i proxy mają mały limit; trasa wgrywania przyjmuje więcej niż łączny limit osłony', () => {
    const ex = nextConfig.experimental ?? {}
    expect(bajty(ex.serverActions?.bodySizeLimit)).toBe(PANEL_BODY_LIMIT_BYTES)
    expect(bajty(ex.proxyClientMaxBodySize)).toBe(PANEL_BODY_LIMIT_BYTES)
    expect(PANEL_BODY_LIMIT_BYTES).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(UPLOAD_REQUEST_MAX_BYTES).toBeLessThan(UPLOAD_ROUTE_MAX_BYTES)
    expect(IMAGE_POLICY.maxBytes).toBeLessThanOrEqual(UPLOAD_REQUEST_MAX_BYTES)
    // każdy plik z osłony większy niż limit panelu: inaczej nie byłoby po co trasy, a wgranie akcją kończyłoby się błędem Next
    for (const p of [IMAGE_POLICY, CSV_POLICY, LOGO_POLICY, ZDJECIE_ZWROTU_POLICY]) expect(p.maxBytes).toBeGreaterThanOrEqual(PANEL_BODY_LIMIT_BYTES)
  })

  it('trasa wgrywania jest poza proxy (Next nie kopiuje jej treści do pamięci przed odpowiedzią proxy)', () => {
    const wzor = new RegExp(`^${proxyConfig.matcher[0]!}$`)
    expect(wzor.test('/api/wgraj/produkt-zdjecia')).toBe(false)
    expect(wzor.test('/produkty/abc')).toBe(true)
    expect(wzor.test('/api/wydruki/karty')).toBe(true)
    expect(wzor.test('/api/wgrajx')).toBe(true)
  })

  it('publiczne formularze (logowanie, reset, zaproszenie, /start) mają własny, mały limit w proxy; docs podają te same liczby', () => {
    expect(PUBLIC_FORM_BODY_MAX_BYTES).toBe(64 * 1024)
    expect(PUBLIC_FORM_BODY_MAX_BYTES).toBeLessThan(PANEL_BODY_LIMIT_BYTES / 10)
    const docs = readFileSync(path.join(__dirname, '../../docs/instalacja.md'), 'utf8')
    // Caddy: jednostki binarne (MiB), bo „MB” to dla niego 10^6 bajtów, a limity panelu są w MiB
    expect(docs).toContain('max_size 64KiB')
    expect(docs).toContain(`max_size ${PANEL_BODY_LIMIT_BYTES / 1024 / 1024}MiB`)
    expect(docs).toContain(`max_size ${UPLOAD_ROUTE_MAX_BYTES / 1024 / 1024}MiB`)
    expect(docs).toContain('path /api/wgraj/*')
    // plik produktu bez stanu: własna reguła z wyższym limitem, wyjęta z ogólnej (w Caddy wygrywa mniejszy limit)
    expect(docs).toContain('not path /api/wgraj/produkt-plik-cyfrowy')
    expect(docs).toContain(`max_size ${UPLOAD_ROUTE_MAX_BYTES_CYFROWE / 1024 / 1024}MiB`)
    expect(docs).not.toMatch(/max_size d+[KM]B/)
  })

  it('readUploads: suma rozmiarów ponad limit = odmowa przed czytaniem bajtów', async () => {
    let czytane = 0
    const plik = (size: number) => {
      const f = new File([new Uint8Array(1)], 'x.jpg')
      Object.defineProperty(f, 'size', { value: size })
      Object.defineProperty(f, 'arrayBuffer', { value: async () => ((czytane += 1), new ArrayBuffer(0)) })
      return f
    }
    const r = await readUploads([plik(10 * 1024 * 1024), plik(10 * 1024 * 1024), plik(10 * 1024 * 1024)], IMAGE_POLICY, { maxTotalBytes: 25 * 1024 * 1024 })
    expect(r).toMatchObject({ ok: false, code: 'too_big' })
    if (!r.ok) expect(r.message).toContain('w kilku turach')
    expect(czytane).toBe(0)
  })
})
