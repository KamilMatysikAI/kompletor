import { describe, expect, it } from 'vitest'
import { waga } from '../wysylka/przesylka'
import { TEKST_WAGI_PONOWNEJ, tekstWagiPonownej, tekstDlaPakujacego, zrodloPonownejWysylki } from './ponowna-wysylka-widok'

describe('ponowna wysyłka: pomocniki widoku', () => {
  it('ostrzeżenie o wadze mówi o zwróconej paczce i zachowuje wagę, z którą paczka pójdzie', () => {
    const bezUstawien = waga({ weightG: null, weightComplete: false } as Parameters<typeof waga>[0], { weightKg: null } as Parameters<typeof waga>[1])
    const zUstawien = waga({ weightG: null, weightComplete: false } as Parameters<typeof waga>[0], { weightKg: 2.5 } as Parameters<typeof waga>[1])
    for (const w of [bezUstawien, zUstawien]) {
      const t = tekstWagiPonownej(w.problemy[0]!.tekst)
      expect(t.startsWith(`${TEKST_WAGI_PONOWNEJ} (pójdzie z wagą `)).toBe(true)
      expect(t).not.toMatch(/produkty/)
    }
    expect(tekstWagiPonownej(zUstawien.problemy[0]!.tekst)).toBe(`${TEKST_WAGI_PONOWNEJ} (pójdzie z wagą 2,5 kg).`)
    expect(tekstWagiPonownej('inny tekst')).toBe(`${TEKST_WAGI_PONOWNEJ}.`)
  })

  it('źródło z flag i tekst dla pakującego', () => {
    expect(zrodloPonownejWysylki({ flags: { ponownaWysylkaZ: 'z1', ponownaWysylkaNumer: 'N-1' } })).toEqual({ orderId: 'z1', numer: 'N-1' })
    expect(zrodloPonownejWysylki({ flags: {} })).toBeNull()
    expect(tekstDlaPakujacego('N-1')).toContain('N-1')
  })
})
