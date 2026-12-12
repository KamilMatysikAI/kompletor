import { describe, expect, it } from 'vitest'
import { odczytajRegulyAllegro, walidujRegulyAllegro, type RegulaAllegro } from './reguly-allegro'

const regula: RegulaAllegro = { metoda: 'Allegro kurier, Czechy', waluta: 'CZK', limit: 345.67, przedplata: false, pobranie: true, waga: 'rzeczywista' }

describe('reguły usług Wysyłam z Allegro', () => {
  it('zachowuje metodę z przecinkiem, dokładny identyfikator i reguły różnych walut', () => {
    const reguly = [regula, { ...regula, waluta: 'PLN' }, { ...regula, metoda: 'e004b1b8-b35d-424a-a374-10f27caee785' }]
    expect(odczytajRegulyAllegro(JSON.stringify(reguly))).toEqual(reguly)
  })

  it('odrzuca zduplikowaną parę metody i waluty', () => {
    const json = JSON.stringify([regula, { ...regula, metoda: ` ${regula.metoda} ` }])
    expect(() => walidujRegulyAllegro(json)).toThrow('metoda w tej walucie już występuje')
    expect(odczytajRegulyAllegro(json)).toEqual([])
  })

  it('dopuszcza limit 0 w regule samej wagi', () => {
    const tylkoWaga = { ...regula, limit: 0, przedplata: false, pobranie: false }
    expect(odczytajRegulyAllegro(JSON.stringify([tylkoWaga]))).toEqual([tylkoWaga])
  })

  it.each([null, 'błędny JSON', {}, [regula], JSON.stringify({ ...regula }), JSON.stringify([{ ...regula, limit: 0 }]), JSON.stringify([{ ...regula, limit: 1.999 }]), JSON.stringify([{ ...regula, pobranie: 'tak' }]), JSON.stringify([{ ...regula, waga: 'paczka' }]), JSON.stringify([{ ...regula, waluta: 'USD' }])].map((raw) => ({ raw })))('odrzuca niepoprawne dane: $raw', ({ raw }) => {
    expect(odczytajRegulyAllegro(raw)).toEqual([])
  })
})
