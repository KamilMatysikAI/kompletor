// „Ponowna wysyłka” (A-572 cz. 2c): część bez bazy i bez importów serwerowych (rdzeń, faktury, karta, stanowisko w
// przeglądarce). Zakładanie zamówienia jest w lib/zamowienia/ponowna-wysylka.ts.

/** Powiązanie zamówienia z ponowną wysyłką (karta obu zamówień). */
export interface PowiazanieWysylki {
  orderId: string
  numer: string
}

/** Zamówienie jest ponowną wysyłką innego: id i numer źródła z flag (`ponownaWysylkaZ`, `ponownaWysylkaNumer`). */
export function zrodloPonownejWysylki(o: { flags: unknown }): PowiazanieWysylki | null {
  const f = o.flags && typeof o.flags === 'object' && !Array.isArray(o.flags) ? (o.flags as Record<string, unknown>) : {}
  const id = f.ponownaWysylkaZ
  if (typeof id !== 'string' || !id) return null
  return { orderId: id, numer: typeof f.ponownaWysylkaNumer === 'string' ? f.ponownaWysylkaNumer : '' }
}

/** Tekst dla pakującego (stanowisko, karta nowego zamówienia). */
export function tekstDlaPakujacego(numerZrodla: string): string {
  return `Ponowna wysyłka zamówienia ${numerZrodla || 'źródłowego'}: nadaj ponownie zwróconą paczkę, bez zbierania towaru.`
}

/** Początek ostrzeżenia o wadze przesyłki ponownej wysyłki (bez towaru waga nie wynika z produktów). */
export const TEKST_WAGI_PONOWNEJ = 'Paczka ponownej wysyłki: sprawdź wagę i wymiary zwróconej paczki'

/**
 * Tekst problemu `waga_domyslna` dla ponownej wysyłki: zamiast „produkty nie mają wpisanej wagi” (zamówienie nie ma
 * produktów) wprost prośba o sprawdzenie zwróconej paczki; waga, z którą paczka pójdzie, zostaje w nawiasie.
 */
export function tekstWagiPonownej(tekst: string): string {
  const waga = /z wagą ([0-9][0-9\s.,\u00a0]*kg)/.exec(tekst)?.[1]
  return waga ? `${TEKST_WAGI_PONOWNEJ} (pójdzie z wagą ${waga}).` : `${TEKST_WAGI_PONOWNEJ}.`
}
