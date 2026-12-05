// Ustawienia treści cyfrowej firmy: `Organization.settings.cyfrowe` (wzór: lib/dokumenty/ustawienia.ts).
//   wlaczone    — czy Kompletor sam dostarcza pliki i linki produktów DIGITAL po opłaceniu (domyślnie nie: firma
//                 włącza moduł świadomie, gdy ma przypięte pliki i ustawioną pocztę);
//   waznoscDni  — ile dni działa link do pobrania od jego utworzenia (domyślnie 30);
//   limitPobran — ile plików klient może pobrać jednym linkiem (domyślnie 5; jeden plik = jedno pobranie);
//   wlaczoneOd  — chwila włączenia modułu (ISO), zapisywana przy każdym przejściu wyłączony → włączony (ponowny zapis
//                 włączonego modułu jej nie przesuwa, wyłączenie ją zdejmuje). Linki dostają tylko zamówienia utworzone
//                 od tej chwili, więc włączenie nie wysyła maili do zamówień obsłużonych wcześniej inną drogą.
//                 Flaga bez poprawnej daty (stary zapis albo ręczny wpis w bazie) liczy się jak moduł wyłączony: nic nie
//                 idzie wstecz, ekran pokazuje moduł jako wyłączony, a ponowne włączenie zapisuje datę od teraz
//                 (wzór: maile o zwrotach, lib/akcje/maile-zwrotow.ts).
//   znakWodny   — czy przy pobraniu PDF-a z linku dokładać na każdej stronie stopkę z adresem e-mail kupującego i numerem
//                 zamówienia (lib/cyfrowe/znak-wodny.ts; domyślnie nie: sklep decyduje, czy jego klienci mają dostawać
//                 oznaczone egzemplarze). Oryginał w magazynie zostaje bez zmian. Stary zapis bez pola = wyłączone.
// Czysty moduł bez bazy (poza zapisem przez zmienUstawieniaFirmy): czytają go przygotowanie dostarczeń, poczta
// i ekran ustawień. Wartość spoza zakresu w zapisanym JSON (np. wpisana skryptem) = wartość domyślna, nie błąd.
import type { Prisma } from '@prisma/client'
import { zmienUstawieniaFirmy } from '../firma/zmiana-ustawien'
import { obiekt } from '../pomocniki/json'

export const WAZNOSC_DNI_DOMYSLNIE = 30
export const LIMIT_POBRAN_DOMYSLNIE = 5
/** Zakresy: rok to górna granica rozsądnego linku; 100 pobrań wystarcza każdemu klientowi, a nie robi z linku hostingu. */
export const WAZNOSC_DNI_ZAKRES = { min: 1, max: 365 } as const
export const LIMIT_POBRAN_ZAKRES = { min: 1, max: 100 } as const

/** Wartości z formularza (bez daty włączenia: tę ustala zapis). */
export interface WejscieUstawienCyfrowych {
  wlaczone: boolean
  waznoscDni: number
  limitPobran: number
  znakWodny: boolean
}

export interface UstawieniaCyfrowe extends WejscieUstawienCyfrowych {
  /** chwila włączenia modułu; null = moduł wyłączony */
  wlaczoneOd: Date | null
}

export interface UstawieniaCyfroweJson {
  wlaczone?: boolean
  wlaczoneOd?: string
  waznoscDni?: number
  limitPobran?: number
  znakWodny?: boolean
}

