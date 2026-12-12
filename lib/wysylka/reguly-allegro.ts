export type RegulaAllegro = {
  metoda: string
  waluta: string
  limit: number
  przedplata: boolean
  pobranie: boolean
  waga: 'profil' | 'rzeczywista'
}

export const WALUTY_REGUL_ALLEGRO = ['PLN', 'EUR', 'CZK', 'HUF'] as const
export const MAX_DLUGOSC_REGUL_ALLEGRO = 20_000

export function walidujRegulyAllegro(raw: string): RegulaAllegro[] {
  if (raw.length > MAX_DLUGOSC_REGUL_ALLEGRO) throw new Error('Tabela reguł usług jest za długa.')
  let dane: unknown
  try {
    dane = JSON.parse(raw)
  } catch {
    throw new Error('Nieprawidłowy zapis tabeli reguł usług.')
  }
  if (!Array.isArray(dane)) throw new Error('Nieprawidłowy zapis tabeli reguł usług.')

  const klucze = new Set<string>()
  return dane.map((wpis: unknown, i) => {
    const wiersz = `Reguła usługi ${i + 1}`
    if (!wpis || typeof wpis !== 'object' || Array.isArray(wpis)) throw new Error(`${wiersz}: nieprawidłowe dane.`)
    const { metoda, waluta, limit, przedplata, pobranie, waga } = wpis as Record<string, unknown>
    if (typeof metoda !== 'string' || !metoda.trim()) throw new Error(`${wiersz}: wpisz ID lub pełną nazwę metody Allegro.`)
    if (typeof waluta !== 'string' || !WALUTY_REGUL_ALLEGRO.some((w) => w === waluta)) throw new Error(`${wiersz}: wybierz walutę.`)
    if (typeof limit !== 'number' || !Number.isFinite(limit) || !/^\d+(\.\d{1,2})?$/.test(String(limit))) {
      throw new Error(`${wiersz}: podaj limit z dokładnością do dwóch miejsc po przecinku.`)
    }
    if (typeof przedplata !== 'boolean' || typeof pobranie !== 'boolean' || (waga !== 'profil' && waga !== 'rzeczywista')) {
      throw new Error(`${wiersz}: nieprawidłowe ustawienia płatności lub wagi.`)
    }
    if (limit === 0 && (przedplata || pobranie)) throw new Error(`${wiersz}: włączenie ochrony wymaga dodatniego limitu.`)
    const metodaDokladna = metoda.trim()
    const klucz = JSON.stringify([metodaDokladna, waluta])
    if (klucze.has(klucz)) throw new Error(`${wiersz}: metoda w tej walucie już występuje w tabeli.`)
    klucze.add(klucz)
    return { metoda: metodaDokladna, waluta, limit, przedplata, pobranie, waga }
  })
}

export function odczytajRegulyAllegro(raw: unknown): RegulaAllegro[] {
  if (typeof raw !== 'string') return []
  try {
    return walidujRegulyAllegro(raw)
  } catch {
    return []
  }
}
