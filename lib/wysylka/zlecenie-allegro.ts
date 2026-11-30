// Treść `POST /shipment-management/shipments/create-commands` Wysyłam z Allegro. Używają jej tylko testy
// z danymi fikcyjnymi i przyszły tryb PRACA: nic tego wyniku nie zapisuje ani nie wysyła, a strażnik klienta
// (lib/zrodla/allegro-wysylam.ts) odmawia `create-commands`. Wartość robocza (wymiary, waga, pobranie) nie jest
// potwierdzona: każde ostrzeżenie musi być świadomie przyjęte w argumencie.
// `suggestedInput` z `delivery-proposals` przychodzi w argumencie i żyje tylko w pamięci (nadawca i odbiorca to dane
// osobowe; system nie przechowuje adresów klientów). Nadpisujemy w nim wyłącznie `packages` i `cashOnDelivery`.
// Bez `deliveryMethodId` i `credentialsId` (przestarzałe: Allegro bierze metodę z zamówienia). Błędy bez wartości pól.
import type { PreparedParcel } from '../adaptery/kontrakt'
import type { WymiaryPaczkiCm } from './allegro'
import { isObj } from '../pomocniki/json'

export interface OpcjeKomendyAllegro {
  /** UUID komendy (klucz idempotencji, np. deriveReference z lib/adaptery/rejestr.ts). */
  commandId: string
  referenceNumber?: string | null
  labelFormat: 'PDF' | 'ZPL'
  /** Wymiary po dopasowaniu do limitu metody dostawy (dopasujWymiaryDoLimitu); bez nich idą wymiary gabarytu. */
  wymiary?: WymiaryPaczkiCm
  /**
   * Waluta zamówienia (ISO 4217), w której jest kwota pobrania; brak = PLN. Allegro CZ pobiera w koronach, a kwota
   * w koronach opisana jako PLN to inna kwota (albo odmowa metody dostawy).
   */
  walutaPobrania?: string
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

// NIEPEWNE: czy `value` ma być liczbą czy tekstem (przykłady w specyfikacji są niespójne). Wysyłamy liczbę.
const cm = (value: number) => ({ value, unit: 'CENTIMETER' as const })

export function buildCreateCommandPayload(draft: PreparedParcel, suggestedInput: unknown, opcje: OpcjeKomendyAllegro, potwierdzoneOstrzezenia: readonly string[] = []): Record<string, unknown> {
  const bledy = draft.problems.filter((p) => p.poziom === 'BLAD' || !potwierdzoneOstrzezenia.includes(p.kod))
  if (bledy.length) throw new Error(`Przesyłka nie jest gotowa: ${bledy.map((p) => p.kod).join(', ')}`)
  if (!UUID_RE.test(opcje.commandId)) throw new Error('commandId musi być UUID')
  if (opcje.labelFormat !== 'PDF' && opcje.labelFormat !== 'ZPL') throw new Error('labelFormat: PDF albo ZPL')
  if (!isObj(suggestedInput) || !isObj(suggestedInput['sender']) || !isObj(suggestedInput['receiver'])) throw new Error('suggestedInput bez nadawcy albo odbiorcy (sender, receiver)')
  if (draft.sideXCm === null || draft.sideYCm === null || draft.sideZCm === null || draft.weightKg === null || !(draft.weightKg > 0)) throw new Error('Przesyłka bez wymiarów albo wagi')
  const { deliveryMethodId: _metoda, credentialsId: _konto, packages: _paczki, cashOnDelivery: staryCod, ...reszta } = suggestedInput
  // kolejność jak w gabarycie: wysokość (A/B/C), szerokość, długość
  const wym = opcje.wymiary ?? { length: draft.sideZCm, width: draft.sideYCm, height: draft.sideXCm }
  if (!(wym.length > 0 && wym.width > 0 && wym.height > 0)) throw new Error('Przesyłka z wymiarem zerowym albo nieczytelnym')
  const input: Record<string, unknown> = {
    ...reszta,
    packages: [
      {
        type: 'PACKAGE',
        length: cm(wym.length),
        width: cm(wym.width),
        height: cm(wym.height),
        weight: { value: draft.weightKg, unit: 'KILOGRAMS' },
      },
    ],
    labelFormat: opcje.labelFormat,
    ...(opcje.referenceNumber ? { referenceNumber: opcje.referenceNumber } : {}),
  }
  if (draft.codAmount !== null) {
    // właściciel i numer konta wypłaty pobrania (sprzedawca, nie kupujący) z propozycji Allegro, gdy je podała
    const cod = isObj(staryCod) ? staryCod : {}
    const waluta = opcje.walutaPobrania ?? 'PLN'
    if (!/^[A-Z]{3}$/.test(waluta)) throw new Error('Nieczytelna waluta zamówienia: pobranie wymaga kodu waluty (np. PLN, CZK)')
    // propozycja Allegro liczy pobranie z tego samego zamówienia: inna waluta = rozjazd danych, nie wysyłamy zgadując
    if (typeof cod['currency'] === 'string' && cod['currency'] !== waluta) throw new Error(`Waluta pobrania zamówienia (${waluta}) różni się od waluty pobrania w propozycji Allegro (${String(cod['currency']).slice(0, 3)}): sprawdź zamówienie w Allegro`)
    input['cashOnDelivery'] = {
      amount: draft.codAmount.toFixed(2),
      currency: waluta,
      ...(typeof cod['ownerName'] === 'string' ? { ownerName: cod['ownerName'] } : {}),
      ...(typeof cod['iban'] === 'string' ? { iban: cod['iban'] } : {}),
    }
  }
  return { commandId: opcje.commandId, input }
}
