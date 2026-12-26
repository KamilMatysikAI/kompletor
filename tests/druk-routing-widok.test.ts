// Ustawienia → Druk, „Co na jakiej drukarce” (komponent Routing): drukarka etykiet kolorowych jest do wyboru tylko
// w polu „Pliki produktów”; przypisanie zapisane wcześniej w innym polu zostaje widoczne jako nieprawidłowe.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/app/(panel)/ustawienia/druk/akcje', () => {
  const pusta = async () => ({ error: null, ok: null })
  return { dodaj: pusta, testuj: pusta, uniewaznij: pusta, utworzToken: pusta, wylacz: pusta, zapiszRouting: pusta, zmienNazwe: pusta }
})

const { Routing } = await import('@/app/(panel)/ustawienia/druk/formularz')

const OPCJE = [
  { wartosc: 'A4', etykieta: 'Biuro: A4 (Laserowa), ten komputer' },
  { wartosc: 'TERMICZNA_1', etykieta: 'Biuro: Termiczna 1 (Etykieciarka), ten komputer' },
  { wartosc: 'ETYKIETY_1', etykieta: 'Biuro: Etykiety kolorowe 1 (Kolorowa), ten komputer' },
  { wartosc: 'inny:ETYKIETY_2', etykieta: 'Magazyn: Etykiety kolorowe 2 (Kolorowa B)' },
]

/** opcje pola danego typu: [wartość, tekst] */
function pole(html: string, typ: string): { opcje: [string, string][]; wybrana: string | null } {
  const m = html.match(new RegExp(`<select[^>]*name="r-${typ}"[^>]*>([\\s\\S]*?)</select>`))
  if (!m) throw new Error(`brak pola ${typ}`)
  const opcje = [...m[1]!.matchAll(/<option value="([^"]*)"( selected="")?>([^<]*)<\/option>/g)].map((o) => [o[1]!, o[3]!] as [string, string])
  const wybrana = m[1]!.match(/<option value="([^"]*)" selected="">/)?.[1] ?? null
  return { opcje, wybrana }
}

const render = (wartosci: Record<string, string>, obecne: Record<string, string> = {}) =>
  renderToStaticMarkup(createElement(Routing, { id: 'st1', wartosci, opcje: OPCJE, obecne }))

describe('Routing: drukarka etykiet kolorowych tylko dla plików produktów', () => {
  it('pola innych typów nie pokazują drukarek etykiet kolorowych, pole plików pokazuje', () => {
    const html = render({ karta: 'A4', lista: 'A4', spis: 'A4', etykieta: 'TERMICZNA_1', plik: 'ETYKIETY_1' })
    for (const t of ['karta', 'lista', 'spis', 'etykieta']) {
      const p = pole(html, t)
      expect(p.opcje.map(([w]) => w)).toEqual(['A4', 'TERMICZNA_1'])
    }
    expect(pole(html, 'plik').opcje.map(([w]) => w)).toEqual(['A4', 'TERMICZNA_1', 'ETYKIETY_1', 'inny:ETYKIETY_2'])
    expect(html).not.toContain('data-zle-przypisanie')
  })

  it('zapisane wcześniej przypisanie etykiet do drukarki etykiet kolorowych zostaje widoczne jako nieprawidłowe', () => {
    const html = render({ karta: 'A4', lista: 'A4', spis: 'A4', etykieta: 'inny:ETYKIETY_2', plik: 'ETYKIETY_1' })
    const p = pole(html, 'etykieta')
    expect(p.wybrana).toBe('inny:ETYKIETY_2')
    expect(p.opcje[0]![1]).toBe('Magazyn: Etykiety kolorowe 2 (Kolorowa B) (nieprawidłowe, wybierz inną)')
    expect(p.opcje.slice(1).map(([w]) => w)).toEqual(['A4', 'TERMICZNA_1'])
    expect(html).toContain('data-zle-przypisanie="etykieta"')
    expect(html).toContain('Drukarka etykiet kolorowych drukuje tylko pliki produktów. Wybierz inną drukarkę')
    expect(html).toMatch(/<select[^>]*aria-describedby="r-st1-etykieta-pomoc"[^>]*aria-invalid="true"[^>]*name="r-etykieta"|<select[^>]*name="r-etykieta"[^>]*aria-describedby="r-st1-etykieta-pomoc"[^>]*aria-invalid="true"/)
  })

  it('przypisanie spoza listy bez etykiet kolorowych dalej ma dopisek „niedostępna”', () => {
    const html = render({ karta: 'zniknal:A4_2', lista: 'A4', spis: 'A4', etykieta: 'TERMICZNA_1', plik: 'ETYKIETY_1' }, { karta: 'Stary: A4 nr 2' })
    const p = pole(html, 'karta')
    expect(p.opcje[0]).toEqual(['zniknal:A4_2', 'Stary: A4 nr 2 (niedostępna)'])
    expect(html).not.toContain('data-zle-przypisanie')
  })
})
