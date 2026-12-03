// Wspólne dla adapterów: opcje pozycji zamówienia (wybory klienta przy produkcie, `ChannelOrderLine.options`).
// Limity i czyszczenie tekstu przeniesione z lib/adaptery/woo.ts bez zmiany zachowania; każdy adapter
// sam wie, skąd w swoim API wziąć parę nazwa–wartość, a tu tylko ją czyści, przycina i składa w listę.
// Nic tu nie rzuca: opcje są opisowe, rdzeń nic na nich nie liczy.
import type { ChannelLineOption } from './kontrakt'

/** limity opcji pozycji (nazwa, wartość, liczba); powyżej — przycięte / pominięte. */
export const OPCJE_MAX_NAZWA = 100
export const OPCJE_MAX_WARTOSC = 300
export const OPCJE_MAX_LICZBA = 20

const ENCJE_NAZWANE: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  laquo: '«', raquo: '»', bdquo: '„', rdquo: '”', ldquo: '“', rsquo: '’', lsquo: '‘', deg: '°', times: '×', euro: '€', copy: '©', reg: '®',
}

/** tekst z HTML sklepu: znaczniki usunięte, encje (nazwane i liczbowe) zdekodowane, twarda spacja → zwykła, białe znaki ściśnięte. */
export function tekstZHtml(s: string): string {
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,10});/gi, (cala, k: string) => {
      if (k[0] === '#') {
        const n = k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10)
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ''
      }
      return ENCJE_NAZWANE[k.toLowerCase()] ?? cala
    })
    .replace(/[   ]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** tekst albo skończona liczba jako napis; reszta (obiekt, tablica, NaN, bool, null) = null. */
export function tekstOpcji(v: unknown): string | null {
  if (typeof v === 'string') return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

/** jedna opcja: nazwa i wartość oczyszczone z HTML i przycięte; pusta nazwa albo wartość (albo nie-tekst) = null. */
export function opcjaPozycji(nazwa: unknown, wartosc: unknown): ChannelLineOption | null {
  const n = tekstOpcji(nazwa)
  const w = tekstOpcji(wartosc)
  if (n === null || w === null) return null
  const name = tekstZHtml(n).slice(0, OPCJE_MAX_NAZWA).trim()
  const value = tekstZHtml(w).slice(0, OPCJE_MAX_WARTOSC).trim()
  return name && value ? { name, value } : null
}

/** lista opcji w kolejności z kanału, bez pustych, najwyżej OPCJE_MAX_LICZBA; brak opcji = null. */
export function listaOpcji(kandydaci: Iterable<ChannelLineOption | null>): ChannelLineOption[] | null {
  const wynik: ChannelLineOption[] = []
  for (const o of kandydaci) {
    if (wynik.length >= OPCJE_MAX_LICZBA) break
    if (o) wynik.push(o)
  }
  return wynik.length ? wynik : null
}
