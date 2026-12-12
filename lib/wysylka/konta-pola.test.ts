// walidacja pola karty konta przewoźnika: długość przed wzorcem, krótki komunikat.
import { describe, expect, it } from 'vitest'
import { ALLEGRO_WYSYLAM_ZAPIS_MANIFEST } from '../adaptery/allegro-wysylam-zapis'
import { validateAccountConfig } from '../adaptery/rejestr'
import { krotkaNazwaPola, MAX_DLUGOSC_POLA_KARTY, wartoscPola } from './konta'

const pole = ALLEGRO_WYSYLAM_ZAPIS_MANIFEST.config.find((f) => f.key === 'limityPolOdbiorcy')!

describe('pole karty konta przewoźnika', () => {
  it('wartość dłuższa niż limit odrzucona przed wzorcem, szybko, także dla megabajtów spacji', () => {
    const t0 = performance.now()
    expect(() => wartoscPola('Wysyłam z Allegro', pole, `firma=30${' '.repeat(2_000_000)}x`)).toThrow('jest za długie (najwyżej 500 znaków)')
    expect(performance.now() - t0).toBeLessThan(200)
    expect(wartoscPola('Wysyłam z Allegro', pole, 'Allegro One: firma=30')).toBe('Allegro One: firma=30')
  })
  it('pole bez własnego limitu dostaje ogólny limit karty', () => {
    const f = { key: 'x', type: 'string' as const, required: false, description: 'Opis' }
    expect(() => wartoscPola('Konto', f, 'a'.repeat(MAX_DLUGOSC_POLA_KARTY + 1))).toThrow('za długie')
    expect(wartoscPola('Konto', f, 'a'.repeat(MAX_DLUGOSC_POLA_KARTY))).toHaveLength(MAX_DLUGOSC_POLA_KARTY)
  })
  it('rejestr reguł też sprawdza długość przed wzorcem', () => {
    expect(validateAccountConfig(ALLEGRO_WYSYLAM_ZAPIS_MANIFEST, { limityPolOdbiorcy: `firma=30${' '.repeat(600)}` }).problems).toContain('ustawienie limityPolOdbiorcy jest dłuższe niż 500 znaków')
  })
  it('zapis konta odrzuca zduplikowane reguły usługi dla jednej waluty', () => {
    const f = ALLEGRO_WYSYLAM_ZAPIS_MANIFEST.config.find((p) => p.key === 'regulyAllegro')!
    const regula = { metoda: 'Dostawa, kurier', waluta: 'CZK', limit: 500, przedplata: false, pobranie: true, waga: 'rzeczywista' }
    const raw = JSON.stringify([regula])
    expect(wartoscPola('Wysyłam z Allegro', f, raw)).toBe(raw)
    expect(() => wartoscPola('Wysyłam z Allegro', f, JSON.stringify([regula, { ...regula, limit: 600 }]))).toThrow('metoda w tej walucie już występuje')
  })
  it('zły format (np. firma=0) z krótką nazwą pola i przykładem, nie z całym opisem', () => {
    let tekst = ''
    try {
      wartoscPola('Wysyłam z Allegro', pole, 'firma=0')
    } catch (e) {
      tekst = (e as Error).message
    }
    expect(tekst).toBe('Wysyłam z Allegro: „Limity długości pól odbiorcy” ma zły format, przykład: „Allegro One: firma=30; InPost: firma=40”')
    expect(krotkaNazwaPola({ key: 'k', description: 'a'.repeat(100) })).toHaveLength(60)
    expect(krotkaNazwaPola({ key: 'k', description: '(tylko nawias)' })).toBe('k')
  })
})
