// Tabela „Stan integracji” w README jest mapą dojrzałości dla osób, które biorą repo: każdy adapter z rejestru ma
// w niej wiersz, a tabela nie wymienia adapterów, których rejestr nie zna. Nowy adapter bez wpisu w tabeli
// (albo usunięty adapter, który w niej został) zatrzymuje test.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultRegistry } from '@/lib/adaptery/domyslne'

const README = readFileSync(path.resolve(__dirname, '..', 'README.md'), 'utf8')

type Wiersz = { integracja: string; klucze: string[]; produkcja: string; atrapa: string }

function wierszeTabeli(tekst: string): Wiersz[] {
  const start = tekst.indexOf('<!-- stan-integracji:start -->')
  const koniec = tekst.indexOf('<!-- stan-integracji:end -->')
  if (start < 0 || koniec < start) throw new Error('README: brak znaczników tabeli stanu integracji')
  return tekst
    .slice(start, koniec)
    .split('\n')
    .filter((l) => l.startsWith('|') && !l.startsWith('|---') && !l.startsWith('| Integracja |'))
    .map((l) => {
      const k = l.split('|').slice(1, -1).map((s) => s.trim())
      return { integracja: k[0] ?? '', klucze: [...(k[1] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]!), produkcja: k[2] ?? '', atrapa: k[3] ?? '' }
    })
}

describe('README: stan integracji', () => {
  const wiersze = wierszeTabeli(README)
  const wTabeli = wiersze.flatMap((w) => w.klucze)

  it('wymienia każdy adapter z rejestru dokładnie raz i nic poza nim', () => {
    const wRejestrze = defaultRegistry().list().map((m) => m.adapterKey)
    expect(wTabeli.filter((k, i) => wTabeli.indexOf(k) !== i), 'klucz w kilku wierszach').toEqual([])
    expect([...wTabeli].sort()).toEqual([...wRejestrze].sort())
  })

  it('każdy wiersz mówi, co działa na produkcji, a co tylko na atrapie', () => {
    for (const w of wiersze) {
      expect(w.klucze.length, w.integracja).toBeGreaterThan(0)
      expect(w.produkcja, w.integracja).not.toBe('')
      expect(w.atrapa, w.integracja).not.toBe('')
      expect(w.produkcja === '–' && w.atrapa === '–', `${w.integracja}: oba pola puste`).toBe(false)
    }
  })
})
