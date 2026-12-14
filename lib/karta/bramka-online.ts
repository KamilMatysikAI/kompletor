// Bramka płatności online przy ręcznym „Oznacz jako opłacone”. Zamówienie, przy którym kanał zgłosił
// nieudaną albo nieukończoną płatność online (`nieudanaPlatnoscOnline`) albo bramka wciąż ją potwierdza
// (`potwierdzanieOnlineOd`), nie przechodzi do pakowania jednym kliknięciem: osoba podaje kwotę, datę i metodę wpłaty
// i zaznacza, że sprawdziła ją na wyciągu albo w panelu bramki. Zapis tworzy wiersz `OrderPayment` (lib/karta/platnosci.ts).
// Przelew tradycyjny, pobranie i zamówienie bez metody (ręczne) nie mają tych znaczników, więc idą jak dotąd jednym
// kliknięciem. Czyste funkcje bez bazy: karta, „Co dalej” i pulpit liczą to samo.
import type { PaymentState } from '@prisma/client'

/** `NIEUDANA`: bramka odrzuciła płatność albo klient jej nie dokończył; `POTWIERDZA`: bramka jeszcze potwierdza wpłatę. */
export type StanBramkiOnline = 'NIEUDANA' | 'POTWIERDZA'

function flagi(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/**
 * Stan bramki online nieopłaconego zamówienia albo null (nie dotyczy: opłacone, pobranie, przelew tradycyjny, bez metody).
 * Znaczniki ustawia rdzeń z danych kanału (Woo `failed`/`pending`/`on-hold` z metodą spoza `WOO_OFFLINE_PAYMENT_METHODS`)
 * i zdejmuje przy metodzie offline i przy wpłacie, więc nie zależą od nazwy metody widocznej w sklepie.
 */
export function bramkaOnline(o: { paymentState: PaymentState; flags: unknown }): StanBramkiOnline | null {
  if (o.paymentState !== 'UNPAID' && o.paymentState !== 'PARTIAL') return null
  const f = flagi(o.flags)
  if (f['nieudanaPlatnoscOnline'] === true) return 'NIEUDANA'
  if (typeof f['potwierdzanieOnlineOd'] === 'string') return 'POTWIERDZA'
  // powrót z pobrania: znaczniki zeszły przy pobraniu, stan bramki sprzed zmiany zostaje w osobnym znaczniku
  const przed = f['bramkaPrzedPobraniem']
  if (przed === 'NIEUDANA' || przed === 'POTWIERDZA') return przed
  return null
}

/** Ostrzeżenie nad formularzem: co pokazuje sklep i kiedy wolno oznaczyć. `metoda` = nazwa metody z kanału. */
export function ostrzezenieBramki(stan: StanBramkiOnline, metoda: string | null | undefined): string {
  const m = metoda && metoda.trim() && metoda !== '(brak)' ? ` „${metoda.trim()}”` : ' online'
  const co = stan === 'NIEUDANA' ? 'nieudana albo nieukończona' : 'czeka na potwierdzenie bramki'
  return `Sklep: płatność${m} ${co}. Oznacz tylko, jeśli klient zapłacił inną drogą i wpłata jest na wyciągu albo w panelu płatności.`
}

/** Etykieta pola potwierdzenia w formularzu karty (wartość `tak`). */
export const POLE_POTWIERDZENIA_BRAMKI = 'Sprawdziłem wpłatę na wyciągu albo w panelu płatności'

/** Odmowa serwera bez potwierdzenia (wołanie bez formularza: stary formularz, „Co dalej”, pulpit, ręczne żądanie). */
export const BRAMKA_BEZ_POTWIERDZENIA =
  'Płatność online w sklepie nieudana albo niepotwierdzona: oznacz zamówienie w sekcji „Płatność” na karcie, podając kwotę, datę i metodę wpłaty oraz zaznaczając, że wpłata jest na wyciągu albo w panelu płatności.'

/** Powód nieaktywnego „Oznacz jako opłacone” w „Co dalej” i na pulpicie: droga do formularza na karcie. */
export const POWOD_BRAMKI_CO_DALEJ = 'Płatność online w sklepie nieudana albo niepotwierdzona: oznacz w sekcji „Płatność” poniżej, z kwotą i datą wpłaty.'
