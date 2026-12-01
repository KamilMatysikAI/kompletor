// Sieć punktów odbioru: przewoźnik, metoda dostawy kanału i format kodu (dane fikcyjne).
import { describe, expect, it } from 'vitest'
import { paczkopunktZMetodyPaczkomatowej, punktTejSamejSieci, siecPrzewoznika, siecStaregoPunktu } from './siec-punktow'

describe('siecPrzewoznika', () => {
  it('przewoźnicy z punktami mają sieć, kurierzy pod adres i Allegro nie', () => {
    expect(siecPrzewoznika('PACZKOMATY')).toBe('INPOST')
    expect(siecPrzewoznika('ORLEN_PACZKA')).toBe('ORLEN')
    expect(siecPrzewoznika('DPD')).toBe('DPD')
    expect(siecPrzewoznika('DPD_EMPIK')).toBe('DPD_EMPIK')
    expect(siecPrzewoznika('GLS')).toBe('GLS')
    expect(siecPrzewoznika('INPOST_KURIER')).toBeNull()
    expect(siecPrzewoznika('ALLEGRO')).toBeNull()
    expect(siecPrzewoznika(null)).toBeNull()
  })
})

describe('siecStaregoPunktu', () => {
  it('przewoźnik z siecią rozstrzyga sam', () => {
    expect(siecStaregoPunktu({ carrier: 'PACZKOMATY', metodaDostawy: 'Kurier DPD', punkt: 'TST01M' })).toBe('INPOST')
  })
  it('Wysyłam z Allegro: sieć z metody dostawy, potwierdzona formatem kodu', () => {
    expect(siecStaregoPunktu({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro Paczkomaty InPost', punkt: 'TST01M' })).toBe('INPOST')
    // kod z czterema literami przed cyframi to też paczkomat
    expect(siecStaregoPunktu({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro Paczkomaty InPost', punkt: 'TSTX01M' })).toBe('INPOST')
    expect(siecStaregoPunktu({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro Paczkomaty InPost', punkt: 'XX-000001-00-00' })).toBeNull()
    expect(siecStaregoPunktu({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro Automat ORLEN Paczka', punkt: 'XX-000001-00-00' })).toBe('ORLEN')
    expect(siecStaregoPunktu({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro One Box', punkt: 'TST01M' })).toBeNull()
    expect(siecStaregoPunktu({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro Automat DHL BOX 24/7', punkt: 'TST01M' })).toBeNull()
    expect(siecStaregoPunktu({ carrier: null, metodaDostawy: 'Paczkomaty InPost', punkt: 'TST01M' })).toBe('INPOST')
  })
  it('bez punktu albo bez metody: brak sieci', () => {
    expect(siecStaregoPunktu({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro Paczkomaty InPost', punkt: null })).toBeNull()
    expect(siecStaregoPunktu({ carrier: 'ALLEGRO', metodaDostawy: null, punkt: 'TST01M' })).toBeNull()
  })
})

describe('punktTejSamejSieci', () => {
  const allegro = { carrier: 'ALLEGRO' as const, metodaDostawy: 'Allegro Paczkomaty InPost', punkt: 'TST01M' }
  it('ten sam kod i ta sama sieć: tak; inny kod albo inna sieć: nie', () => {
    expect(punktTejSamejSieci('PACZKOMATY', 'tst01m', allegro)).toBe(true)
    expect(punktTejSamejSieci('PACZKOMATY', 'TST02M', allegro)).toBe(false)
    expect(punktTejSamejSieci('DPD', 'TST01M', allegro)).toBe(false)
    expect(punktTejSamejSieci('INPOST_KURIER', 'TST01M', allegro)).toBe(false)
    expect(punktTejSamejSieci('PACZKOMATY', '', allegro)).toBe(false)
  })
})

describe('paczkopunktZMetodyPaczkomatowej', () => {
  it('kod POP-… w metodzie paczkomatowej przy przewoźniku bez sieci', () => {
    expect(paczkopunktZMetodyPaczkomatowej({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro Paczkomaty InPost', punkt: 'POP-TST1' })).toBe(true)
    expect(paczkopunktZMetodyPaczkomatowej({ carrier: null, metodaDostawy: 'InPost Paczkomat 24/7', punkt: ' pop-tst1 ' })).toBe(true)
  })
  it('nie: paczkomat, inna sieć w metodzie, przewoźnik z siecią, brak punktu', () => {
    expect(paczkopunktZMetodyPaczkomatowej({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro Paczkomaty InPost', punkt: 'TST01M' })).toBe(false)
    expect(paczkopunktZMetodyPaczkomatowej({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro One Box', punkt: 'POP-TST1' })).toBe(false)
    expect(paczkopunktZMetodyPaczkomatowej({ carrier: 'PACZKOMATY', metodaDostawy: 'Allegro Paczkomaty InPost', punkt: 'POP-TST1' })).toBe(false)
    expect(paczkopunktZMetodyPaczkomatowej({ carrier: 'ALLEGRO', metodaDostawy: null, punkt: 'POP-TST1' })).toBe(false)
    expect(paczkopunktZMetodyPaczkomatowej({ carrier: 'ALLEGRO', metodaDostawy: 'Allegro Paczkomaty InPost', punkt: null })).toBe(false)
  })
})
