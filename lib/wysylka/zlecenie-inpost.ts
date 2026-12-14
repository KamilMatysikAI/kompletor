// Treść `POST /v1/organizations/:id/shipments` InPost ShipX, tryb uproszczony. Używają jej tylko testy
// z danymi fikcyjnymi i adapter zapisu za wyłącznikiem (lib/adaptery/inpost-zapis.ts, woła go host lib/wysylka/nadanie.ts): nic
// tego wyniku nie zapisuje ani nie loguje. Wartość robocza (wymiary, waga, ubezpieczenie pobrania) nie jest
// potwierdzona: każde ostrzeżenie musi być świadomie przyjęte w argumencie, jak w `buildCreateOrderPayload`. Odbiorca
// przychodzi w argumencie, bo system nie przechowuje adresów klientów. Pola oznaczone [NIEPEWNE] do potwierdzenia na
// sandboxie (docs/integracje/inpost.md). Bez `reference`: to dokłada klient HTTP zapisu.
import type { PreparedParcel } from '../adaptery/kontrakt'
import { czyAllegroShipx, czyPunktShipx, czyWielePaczekShipx, ograniczeniaPaczkiAllegroShipx, problemPobraniaAllegroShipx, SZABLON_INPOST, USLUGI_SHIPX, type UslugaShipx } from './inpost'
import { isGabaryt } from '../stanowisko/gabaryty'
import type { OdbiorcaPrzesylki } from './zlecenie'
import { odczytajTelefon } from './telefon'
import type { NadawcaDpd } from './zlecenie-dpd'
import { rozdzielAdres } from './zlecenie'

export interface UstawieniaZleceniaInpost {
  /** `custom_attributes.sending_method`, np. dispatch_order [NIEPEWNE: pełna lista wartości]. */
  sendingMethod: string
  ubezpieczenie?: number | null
  nadawca?: NadawcaDpd
  komentarz?: string
  dodatkowePaczki?: readonly PreparedParcel[]
}

const isUsluga = (v: unknown): v is UslugaShipx => typeof v === 'string' && (USLUGI_SHIPX as readonly string[]).includes(v)
const EMAIL_ALLEGRO = /^[a-z0-9]+\+[a-z0-9]+@(?:allegromail\.(?:pl|com)|user\.(?:allegromail|allegrogroup)\.pl)$/i

/** „Jan Testowy” → imię i nazwisko osobno; jedno słowo = samo nazwisko [NIEPEWNE: czy ShipX przyjmuje puste imię]. */
function imieINazwisko(pelne: string): { first_name: string; last_name: string } {
  const s = pelne.trim().replace(/\s+/g, ' ')
  const i = s.indexOf(' ')
  return i < 0 ? { first_name: '', last_name: s } : { first_name: s.slice(0, i), last_name: s.slice(i + 1) }
}

/**
 * Telefon odbiorcy dla ShipX: 9 cyfr bez prefiksu kraju (format z dokumentacji ShipX, do potwierdzenia
 * na sandboxie). Odczyt wspólny z innymi przewoźnikami (lib/wysylka/telefon.ts): separatory i prefiks
 * +48 / 0048 / 48 znikają; numer zagraniczny albo nieczytelny = błąd „telefon” bez wartości numeru.
 */
export function telefonShipx(telefon: string): string {
  const pl = odczytajTelefon(telefon)?.krajowyPL
  if (!pl) throw new Error('Przesyłka nie jest gotowa: telefon')
  return pl
}

