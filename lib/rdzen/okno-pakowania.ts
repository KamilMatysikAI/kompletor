// jedno miejsce dla blokady i okna pakowania. Stanowisko (lib/stanowisko/cwiczenie.ts,
// decyzje.ts) i ścieżka zamówienia (lib/rdzen/sciezka.ts) biorą tę samą blokadę w tej samej kolejności:
// najpierw `pakowanie:<firma>:<zamówienie>`, potem blokada zamówienia (`lockOrder`). Dzięki temu spakowanie przez
// ścieżkę nie wyprzedzi otwarcia okna ani zgłoszenia braku na stanowisku, a kolejność wyklucza zakleszczenie.

/** Okno stanowiska pakowania uznane za żywe; starsze przejmuje się bez pytania (porzucone). */
export const OKNO_PAKOWANIA_MS = 30 * 60_000

/** Klucz blokady transakcyjnej pakowania jednego zamówienia (`advisoryLock`). */
export const kluczBlokadyPakowania = (organizationId: string, orderId: string): string => `pakowanie:${organizationId}:${orderId}`