function dataZJson(v: unknown): Date | null {
  if (typeof v !== 'string') return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

const wZakresie = (v: unknown, z: { min: number; max: number }): v is number => typeof v === 'number' && Number.isInteger(v) && v >= z.min && v <= z.max

/**
 * Ustawienia firmy z `Organization.settings` (brak sekcji albo złe wartości = domyślne, moduł wyłączony). Moduł jest
 * włączony tylko z flagą i poprawną datą włączenia.
 */
export function parseUstawieniaCyfrowe(settings: Prisma.JsonValue | null | undefined): UstawieniaCyfrowe {
  const c = obiekt(obiekt(settings)['cyfrowe'])
  const wlaczoneOd = c['wlaczone'] === true ? dataZJson(c['wlaczoneOd']) : null
  return {
    wlaczone: wlaczoneOd !== null,
    wlaczoneOd,
    waznoscDni: wZakresie(c['waznoscDni'], WAZNOSC_DNI_ZAKRES) ? c['waznoscDni'] : WAZNOSC_DNI_DOMYSLNIE,
    limitPobran: wZakresie(c['limitPobran'], LIMIT_POBRAN_ZAKRES) ? c['limitPobran'] : LIMIT_POBRAN_DOMYSLNIE,
    // jawne true; inna wartość (także tekst „true” wpisany skryptem) = wyłączone, jak flaga modułu
    znakWodny: c['znakWodny'] === true,
  }
}

export type WynikWalidacji = { ok: true; wartosc: WejscieUstawienCyfrowych } | { ok: false; bledy: string[] }

/**
 * Sprawdzenie wartości z formularza ustawień (część z ekranem). Liczby przychodzą jako tekst albo liczba; puste pole =
 * wartość domyślna. Komunikaty po polsku, do pokazania przy polu.
 */
export function walidujUstawieniaCyfrowe(wejscie: { wlaczone?: unknown; waznoscDni?: unknown; limitPobran?: unknown; znakWodny?: unknown }): WynikWalidacji {
  const bledy: string[] = []
  const liczba = (v: unknown, domyslnie: number): number | null => {
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return domyslnie
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN
    return Number.isInteger(n) ? n : null
  }
  const dni = liczba(wejscie.waznoscDni, WAZNOSC_DNI_DOMYSLNIE)
  const limit = liczba(wejscie.limitPobran, LIMIT_POBRAN_DOMYSLNIE)
  if (dni === null || !wZakresie(dni, WAZNOSC_DNI_ZAKRES)) bledy.push(`Ważność linku: liczba dni od ${WAZNOSC_DNI_ZAKRES.min} do ${WAZNOSC_DNI_ZAKRES.max}.`)
  if (limit === null || !wZakresie(limit, LIMIT_POBRAN_ZAKRES)) bledy.push(`Limit pobrań: liczba od ${LIMIT_POBRAN_ZAKRES.min} do ${LIMIT_POBRAN_ZAKRES.max}.`)
  if (bledy.length) return { ok: false, bledy }
  // pole wyboru formularza: zaznaczone = 'on' (albo true / 'true' / '1' z innych wywołań), brak pola = nie
  const zaznaczone = (v: unknown) => v === true || v === 'on' || v === 'true' || v === '1'
  return { ok: true, wartosc: { wlaczone: zaznaczone(wejscie.wlaczone), waznoscDni: dni!, limitPobran: limit!, znakWodny: zaznaczone(wejscie.znakWodny) } }
}

/**
 * Zapis sekcji `cyfrowe` pod blokadą wiersza firmy (pozostałe sekcje bez zmian). Wywołanie w transakcji. Data
 * włączenia: przejście z wyłączonego (także flaga bez daty) na włączony = `now` (domyślnie teraz); moduł już włączony
 * zostaje przy swojej dacie; wyłączenie ją zdejmuje. Zwraca zapisane ustawienia.
 */
export async function zapiszUstawieniaCyfrowe(tx: Prisma.TransactionClient, organizationId: string, u: WejscieUstawienCyfrowych, opts: { now?: Date } = {}): Promise<UstawieniaCyfrowe> {
  let wynik: UstawieniaCyfrowe = { ...u, wlaczoneOd: null }
  await zmienUstawieniaFirmy(tx, organizationId, (s) => {
    const przed = parseUstawieniaCyfrowe(s)
    const wlaczoneOd = u.wlaczone ? (przed.wlaczoneOd ?? opts.now ?? new Date()) : null
    wynik = { ...u, wlaczoneOd }
    const sekcja: UstawieniaCyfroweJson = { wlaczone: u.wlaczone, ...(wlaczoneOd ? { wlaczoneOd: wlaczoneOd.toISOString() } : {}), waznoscDni: u.waznoscDni, limitPobran: u.limitPobran, znakWodny: u.znakWodny }
    return { ...s, cyfrowe: sekcja as Prisma.JsonObject }
  })
  return wynik
}
