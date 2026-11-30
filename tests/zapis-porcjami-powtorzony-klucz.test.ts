// Dwa wiersze z tym samym kluczem w jednej porcji. Dawniej (upsert na wiersz)
// wygrywał ostatni; zapis porcjami ma dać ten sam wynik. Bez bazy: operacje porcji na mapie w pamięci.
import { describe, expect, it } from 'vitest'
import { zapiszPorcjami, type WierszPorcji } from '@/lib/import/zapis-porcjami'

type D = { wartosc: string; przebieg: string }
type E = { klucz: string; wartosc: string; przebieg: string }

function baza(start: E[]) {
  const m = new Map(start.map((e) => [e.klucz, { ...e }]))
  const op = {
    pomin: ['przebieg'] as const,
    wczytaj: async (klucze: string[]) => new Map(klucze.filter((k) => m.has(k)).map((k) => [k, { ...m.get(k)! }])),
    utworz: async (nowe: WierszPorcji<D>[]) => {
      for (const w of nowe) {
        if (m.has(w.klucz)) throw new Error('unikalność')
        m.set(w.klucz, { klucz: w.klucz, ...w.data })
      }
    },
    oznacz: async (bez: E[]) => bez.forEach((e) => (m.get(e.klucz)!.przebieg = 'r2')),
    zmien: async (byl: E, w: WierszPorcji<D>) => void m.set(byl.klucz, { klucz: byl.klucz, ...w.data }),
    pojedynczo: async (w: WierszPorcji<D>) => void m.set(w.klucz, { klucz: w.klucz, ...w.data }),
  }
  return { m, op }
}

describe('zapiszPorcjami: powtórzony klucz w jednej porcji', () => {
  it('istniejący wiersz: wygrywa ostatni, nawet gdy ostatni jest równy bazie', async () => {
    const { m, op } = baza([{ klucz: 'K', wartosc: 'A', przebieg: 'r1' }])
    const ok: string[] = []
    await zapiszPorcjami<D, E>(
      [
        { klucz: 'K', data: { wartosc: 'B', przebieg: 'r2' } },
        { klucz: 'K', data: { wartosc: 'A', przebieg: 'r2' } },
      ],
      op,
      (w) => void ok.push(w.data.wartosc),
      async () => {
        throw new Error('nie powinno być błędu')
      },
    )
    expect(m.get('K')).toEqual({ klucz: 'K', wartosc: 'A', przebieg: 'r2' })
    expect(ok.sort()).toEqual(['A', 'B'])
  })

  it('nowy wiersz: wygrywa ostatni, każdy wiersz raz w `ok`', async () => {
    const { m, op } = baza([])
    const ok: string[] = []
    await zapiszPorcjami<D, E>(
      [
        { klucz: 'N', data: { wartosc: 'B', przebieg: 'r2' } },
        { klucz: 'X', data: { wartosc: 'X', przebieg: 'r2' } },
        { klucz: 'N', data: { wartosc: 'C', przebieg: 'r2' } },
      ],
      op,
      (w) => void ok.push(w.klucz + w.data.wartosc),
      async () => {
        throw new Error('nie powinno być błędu')
      },
    )
    expect(m.get('N')?.wartosc).toBe('C')
    expect(m.get('X')?.wartosc).toBe('X')
    expect(ok.sort()).toEqual(['NB', 'NC', 'XX'])
  })
})
