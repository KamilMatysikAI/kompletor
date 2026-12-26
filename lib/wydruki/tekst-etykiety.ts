// Normalizacja tekstów etykiety z szablonu (bez zależności: używają jej karta produktu, CSV, ustawienia rodzaju
// i rysowanie w etykieta-szablon.ts). NFC skleja tekst rozłożony (NFD z macOS albo z PDF: „z” + kreska → „ż”),
// a znaki zerowej szerokości i miękki łącznik znikają: są niewidoczne, a pdfkit rysuje je jako „?”.
const ZEROWA_SZEROKOSC = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g

/** Tekst etykiety po normalizacji: NFC i bez znaków zerowej szerokości (U+200B–U+200D, U+2060, U+FEFF, U+00AD). */
export function normalizujTekstEtykiety(tekst: string): string
export function normalizujTekstEtykiety(tekst: string | null | undefined): string | null | undefined
export function normalizujTekstEtykiety(tekst: string | null | undefined): string | null | undefined {
  if (typeof tekst !== 'string') return tekst
  return tekst.normalize('NFC').replace(ZEROWA_SZEROKOSC, '')
}

/** Podpis daty bez końcowego dwukropka i zbędnych spacji (dwukropek dokłada układ etykiety). */
export const podpisBezDwukropka = (podpis: string) => podpis.replace(/\s+/g, ' ').trim().replace(/\s*:+$/, '').trim()

/** Kolor na etykiecie po normalizacji: `#RRGGBB` wielkimi literami (ten sam wzór stoi w CHECK-ach migracji). */
export const WZOR_KOLORU_ETYKIETY = /^#[0-9A-F]{6}$/

/**
 * Kolor z formularza albo CSV: spacje na brzegach usunięte, „#” na początku opcjonalny, sześć cyfr szesnastkowych,
 * wynik wielkimi literami. Pusty tekst = null (brak koloru); zły zapis = `false` (odmowę z nazwą pola daje wołający).
 */
export function normalizujKolorEtykiety(v: string | null | undefined): string | null | false {
  const t = (v ?? '').trim()
  if (!t) return null
  const m = /^#?([0-9a-fA-F]{6})$/.exec(t)
  return m ? `#${m[1]!.toUpperCase()}` : false
}
