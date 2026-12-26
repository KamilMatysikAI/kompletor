// Masowe wgrywanie plików do druku („nazwa pliku = SKU”): dopasowanie nazw plików do produktów firmy. Czysta funkcja
// bez bazy i bez serwera (używa jej też formularz w przeglądarce, żeby od razu oznaczyć powtórzone nazwy).
//
// Reguła: nazwa bez rozszerzenia `.pdf`, przycięta. Najpierw dokładnie SKU bez rozróżniania wielkości liter, gdy brak,
// dokładnie EAN. Gdy do nazwy pasuje więcej niż jeden produkt albo dwa pliki w paczce wskazują ten sam produkt, pozycja
// jest „niejednoznaczna”: nic nie zgadujemy i nic nie przypinamy.

export interface ProduktDoDopasowania {
  id: string
  sku: string
  ean: string | null
}

export type Dopasowanie =
  | { nazwa: string; stan: 'dopasowany'; productId: string; sku: string; po: 'sku' | 'ean' }
  | { nazwa: string; stan: 'nie-znaleziono' }
  | { nazwa: string; stan: 'niejednoznaczne'; powod: string }

/** Wynik pliku po imporcie paczki (raport ekranu masowego wgrywania). */
export type WynikPlikuImportu =
  | { nazwa: string; stan: 'przypiety'; productId: string; sku: string; po: 'sku' | 'ean'; zastapiono: boolean }
  | { nazwa: string; stan: 'nie-znaleziono' }
  | { nazwa: string; stan: 'niejednoznaczne'; powod: string }
  | { nazwa: string; stan: 'blad'; powod: string }

/** Paczka wysyłana jednym żądaniem: najwięcej plików i bajtów (trasa wgrywania przyjmuje do 64 MiB treści). */
export const MAX_PLIKOW_PACZKI = 20
export const MAX_BAJTOW_PACZKI = 40 * 1024 * 1024

/**
 * Nazwa pliku jako klucz dopasowania: bez katalogu, bez końcówki `.pdf` (dowolna wielkość liter), przycięta, w NFC
 * (macOS podaje nazwy w NFD: „ż” jako dwa znaki, a SKU w bazie są w NFC).
 */
export function kluczNazwy(nazwaPliku: string): string {
  const ostatnia = nazwaPliku.normalize('NFC').split(/[\\/]/).pop() ?? ''
  return ostatnia.trim().replace(/\.pdf$/i, '').trim()
}

const male = (s: string) => s.normalize('NFC').toLocaleLowerCase('pl')

/**
 * Dopasowanie nazw plików do produktów. `produkty` = produkty firmy, które mogą pasować (wystarczą te o SKU albo EAN
 * równym którejś nazwie). Wynik w kolejności nazw.
 */
export function dopasujPliki(nazwyPlikow: readonly string[], produkty: readonly ProduktDoDopasowania[]): Dopasowanie[] {
  const poSku = new Map<string, ProduktDoDopasowania[]>()
  const poEan = new Map<string, ProduktDoDopasowania[]>()
  for (const p of produkty) {
    const k = male(p.sku.trim())
    if (k) poSku.set(k, [...(poSku.get(k) ?? []), p])
    const e = p.ean?.trim()
    if (e) poEan.set(e, [...(poEan.get(e) ?? []), p])
  }
  const wstepne: Dopasowanie[] = nazwyPlikow.map((nazwa) => {
    const klucz = kluczNazwy(nazwa)
    if (!klucz) return { nazwa, stan: 'nie-znaleziono' }
    const sku = poSku.get(male(klucz)) ?? []
    if (sku.length > 1) return { nazwa, stan: 'niejednoznaczne', powod: `Nazwa pasuje do kilku produktów (SKU: ${sku.map((p) => p.sku).join(', ')}).` }
    if (sku.length === 1) return { nazwa, stan: 'dopasowany', productId: sku[0]!.id, sku: sku[0]!.sku, po: 'sku' }
    const ean = poEan.get(klucz) ?? []
    if (ean.length > 1) return { nazwa, stan: 'niejednoznaczne', powod: `Kod EAN ma kilka produktów (SKU: ${ean.map((p) => p.sku).join(', ')}).` }
    if (ean.length === 1) return { nazwa, stan: 'dopasowany', productId: ean[0]!.id, sku: ean[0]!.sku, po: 'ean' }
    return { nazwa, stan: 'nie-znaleziono' }
  })
  // dwa pliki na ten sam produkt: żaden nie wygrywa
  const ile = new Map<string, number>()
  for (const d of wstepne) if (d.stan === 'dopasowany') ile.set(d.productId, (ile.get(d.productId) ?? 0) + 1)
  return wstepne.map((d) =>
    d.stan === 'dopasowany' && (ile.get(d.productId) ?? 0) > 1
      ? { nazwa: d.nazwa, stan: 'niejednoznaczne', powod: `Kilka plików wskazuje ten sam produkt (SKU: ${d.sku}). Zostaw jeden.` }
      : d,
  )
}

/** Raport do skopiowania (zwykły tekst), z tych samych wyników co tabela na ekranie. */
export function raportTekstowy(wyniki: readonly WynikPlikuImportu[]): string {
  const przypiete = wyniki.filter((w) => w.stan === 'przypiety')
  const zastapione = przypiete.filter((w) => w.stan === 'przypiety' && w.zastapiono).length
  const linie = [`Przypięte: ${przypiete.length} (w tym zastąpione: ${zastapione})`]
  const grupa = (tytul: string, stan: WynikPlikuImportu['stan']) => {
    const g = wyniki.filter((w) => w.stan === stan)
    if (!g.length) return
    linie.push('', `${tytul}: ${g.length}`)
    for (const w of g) linie.push(`- ${w.nazwa}${'powod' in w ? `: ${w.powod}` : ''}`)
  }
  grupa('Nie znaleziono produktu', 'nie-znaleziono')
  grupa('Niejednoznaczne', 'niejednoznaczne')
  grupa('Błędy', 'blad')
  return linie.join('\n')
}
