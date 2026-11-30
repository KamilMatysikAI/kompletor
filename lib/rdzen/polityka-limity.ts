// Granice ustawień zasad rezerwacji bez zależności serwerowych: czyta je i rdzeń (walidacja zapisu), i formularz
// w przeglądarce (pola, przykłady).

/** Najdłużej trzymany towar zamówienia z nieudaną płatnością online (godziny zegarowe). */
export const MAX_FAILED_ONLINE_HOLD_HOURS = 72

/**
 * Nieukończona płatność online (klient wciąż płaci w bramce, np. Woo `pending` z metodą online): towar czeka co
 * najmniej tyle godzin od złożenia, także gdy firma ustawiła krótszy termin (również 0). Płatność odrzuconą przez
 * bramkę ta granica nie obejmuje.
 */
export const MIN_ONLINE_PAYMENT_IN_PROGRESS_HOLD_HOURS = 1

/**
 * Bramka online „potwierdza płatność” (np. Woo `on-hold` z metodą online), a wpłaty dalej nie ma: po tylu godzinach
 * (co najmniej; dłużej, gdy firma trzyma towar po nieudanej płatności dłużej) od chwili, od której zamówienie czeka na
 * potwierdzenie, rdzeń traktuje je jak nieudaną płatność online. Bramka, która przyjęła wpłatę, potwierdza ją zwykle
 * w kilka minut, a wtyczki bramek ustawiają ten status także przy płatności rozpoczętej i porzuconej.
 */
export const MIN_ONLINE_PAYMENT_CONFIRMING_HOURS = 2

/** Pytanie o płatność z danymi do przelewu po nieudanej płatności online: od 1 (następny dzień) do 7 dni kalendarzowych. */
export const MIN_FAILED_ONLINE_REMINDER_DAYS = 1
export const MAX_FAILED_ONLINE_REMINDER_DAYS = 7

/** Godzina (czas polski), o której idzie pytanie o płatność po nieudanej płatności online. */
export const FAILED_ONLINE_REMINDER_HOUR = 9
