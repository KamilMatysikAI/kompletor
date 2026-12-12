// Treść `POST /shipment-management/shipments/create-commands` Wysyłam z Allegro. Używają jej tylko testy
// z danymi fikcyjnymi i przyszły tryb PRACA: nic tego wyniku nie zapisuje ani nie wysyła, a strażnik klienta
// (lib/zrodla/allegro-wysylam.ts) odmawia `create-commands`. Wartość robocza (wymiary, waga, pobranie) nie jest
// potwierdzona: każde ostrzeżenie musi być świadomie przyjęte w argumencie.
// `suggestedInput` z `delivery-proposals` przychodzi w argumencie i żyje tylko w pamięci (nadawca i odbiorca to dane
// osobowe; system nie przechowuje adresów klientów). Nadpisujemy `packages` i `cashOnDelivery`, a profil kartonu wybiera wyłącznie potwierdzone darmowe `insurance`.
// Bez `deliveryMethodId` i `credentialsId` (przestarzałe: Allegro bierze metodę z zamówienia). Błędy bez wartości pól.
import type { PreparedParcel } from '../adaptery/kontrakt'
import type { AllegroKwota, WymiaryPaczkiCm } from './allegro'
import { isObj } from '../pomocniki/json'
import { kontoPobranPoprawne } from './zlecenie'

export interface OpcjeKomendyAllegro {
  /** UUID komendy (klucz idempotencji, np. deriveReference z lib/adaptery/rejestr.ts). */
  commandId: string
  referenceNumber?: string | null
  kompletorNo?: number
  orderNumber?: string
  kontoPobran?: string | null
  additionalParcels?: readonly PreparedParcel[]
  dodatkoweWymiary?: readonly WymiaryPaczkiCm[]
  labelFormat: 'PDF' | 'ZPL'
  /** Wymiary po dopasowaniu do limitu metody dostawy (dopasujWymiaryDoLimitu); bez nich idą wymiary gabarytu. */
  wymiary?: WymiaryPaczkiCm
  /**
   * Waluta zamówienia (ISO 4217), w której jest kwota pobrania; brak = PLN. Allegro CZ pobiera w koronach, a kwota
   * w koronach opisana jako PLN to inna kwota (albo odmowa metody dostawy).
   */
  walutaPobrania?: string
  /** Profil kartonu: wyłącznie potwierdzone darmowe ubezpieczenie; null usuwa propozycję Allegro. */
  ubezpieczenieProfilu?: AllegroKwota | null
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
  const { deliveryMethodId: _metoda, credentialsId: _konto, packages: _paczki, cashOnDelivery: staryCod, insurance: stareUbezpieczenie, referenceNumber: _staraReferencja, ...reszta } = suggestedInput
  const paczki = [draft, ...(opcje.additionalParcels ?? [])]
  if (paczki.length > 10) throw new Error('Przesyłka może mieć najwyżej 10 paczek')
  // Wspólny limit GUI z tabeli Allegro: textOnLabel 20, referenceNumber 25 (20 dla DPD_CZ).
  const opis = [opcje.kompletorNo === undefined ? null : `K${opcje.kompletorNo}`, opcje.orderNumber].filter(Boolean).join(' / ') || opcje.referenceNumber
  const tekst = opis ? Array.from(opis).slice(0, 20).join('') : null
  const packages = paczki.map((paczka, i) => {
    const problemy = paczka.problems.filter((p) => p.poziom === 'BLAD' || !potwierdzoneOstrzezenia.includes(p.kod))
    if (problemy.length) throw new Error(`Paczka ${i + 1} nie jest gotowa: ${problemy.map((p) => p.kod).join(', ')}`)
    if (paczka.sideXCm === null || paczka.sideYCm === null || paczka.sideZCm === null || paczka.weightKg === null || !Number.isFinite(paczka.weightKg) || !(paczka.weightKg > 0)) throw new Error(`Paczka ${i + 1} bez wymiarów albo wagi`)
    if (paczka.weightKg > 30) throw new Error(`Paczka ${i + 1} przekracza limit 30 kg`)
    const wym = (i === 0 ? opcje.wymiary : opcje.dodatkoweWymiary?.[i - 1]) ?? { length: paczka.sideZCm, width: paczka.sideYCm, height: paczka.sideXCm }
    if (![wym.length, wym.width, wym.height].every((v) => Number.isFinite(v) && v > 0)) throw new Error(`Paczka ${i + 1} z wymiarem zerowym albo nieczytelnym`)
    return {
      type: 'PACKAGE', length: cm(wym.length), width: cm(wym.width), height: cm(wym.height),
      weight: { value: paczka.weightKg, unit: 'KILOGRAMS' },
      ...(tekst ? { textOnLabel: tekst } : {}),
    }
  })
  const input: Record<string, unknown> = {
    ...reszta,
    ...(opcje.ubezpieczenieProfilu === undefined && 'insurance' in suggestedInput ? { insurance: stareUbezpieczenie } : {}),
    ...(opcje.ubezpieczenieProfilu ? { insurance: { amount: opcje.ubezpieczenieProfilu.amount.toFixed(2), currency: opcje.ubezpieczenieProfilu.currency } } : {}),
    packages,
    labelFormat: opcje.labelFormat,
    ...(tekst ? { referenceNumber: tekst } : {}),
  }
  if (draft.codAmount !== null) {
    const konto = kontoPobranPoprawne(opcje.kontoPobran)
    if (!konto) throw new Error('Pobranie wymaga numeru rachunku do zwrotu pobrań (ustawienie „kontoPobran” przewoźnika)')
    if (!Number.isFinite(draft.codAmount) || draft.codAmount <= 0) throw new Error('Nieczytelna kwota pobrania')
    const cod = isObj(staryCod) ? staryCod : {}
    const waluta = opcje.walutaPobrania ?? 'PLN'
    if (!/^[A-Z]{3}$/.test(waluta)) throw new Error('Nieczytelna waluta zamówienia: pobranie wymaga kodu waluty (np. PLN, CZK)')
    // propozycja Allegro liczy pobranie z tego samego zamówienia: inna waluta = rozjazd danych, nie wysyłamy zgadując
    if (typeof cod['currency'] === 'string' && cod['currency'] !== waluta) throw new Error(`Waluta pobrania zamówienia (${waluta}) różni się od waluty pobrania w propozycji Allegro (${String(cod['currency']).slice(0, 3)}): sprawdź zamówienie w Allegro`)
    input['cashOnDelivery'] = {
      amount: draft.codAmount.toFixed(2),
      currency: waluta,
      ...(typeof cod['ownerName'] === 'string' ? { ownerName: cod['ownerName'] } : {}),
      iban: `PL${konto}`,
    }
  }
  return { commandId: opcje.commandId, input }
}
