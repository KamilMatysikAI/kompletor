// Cena zakupu na karcie produktu: kto ją widzi i jak wygląda wpis historii bez niej.
import { describe, expect, it } from 'vitest'
import { uprawnieniaRoli, type Permission } from '@/lib/auth/uprawnienia'
import { bezCenyZakupu, widziCeneZakupu } from './cena-zakupu'

describe('cena zakupu', () => {
  it('widzi ją osoba z edycją produktów albo raportem sprzedaży; Magazyn domyślnie nie', () => {
    expect(widziCeneZakupu(uprawnieniaRoli('MAGAZYN'))).toBe(false)
    expect(widziCeneZakupu(new Set<Permission>(['panel.podglad', 'ustawienia']))).toBe(false)
    expect(widziCeneZakupu(new Set<Permission>(['panel.podglad', 'produkty.dodawanie']))).toBe(true)
    expect(widziCeneZakupu(new Set<Permission>(['panel.podglad', 'raporty.sprzedaz']))).toBe(true)
    expect(widziCeneZakupu(uprawnieniaRoli('BIURO'))).toBe(true)
    expect(widziCeneZakupu(uprawnieniaRoli('WLASCICIEL'))).toBe(true)
  })

  it('wpis historii traci tylko pole ceny zakupu', () => {
    expect(bezCenyZakupu({ purchasePriceNet: 12.3456, priceGross: 20 })).toEqual({ priceGross: 20 })
    expect(bezCenyZakupu({ purchasePriceNet: 1 })).toEqual({})
    expect(bezCenyZakupu(null)).toBeNull()
    expect(bezCenyZakupu([1])).toEqual([1])
  })
})
