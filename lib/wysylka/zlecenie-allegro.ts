// Treść `POST /shipment-management/shipments/create-commands` Wysyłam z Allegro. Używają jej tylko testy
// z danymi fikcyjnymi i przyszły tryb PRACA: nic tego wyniku nie zapisuje ani nie wysyła, a strażnik klienta
// (lib/zrodla/allegro-wysylam.ts) odmawia `create-commands`. Wartość robocza (wymiary, waga, pobranie) nie jest
// potwierdzona: każde ostrzeżenie musi być świadomie przyjęte w argumencie.
// `suggestedInput` z `delivery-proposals` przychodzi w argumencie i żyje tylko w pamięci (nadawca i odbiorca to dane
// osobowe; system nie przechowuje adresów klientów). Nadpisujemy `packages`, `cashOnDelivery` i `insurance`.
// Bez `deliveryMethodId` i `credentialsId` (przestarzałe: Allegro bierze metodę z zamówienia). Błędy bez wartości pól.
import type { PreparedParcel } from '../adaptery/kontrakt'
import type { AllegroKwota, WymiaryPaczkiCm } from './allegro'
import { isObj, obiekt, tylkoTekst } from '../pomocniki/json'
import { kontoPobranPoprawne } from './zlecenie'

export interface OpcjeKomendyAllegro {
  /** UUID komendy (klucz idempotencji, np. deriveReference z lib/adaptery/rejestr.ts). */
  commandId: string
  referenceNumber?: string | null
  kompletorNo?: number
  orderNumber?: string
  kontoPobran?: string | null
  wlascicielPobran?: string | null
  opcjeDostawy?: readonly Record<string, unknown>[]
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
  insurance?: AllegroKwota | null
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

// NIEPEWNE: czy `value` ma być liczbą czy tekstem (przykłady w specyfikacji są niespójne). Wysyłamy liczbę.
const cm = (value: number) => ({ value, unit: 'CENTIMETER' as const })

function kwota(v: unknown): number | null {
  const n = typeof v === 'string' && /^\d+(?:[.,]\d{1,2})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : v
  return typeof n === 'number' && Number.isFinite(n) && n > 0 && Number(n.toFixed(2)) === n ? n : null
}

function pobranieAllegro(amount: number | null, proposal: Record<string, unknown>, opcje: OpcjeKomendyAllegro) {
  const cod = proposal['cashOnDelivery']
  if (amount === null) {
    if (cod != null) throw new Error('Propozycja zawiera pobranie, którego nie ma w zamówieniu.')
    return null
  }
  if (kwota(amount) === null) throw new Error('Nieczytelna kwota pobrania.')
  if (!isObj(cod)) throw new Error('Brak propozycji pobrania dla zamówienia w Allegro.')
  const currency = opcje.walutaPobrania ?? 'PLN'
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Nieczytelna waluta zamówienia.')
  if (cod['currency'] !== currency || kwota(cod['amount']) !== amount) throw new Error('Kwota lub waluta pobrania w propozycji Allegro różni się od zamówienia.')
  const limity = (opcje.opcjeDostawy ?? []).map((opcja) => {
    const limit = obiekt(obiekt(opcja['limits'])['cashOnDelivery'])
    return {
      kwota: kwota(limit['amount']),
      waluta: limit['currency'],
      forceRequireIban: limit['forceRequireIban'] ?? obiekt(opcja['cashOnDelivery'])['forceRequireIban'],
    }
  })
  if (!limity.length || limity.some((l) => l.waluta !== currency || l.kwota === null)) throw new Error('Brak zgodnego limitu pobrania dla usługi Allegro.')
  if (limity.some((l) => l.kwota !== null && amount > l.kwota)) throw new Error('Kwota pobrania przekracza limit usługi Allegro.')
  const dane = { amount: amount.toFixed(2), currency }
  if (obiekt(proposal['sender'])['countryCode'] !== 'PL' || obiekt(proposal['receiver'])['countryCode'] !== 'PL') return dane

  const wymagania = new Set([cod['forceRequireIban'], ...limity.map((l) => l.forceRequireIban)].filter((v) => typeof v === 'boolean'))
  if (wymagania.size > 1) throw new Error('Niejednoznaczne wymaganie rachunku do wypłaty pobrania.')
  const proponowanyIban = tylkoTekst(cod['iban'])
  const proponowanyWlasciciel = tylkoTekst(cod['ownerName'])
  const wymaganyIban = wymagania.has(true) || (wymagania.size === 0 && !!(proponowanyIban || proponowanyWlasciciel))
  if (!wymaganyIban) return dane
  const konto = kontoPobranPoprawne(opcje.kontoPobran)
  // W sumie kontrolnej IBAN litery kraju PL odpowiadają cyfrom 25 i 21.
  if (!konto || BigInt(`${konto.slice(2)}2521${konto.slice(0, 2)}`) % 97n !== 1n) throw new Error('Pobranie wymaga poprawnego polskiego rachunku do wypłaty w ustawieniu „kontoPobran”.')
  if (proponowanyIban && kontoPobranPoprawne(proponowanyIban) !== konto) throw new Error('Rachunek do wypłaty pobrania różni się od rachunku w ustawieniach Allegro.')
  const ownerName = opcje.wlascicielPobran?.trim() || proponowanyWlasciciel
  if (!ownerName) throw new Error('Pobranie wymaga nazwy właściciela rachunku w ustawieniu „wlascicielPobran”.')
  return { ...dane, ownerName, iban: `PL${konto}` }
}

export function buildCreateCommandPayload(draft: PreparedParcel, suggestedInput: unknown, opcje: OpcjeKomendyAllegro, potwierdzoneOstrzezenia: readonly string[] = []): Record<string, unknown> {
  const bledy = draft.problems.filter((p) => p.poziom === 'BLAD' || !potwierdzoneOstrzezenia.includes(p.kod))
  if (bledy.length) throw new Error(`Przesyłka nie jest gotowa: ${bledy.map((p) => p.kod).join(', ')}`)
  if (!UUID_RE.test(opcje.commandId)) throw new Error('commandId musi być UUID')
  if (opcje.labelFormat !== 'PDF' && opcje.labelFormat !== 'ZPL') throw new Error('labelFormat: PDF albo ZPL')
  if (!isObj(suggestedInput) || !isObj(suggestedInput['sender']) || !isObj(suggestedInput['receiver'])) throw new Error('suggestedInput bez nadawcy albo odbiorcy (sender, receiver)')
  const { deliveryMethodId: _metoda, credentialsId: _konto, packages: _paczki, cashOnDelivery: _staryCod, insurance: _stareUbezpieczenie, referenceNumber: _staraReferencja, ...reszta } = suggestedInput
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
  const cashOnDelivery = pobranieAllegro(draft.codAmount, suggestedInput, opcje)
  const input = {
    ...reszta,
    ...(opcje.insurance ? { insurance: { amount: opcje.insurance.amount.toFixed(2), currency: opcje.insurance.currency } } : {}),
    ...(cashOnDelivery ? { cashOnDelivery } : {}),
    packages,
    labelFormat: opcje.labelFormat,
    ...(tekst ? { referenceNumber: tekst } : {}),
  }
  return { commandId: opcje.commandId, input }
}
