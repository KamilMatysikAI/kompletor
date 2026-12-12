import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { StanWylaczenia } from '@/lib/integracje/zdrowie'
import { WylaczonePoBledach } from './wylaczone-po-bledach'

const now = new Date('2026-12-11T22:32:00Z')
const disabledAt = new Date('2026-12-08T12:10:00Z')
const powod = '5 kolejnych błędów: brak sekretu ALLEGRO_REFRESH_TOKEN'
const ostatniaProba = 'test: brak sekretu ALLEGRO_CLIENT_SECRET'
const stan: StanWylaczenia = { klucz: 'kanal:ALLEGRO/sklep', disabledAt, powod, porazki: 0, ostatniaProba, wlaczanieOd: null }
const sukces = { testOk: true, testCheckedAt: new Date('2026-12-11T22:30:55Z') }

function render(ostatniTest?: { testOk: boolean | null; testCheckedAt: Date | null }, zmiany: Partial<StanWylaczenia> = {}, nazwa?: string) {
  return renderToStaticMarkup(h(WylaczonePoBledach, { stan: { ...stan, ...zmiany }, now, akcja: async () => {}, pola: { konto: 'ALLEGRO/sklep' }, ostatniTest, nazwa }))
}

describe('baner blokady po błędach', () => {
  it('pokazuje nowszy udany test i nadal wymaga zdjęcia blokady, bez dawnych błędów i bieżącego licznika', () => {
    const html = render(sukces)
    expect(html).toContain('Połączenie działa, blokada pozostała.')
    expect(html).toContain('Kompletor zablokował konto')
    expect(html).toContain('Włącz ponownie')
    expect(html).toContain('zdejmuje blokadę po udanym teście')
    expect(html).toContain('banner amber')
    expect(html).not.toContain('0 razy')
    expect(html).not.toContain('ALLEGRO_REFRESH_TOKEN')
    expect(html).not.toContain('ALLEGRO_CLIENT_SECRET')
    expect(html).not.toContain('konto wróci do pracy')
  })

  it.each([
    undefined,
    { testOk: true, testCheckedAt: new Date('2026-12-08T12:09:00Z') },
    { testOk: true, testCheckedAt: disabledAt },
    { testOk: true, testCheckedAt: null },
    { testOk: false, testCheckedAt: sukces.testCheckedAt },
    { testOk: null, testCheckedAt: sukces.testCheckedAt },
  ])('bez nowszego sukcesu pokazuje pierwotny powód raz i ostatnią nieudaną próbę (%j)', (test) => {
    const html = render(test, {}, 'Allegro')
    expect(html).toContain('Allegro: wyłączone po błędach.')
    expect(html.split(powod)).toHaveLength(2)
    expect(html).toContain(ostatniaProba)
    expect(html).toContain('banner red')
    expect(html).not.toContain('0 razy')
    expect(html).not.toContain('Połączenie działa, blokada pozostała.')
    expect(html).toContain('name="konto" value="ALLEGRO/sklep"')
    expect(html).toContain('Włącz ponownie')
  })

  it('zachowuje stan trwającej próby po nowszym udanym teście', () => {
    const html = render(sukces, { wlaczanieOd: new Date('2026-12-11T22:31:00Z') })
    expect(html).toContain('Sprawdzam połączenie')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('disabled=""')
    expect(html).not.toContain(ostatniaProba)
  })

  it('po nowszym sukcesie pomija dawną próbę bez wyniku, a bez sukcesu pozwala ją ponowić', () => {
    const zmiany = { wlaczanieOd: new Date('2026-12-11T22:20:00Z') }
    expect(render(sukces, zmiany)).not.toContain('nie dała wyniku')
    const html = render(undefined, zmiany)
    expect(html).toContain('nie dała wyniku')
    expect(html).not.toContain('disabled=""')
  })

  it('pokazuje późniejszą próbę bez wyniku mimo wcześniejszego udanego testu', () => {
    const test = { ...sukces, testCheckedAt: new Date('2026-12-11T22:20:00Z') }
    const html = render(test, { wlaczanieOd: new Date('2026-12-11T22:24:00Z') })
    expect(html).toContain('Połączenie działa, blokada pozostała.')
    expect(html).toContain('nie dała wyniku')
    expect(html).not.toContain('disabled=""')
  })
})
