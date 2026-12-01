// Sieć punktów odbioru (paczkomaty InPost, punkty Orlen Paczki, punkty DPD, GLS) przy zmianie sposobu wysyłki.
// Punkt odbioru przechodzi na nowego przewoźnika tylko w tej samej sieci: paczkomat wybrany przez kupującego
// w „Allegro Paczkomaty InPost” to ten sam paczkomat dla przewoźnika Paczkomaty (Base Courier albo InPost),
// a paczkomat jako punkt DPD Pickup poszedłby w złe miejsce. Bez importów serwerowych: używa go też formularz karty.
import type { Carrier } from '@prisma/client'

export type SiecPunktow = 'INPOST' | 'ORLEN' | 'DPD' | 'DPD_EMPIK' | 'GLS'

/** Kod paczkomatu InPost (np. POZ08M, WAW93A, WRTX01M: 3 albo 4 litery, cyfry, do 4 liter), ten sam wzorzec co wyszukiwarka punktów (punkt-inpost.ts). */
export const KOD_PACZKOMATU_RE = /^[A-Z]{3,4}\d{1,5}[A-Z]{0,4}$/i

/**
 * Kod punktu Orlen Paczki (`DestinationCode`): pełny z listy punktów, np. `WS-116263-C3-01`, albo uniwersalny
 * `XX-116263-00-00` (pkt 3.5.2). Litery i cyfry w członach, 6 cyfr numeru punktu.
 */
export const KOD_PUNKTU_ORLEN_RE = /^[A-Z0-9]{2}-\d{6}-[A-Z0-9]{2}-[A-Z0-9]{2}$/

/** Kod punktu obsługi InPost (PaczkoPunkt, np. POP-TST1): punkt w sklepie, nie paczkomat. */
export const KOD_PACZKOPUNKTU_RE = /^POP-[A-Z0-9]{2,}$/i

/**
 * Punkt przy Wysyłam z Allegro: moduł bierze go z propozycji dostawy Allegro, więc karta go nie zmienia (zdanie przy
 * polu punktu w poprawce adresu i odmowa serwera przy próbie zmiany).
 */
export const PUNKT_Z_ALLEGRO = 'Punkt wybrał kupujący w Allegro; zmienić go może tylko kupujący (napisz do niego przez Allegro) albo zmień sposób wysyłki na własnego przewoźnika.'

/** Nazwy innych sieci w metodzie dostawy: „Allegro Automat DHL BOX”, „Allegro One Box” nie są paczkomatem InPost. */
const INNE_SIECI_RE = /dhl|one\s*box|one\s*punkt|pocztex|poczta|ups|fedex|gls|dpd/

/** Sieć punktów przewoźnika z punktem; null = przewoźnik bez własnej sieci punktów (kurier pod adres, Allegro, odbiór). */
export function siecPrzewoznika(c: Carrier | null): SiecPunktow | null {
  switch (c) {
    case 'PACZKOMATY':
      return 'INPOST'
    case 'ORLEN_PACZKA':
      return 'ORLEN'
    case 'DPD':
      return 'DPD'
    // salony Empik nadawane osobnym kontem DPD: osobna sieć, punkt zwykłego DPD Pickup tu nie przechodzi
    case 'DPD_EMPIK':
      return 'DPD_EMPIK'
    case 'GLS':
      return 'GLS'
    default:
      return null
  }
}

/**
 * Sieć punktu zapisanego w zamówieniu. Przewoźnik z własną siecią (Paczkomaty, Orlen, DPD, GLS) rozstrzyga sam.
 * Przewoźnik bez sieci (Wysyłam z Allegro, brak przewoźnika): sieć z metody dostawy kanału (np. „Allegro Paczkomaty
 * InPost”), potwierdzona formatem kodu punktu tam, gdzie go znamy (paczkomat, Orlen). Inna sieć w metodzie (One Box,
 * DHL, Pocztex) albo kod w złym formacie = null, czyli punkt nie przechodzi na nikogo.
 */
export function siecStaregoPunktu(stary: { carrier: Carrier | null; metodaDostawy?: string | null; punkt: string | null }): SiecPunktow | null {
  const punkt = stary.punkt?.trim().toUpperCase()
  if (!punkt) return null
  const zPrzewoznika = siecPrzewoznika(stary.carrier)
  if (zPrzewoznika) return zPrzewoznika
  const m = (stary.metodaDostawy ?? '').toLowerCase()
  if (!m) return null
  // nazwy innych sieci najpierw: „Allegro Automat DHL BOX”, „Allegro One Box”, „Orlen Paczka” nie są paczkomatem InPost
  if (/orlen/.test(m)) return KOD_PUNKTU_ORLEN_RE.test(punkt) ? 'ORLEN' : null
  if (INNE_SIECI_RE.test(m)) return null
  if (/paczkomat|inpost/.test(m)) return KOD_PACZKOMATU_RE.test(punkt) ? 'INPOST' : null
  return null
}

/** Czy punkt `punkt` jest tym samym punktem co zapisany i należy do sieci nowego przewoźnika `na`. */
export function punktTejSamejSieci(na: Carrier, punkt: string | null | undefined, stary: { carrier: Carrier | null; metodaDostawy?: string | null; punkt: string | null }): boolean {
  const p = punkt?.trim().toUpperCase()
  if (!p || p !== stary.punkt?.trim().toUpperCase()) return false
  const siec = siecPrzewoznika(na)
  return !!siec && siec === siecStaregoPunktu(stary)
}

/**
 * Punkt obsługi InPost (PaczkoPunkt) wybrany w metodzie paczkomatowej kanału przy przewoźniku bez własnej sieci
 * (Wysyłam z Allegro): nie przechodzi na Paczkomaty, bo nadania do niego nie mamy potwierdzonego u przewoźnika.
 */
export function paczkopunktZMetodyPaczkomatowej(stary: { carrier: Carrier | null; metodaDostawy?: string | null; punkt: string | null }): boolean {
  const punkt = stary.punkt?.trim()
  if (!punkt || !KOD_PACZKOPUNKTU_RE.test(punkt) || siecPrzewoznika(stary.carrier)) return false
  const m = (stary.metodaDostawy ?? '').toLowerCase()
  return /paczkomat|inpost/.test(m) && !/orlen/.test(m) && !INNE_SIECI_RE.test(m)
}
