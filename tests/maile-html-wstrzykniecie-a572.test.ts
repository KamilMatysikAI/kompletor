// Poprawki z przeglądu cz. 2 (A-572, DROBNE 6): tytuł linku do płatności wpisuje osoba z panelu i trafia do maila
// przez zmienną {{tytulLinku}}, a numer zamówienia źródłowego przez `ponownaWysylkaZ`. Znaczniki HTML w tych
// wartościach mają dojść do klienta jako tekst, nie jako kod maila. Dane fikcyjne, bez bazy i bez wysyłki.
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const { renderujMail } = await import('@/lib/maile/mail')
const { KONTEKST_PRZYKLADOWY } = await import('@/lib/maile/przyklady')
const { mailZTresci } = await import('@/lib/wiadomosci/kanaly')
const { WARTOSCI_PRZYKLADOWE, zmienneLinku } = await import('@/lib/wiadomosci/dane')
const { wypelnijSzablon } = await import('@/lib/wiadomosci/zmienne')
const { tytulLinku } = await import('@/lib/platnosci-online/link')

const ZLY = '<img src=x onerror="alert(1)"><a href="https://zly.example.test">kliknij</a>'

describe('wstrzyknięcie HTML przez wartości linku w mailu', () => {
  it('tytuł linku ze znacznikami: przechodzi walidację tytułu, w mailu z karty zostaje tekstem', () => {
    const tytul = tytulLinku(ZLY)
    expect(tytul).toBe(ZLY)
    const zmienne = zmienneLinku({ adres: 'https://panel.example.com/zaplac/tokenTestowy', kwotaGr: 1899, waluta: 'PLN', tytul: tytul! })
    const w = wypelnijSzablon({ temat: 'Płatność za zamówienie', tresc: 'Dzień dobry,\n\nTytuł płatności: {{tytulLinku}}\n\nLink: {{linkPlatnosci}}' }, { ...WARTOSCI_PRZYKLADOWE, ...zmienne })
    expect(w.braki).toEqual([])
    const m = mailZTresci({ temat: w.temat, tresc: w.tresc }, KONTEKST_PRZYKLADOWY)
    expect(m.html).not.toContain('<img src=x')
    expect(m.html).not.toContain('onerror="')
    expect(m.html).not.toContain('href="https://zly.example.test"')
    expect(m.html).toContain('&lt;img')
    // wersja tekstowa niesie tytuł dosłownie (to nie jest HTML)
    expect(m.tekst).toContain(ZLY)
  })

  it('numer zamówienia źródłowego ze znacznikami w mailu „Brak płatności” ponownej wysyłki: tekst, nie kod', () => {
    const m = renderujMail('brak-platnosci', KONTEKST_PRZYKLADOWY, { numerZamowienia: 'PW-TEST-1', kwotaGr: 1899, dniDoAnulowania: 5, terminAnulowania: new Date('2026-12-15T10:00:00.000Z'), pozycje: [], ponownaWysylkaZ: ZLY })
    expect(m.html).not.toContain('<img src=x')
    expect(m.html).not.toContain('href="https://zly.example.test"')
    expect(m.html).toContain('&lt;img')
  })
})