export function buildShipmentPayload(parcel: PreparedParcel, recipient: OdbiorcaPrzesylki & { kraj?: string | null }, ustawienia: UstawieniaZleceniaInpost, potwierdzoneOstrzezenia: readonly string[] = []): Record<string, unknown> {
  const paczki = [parcel, ...(ustawienia.dodatkowePaczki ?? [])]
  if (paczki.length > 99) throw new Error('Przesyłka nie jest gotowa: ShipX obsługuje maksymalnie 99 paczek')
  if (paczki.length > 1 && !czyWielePaczekShipx(parcel.courierCode)) throw new Error('Przesyłka nie jest gotowa: ta usługa ShipX nie obsługuje wielu paczek w jednej przesyłce')
  if (paczki.some(p => p.courierCode !== parcel.courierCode || p.pickupPoint !== parcel.pickupPoint)) throw new Error('Przesyłka nie jest gotowa: paczki mają różne usługi albo punkty odbioru')
  const bledy = paczki.flatMap(p => p.problems).filter((p) => p.poziom === 'BLAD' || !potwierdzoneOstrzezenia.includes(p.kod))
  if (bledy.length) throw new Error(`Przesyłka nie jest gotowa: ${bledy.map((p) => p.kod).join(', ')}`)
  if (recipient.kraj && recipient.kraj.trim().toUpperCase() !== 'PL') throw new Error('Przesyłka nie jest gotowa: kraj')
  const phone = telefonShipx(recipient.telefon)
  if (!isUsluga(parcel.courierCode)) throw new Error('Przesyłka nie jest gotowa: nieznana usługa ShipX')
  const paczkomat = czyPunktShipx(parcel.courierCode)
  const allegro = czyAllegroShipx(parcel.courierCode)
  if (allegro && !EMAIL_ALLEGRO.test(recipient.email)) throw new Error('Przesyłka nie jest gotowa: wymagany pełny maskowany e-mail transakcji Allegro')
  if (paczkomat && !parcel.pickupPoint) throw new Error('Przesyłka nie jest gotowa: punkt')
  const szablon = isGabaryt(parcel.gabaryt) ? SZABLON_INPOST[parcel.gabaryt] : undefined
  if (paczkomat && !szablon) throw new Error('Przesyłka nie jest gotowa: gabaryt')
  if (paczki.some(p => (!paczkomat || p.profilPaczkiId) && ![p.sideXCm, p.sideYCm, p.sideZCm, p.weightKg].every(v => typeof v === 'number' && Number.isFinite(v) && v > 0))) throw new Error('Przesyłka nie jest gotowa: wymiary')
  if (allegro) {
    for (const p of paczki) {
      const boki = p.sideXCm !== null && p.sideYCm !== null && p.sideZCm !== null ? [p.sideXCm, p.sideYCm, p.sideZCm] : null
      const [problem] = ograniczeniaPaczkiAllegroShipx(p.courierCode, p.gabaryt, boki, (p.weightKg ?? 0) * 1000)
      if (problem) throw new Error(`Przesyłka nie jest gotowa: ${problem.tekst}`)
    }
    const problem = parcel.codAmount === null ? null : problemPobraniaAllegroShipx(parcel.courierCode, parcel.codAmount)
    if (problem) throw new Error(`Przesyłka nie jest gotowa: ${problem.tekst}`)
  }
  // pełny adres idzie zawsze, gdy jest; przy paczkomacie niepełny adres domowy pomijamy (FAQ integracji InPost:
  // adres niepotrzebny przy paczkomacie), zamiast wysyłać ulicę bez numeru albo zgadywać numer. Kurier: adres wymagany.
  const adresPelny = !!(recipient.ulica && recipient.numerDomu && recipient.kodPocztowy && recipient.miasto)
  if (!paczkomat && !adresPelny) throw new Error('Przesyłka nie jest gotowa: adres odbiorcy')
  const pln = (amount: number) => ({ amount, currency: 'PLN' })
  const danePaczek = paczki.map((p, index) => {
    if (paczkomat && !p.profilPaczkiId) return { template: szablon }
    let [height, width, length] = p.profilPaczkiId ? [p.sideXCm!, p.sideYCm!, p.sideZCm!] : [p.sideZCm!, p.sideYCm!, p.sideXCm!]
    // ShipX określa skrytkę jako length do 380 mm, width do 640 mm i height zależną od gabarytu.
    if (allegro && paczkomat) [height, length, width] = [height, width, length].sort((a, b) => a - b) as [number, number, number]
    return {
      ...(allegro && paczki.length > 1 ? { id: String(index + 1) } : {}),
      ...(paczkomat ? { template: szablon } : {}),
      dimensions: { length: length * 10, width: width * 10, height: height * 10, unit: 'mm' },
      weight: { amount: p.weightKg, unit: 'kg' },
    }
  })
  return {
    service: parcel.courierCode,
    receiver: {
      ...imieINazwisko(recipient.imieNazwisko),
      ...(recipient.firma ? { company_name: recipient.firma } : {}),
      email: recipient.email,
      phone, // 9 cyfr bez +48 [NIEPEWNE: do potwierdzenia na sandboxie]
      ...(adresPelny
        ? {
            address: {
              street: recipient.ulica,
              building_number: recipient.numerLokalu ? `${recipient.numerDomu}/${recipient.numerLokalu}` : recipient.numerDomu,
              city: recipient.miasto,
              post_code: recipient.kodPocztowy,
              country_code: 'PL',
            },
          }
        : {}),
    },
    parcels: allegro && danePaczek.length === 1 ? danePaczek[0] : danePaczek,
    ...(ustawienia.nadawca ? { sender: nadawcaShipx(ustawienia.nadawca) } : {}),
    ...(ustawienia.komentarz ? { comments: Array.from(ustawienia.komentarz).slice(0, 100).join('') } : {}),
    custom_attributes: { sending_method: ustawienia.sendingMethod, ...(paczkomat ? { target_point: parcel.pickupPoint } : {}) },
    ...(parcel.codAmount !== null ? { cod: pln(parcel.codAmount) } : {}),
    ...(parcel.codAmount !== null && !allegro
      ? { insurance: pln(parcel.codAmount) }
      : ustawienia.ubezpieczenie ? { insurance: pln(ustawienia.ubezpieczenie) } : {}),
  }
}

function nadawcaShipx(n: NadawcaDpd): Record<string, unknown> {
  const adres = rozdzielAdres(n.address)
  if (!adres) throw new Error('Brak danych nadawcy firmy: numer domu w adresie')
  if (n.countryCode.toUpperCase() !== 'PL') throw new Error('Nadawca ShipX musi mieć adres w Polsce')
  return {
    company_name: n.name,
    ...imieINazwisko(n.fullName),
    phone: telefonShipx(n.phone),
    ...(n.email ? { email: n.email } : {}),
    address: {
      street: adres.ulica,
      building_number: adres.numerLokalu ? `${adres.numerDomu}/${adres.numerLokalu}` : adres.numerDomu,
      city: n.city,
      post_code: n.postalCode,
      country_code: 'PL',
    },
  }
}
