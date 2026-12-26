// Zwijana sekcja kuriera w Pakowaniu: przycisk w pasku z widocznym napisem „Rozwiń (N)”/„Zwiń”,
// nazwa dostępna bez podwójnej liczby (przegląd 70d9e489), lista zamówień w DOM także w zwiniętej sekcji.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PanelKuriera, PrzelacznikKuriera, SekcjaKuriera } from './sekcja-kuriera'

const sekcja = (otwarta: boolean, ile: number) =>
  renderToStaticMarkup(
    h(SekcjaKuriera, {
      klucz: 'DPD',
      etykieta: 'DPD',
      otwartaNaStart: otwarta,
      children: [h(PrzelacznikKuriera, { key: 'p', etykieta: 'DPD', ile }), h(PanelKuriera, { key: 'l', children: h('p', null, 'wiersze') })],
    }),
  )

/** Tekst, który czytnik ekranu złoży w nazwę przycisku: bez elementów `aria-hidden`. */
function nazwaDostepna(html: string): string {
  const przycisk = /<button[^>]*>([\s\S]*?)<\/button>/.exec(html)?.[1] ?? ''
  return przycisk
    .replace(/<span[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

describe('SekcjaKuriera', () => {
  it('zwinięta: widoczny napis „Rozwiń (N)”, lista ukryta, ale w DOM', () => {
    const t = sekcja(false, 3)
    expect(t).toContain('aria-expanded="false"')
    expect(t).toContain('>Rozwiń (3)<')
    expect(t).toMatch(/<div[^>]*hidden=""[^>]*class="c-panel"><p>wiersze<\/p><\/div>/)
  })

  it('rozwinięta: napis „Zwiń”, lista widoczna', () => {
    const t = sekcja(true, 3)
    expect(t).toContain('aria-expanded="true"')
    expect(t).toContain('>Zwiń<')
    expect(t).not.toMatch(/hidden=""/)
  })

  it('napis z liczbą jest ukryty dla czytnika: liczba w nazwie przycisku tylko raz', () => {
    const t = sekcja(false, 3)
    expect(t).toMatch(/<span class="c-przel-napis" aria-hidden="true">Rozwiń \(3\)<\/span>/)
    expect(nazwaDostepna(t)).toBe('DPD (3 na liście)')
  })

  it('bez zamówień na liście: sam „Rozwiń”, bez liczby', () => {
    const t = sekcja(false, 0)
    expect(t).toContain('>Rozwiń<')
    expect(nazwaDostepna(t)).toBe('DPD')
  })
})
