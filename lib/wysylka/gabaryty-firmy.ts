// Gabaryty paczek jako ustawienie firmy: nazwa, wymiary i limit wagi przycisku gabarytu, ogólnie albo
// dla metody dostawy zamówienia (Wysyłam z Allegro: inne formaty dla automatów Allegro, DPD, DHL, Orlen).
// Żyją w `Organization.settings.gabaryty.wpisy`. Brak wpisów = dzisiejsze stałe z kodu (WYMIARY_INPOST,
// WYMIARY_ALLEGRO, ROZMIAR_ORLEN), więc istniejące firmy liczą przesyłki bez zmian, bez migracji danych.
//
// Klucze przycisków (INPOST_A, ALLEGRO_B…) zostają stałe: zapisuje je ćwiczenie pakowania i przesyłka. Firma zmienia
// to, co pod kluczem: nazwę na przycisku, wymiary skrytki i limit wagi. Czyste funkcje, bez bazy (zapis: `zapiszGabarytyFirmy`).
import type { Prisma } from '@prisma/client'
import type { PreparedParcel, ShipmentProblem } from '../adaptery/kontrakt'
import { zmienUstawieniaFirmy } from '../firma/zmiana-ustawien'
import { obiekt } from '../pomocniki/json'
import { GABARYTY, gabarytyDla, isGabaryt, przyciskiGabarytow, wpisyGabarytuDlaMetody, type Gabaryt } from '../stanowisko/gabaryty'
import { WYMIARY_ALLEGRO, LIMIT_WAGI_ALLEGRO_G } from './allegro'
import { LIMIT_WAGI_ORLEN_G, ROZMIAR_ORLEN } from './orlenpaczka'
import { LIMIT_WAGI_G, WYMIARY_INPOST } from './przesylka'

export type Wymiary = readonly [number, number, number]

/** Wpis ustawienia: zmiana przycisku `gabaryt`, ogólnie (`metoda: null`) albo dla metody dostawy (fragment nazwy). */
export interface WpisGabarytu {
  gabaryt: Gabaryt
  /** Fragment nazwy metody dostawy zamówienia, bez rozróżniania wielkości liter; null = każda metoda. */
  metoda: string | null
  nazwa?: string
  /** Tylko gabaryty o stałej skrytce (`GABARYTY_ZE_SKRYTKA`); pozostali przewoźnicy biorą wymiary z konta. */
  wymiaryCm?: Wymiary
  wagaMaxKg?: number
  /** true = przycisk ukryty (ogólnie albo dla metody); false we wpisie metody = włączony mimo wyłączenia ogólnego. */
  wylaczony?: boolean
}

/** Szablon gabarytu po nałożeniu wpisów firmy na dzisiejsze stałe. */
export interface SzablonGabarytu {
  gabaryt: Gabaryt
  nazwa: string
  /** null = gabaryt bez stałej skrytki (DPD, GLS…): wymiary z konta przewoźnika. */
  wymiaryCm: Wymiary | null
  /** limit wagi z ustawienia firmy; null = tylko limit przewoźnika w module. */
  wagaMaxG: number | null
  /** true = coś zmienione wpisem firmy (wtedy podgląd przesyłki nakłada szablon). */
  zmieniony: boolean
  /** true = wymiary wpisała firma (nie są robocze). */
  wymiaryFirmy: boolean
  /** true = firma wyłączyła ten przycisk (dla tej metody dostawy albo ogólnie). */
  wylaczony: boolean
}

/** Dzisiejsze stałe wymiary skrytek (cm) i limity wagi modułów; to wartości domyślne ustawienia. */
export const DOMYSLNE_WYMIARY: Partial<Record<Gabaryt, Wymiary>> = {
  ...WYMIARY_INPOST,
  ...WYMIARY_ALLEGRO,
  ...Object.fromEntries(Object.entries(ROZMIAR_ORLEN).map(([k, v]) => [k, v!.sides])),
}

/** Limit wagi przewoźnika (g) przy gabarycie: tylko do pokazania obok pola, sprawdza go moduł przewoźnika. */
export const LIMIT_PRZEWOZNIKA_G: Partial<Record<Gabaryt, number>> = {
  INPOST_A: LIMIT_WAGI_G,
  INPOST_B: LIMIT_WAGI_G,
  INPOST_C: LIMIT_WAGI_G,
  ALLEGRO_A: LIMIT_WAGI_ALLEGRO_G,
  ALLEGRO_B: LIMIT_WAGI_ALLEGRO_G,
  ALLEGRO_C: LIMIT_WAGI_ALLEGRO_G,
  ORLEN_S: LIMIT_WAGI_ORLEN_G,
  ORLEN_M: LIMIT_WAGI_ORLEN_G,
  ORLEN_L: LIMIT_WAGI_ORLEN_G,
}

/** Gabaryty o stałej skrytce: tylko tu firma może zmienić wymiary. */
export const GABARYTY_ZE_SKRYTKA = Object.keys(DOMYSLNE_WYMIARY) as Gabaryt[]

export const LIMITY = { wpisow: 200, nazwa: 40, metoda: 80, bokCm: 300, wagaKg: 1000 } as const

const tekst = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  const t = v.trim().replace(/\s+/g, ' ')
  return t && [...t].length <= max ? t : null
}
const bok = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= LIMITY.bokCm ? v : null)
// najwyżej dwa miejsca po przecinku; porównanie z tolerancją, bo 1,1 × 100 w liczbach zmiennoprzecinkowych to nie 110
const wagaKg = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= LIMITY.wagaKg && Math.abs(Math.round(v * 100) - v * 100) < 1e-6 ? Math.round(v * 100) / 100 : null

type Wynik = { ok: true; wpis: WpisGabarytu } | { ok: false; powod: string }

/** Jeden wpis ze sprawdzeniem; powód po polsku dla osoby w panelu. */
function wpisZ(v: unknown, nr: number): Wynik {
  const o = obiekt(v)
  const g = o['gabaryt']
  if (!isGabaryt(g)) return { ok: false, powod: `Wiersz ${nr}: wybierz gabaryt z listy.` }
  const etykieta = `Wiersz ${nr} (${GABARYTY[g]})`
  const wpis: WpisGabarytu = { gabaryt: g, metoda: null }
  if (o['metoda'] !== undefined && o['metoda'] !== null && o['metoda'] !== '') {
    const m = tekst(o['metoda'], LIMITY.metoda)
    if (!m) return { ok: false, powod: `${etykieta}: wpisz metodę dostawy (fragment nazwy), najwyżej ${LIMITY.metoda} znaków.` }
    wpis.metoda = m
  }
  if (o['nazwa'] !== undefined && o['nazwa'] !== null && o['nazwa'] !== '') {
    const n = tekst(o['nazwa'], LIMITY.nazwa)
    if (!n) return { ok: false, powod: `${etykieta}: nazwa przycisku ma najwyżej ${LIMITY.nazwa} znaków.` }
    wpis.nazwa = n
  }
  if (o['wymiaryCm'] !== undefined && o['wymiaryCm'] !== null) {
    if (!GABARYTY_ZE_SKRYTKA.includes(g)) return { ok: false, powod: `${etykieta}: wymiary tego przewoźnika ustawiasz na koncie przewoźnika, nie przy gabarycie.` }
    const w = o['wymiaryCm']
    const boki = Array.isArray(w) && w.length === 3 ? w.map(bok) : null
    if (!boki || boki.some((x) => x === null)) return { ok: false, powod: `${etykieta}: wymiary to trzy liczby całkowite w cm, od 1 do ${LIMITY.bokCm}.` }
    wpis.wymiaryCm = boki as unknown as Wymiary
  }
  if (o['wagaMaxKg'] !== undefined && o['wagaMaxKg'] !== null && o['wagaMaxKg'] !== '') {
    const k = wagaKg(o['wagaMaxKg'])
    if (k === null) return { ok: false, powod: `${etykieta}: limit wagi wpisz w kg (np. 5 albo 2,5), najwyżej ${LIMITY.wagaKg} kg.` }
    wpis.wagaMaxKg = k
  }
  if (o['wylaczony'] !== undefined && o['wylaczony'] !== null) {
    if (typeof o['wylaczony'] !== 'boolean') return { ok: false, powod: `${etykieta}: nieczytelny przełącznik „Włączony”: odśwież stronę.` }
    wpis.wylaczony = o['wylaczony']
  }
  if (wpis.nazwa === undefined && wpis.wymiaryCm === undefined && wpis.wagaMaxKg === undefined && wpis.wylaczony === undefined)
    return { ok: false, powod: `${etykieta}: wpisz nazwę, wymiary albo limit wagi, albo usuń wiersz.` }
  return { ok: true, wpis }
}

const kluczWpisu = (w: Pick<WpisGabarytu, 'gabaryt' | 'metoda'>) => `${w.gabaryt}|${(w.metoda ?? '').toLowerCase()}`

/** Sprawdzenie listy przed zapisem: pierwszy błąd zatrzymuje, powtórzony gabaryt z tą samą metodą też. */
export function walidujGabarytyFirmy(v: unknown): { ok: true; wpisy: WpisGabarytu[] } | { ok: false; powod: string } {
  if (!Array.isArray(v)) return { ok: false, powod: 'Nieczytelna lista gabarytów: odśwież stronę.' }
  if (v.length > LIMITY.wpisow) return { ok: false, powod: `Najwyżej ${LIMITY.wpisow} wierszy.` }
  const wpisy: WpisGabarytu[] = []
  const klucze = new Set<string>()
  for (const [i, x] of v.entries()) {
    const r = wpisZ(x, i + 1)
    if (!r.ok) return r
    const k = kluczWpisu(r.wpis)
    if (klucze.has(k)) return { ok: false, powod: `Wiersz ${i + 1} (${GABARYTY[r.wpis.gabaryt]}): ten gabaryt ${r.wpis.metoda ? `dla metody „${r.wpis.metoda}”` : 'bez metody'} jest już na liście.` }
    klucze.add(k)
    wpisy.push(r.wpis)
  }
  // dwa przyciski jednego przewoźnika z tą samą nazwą (wpisy ogólne) = pakowacz nie odróżni rozmiarów
  for (const lista of [gabarytyDla('PACZKOMATY'), gabarytyDla('ALLEGRO'), gabarytyDla('ORLEN_PACZKA')]) {
    const nazwa = (g: Gabaryt) => (wpisy.find((w) => w.gabaryt === g && !w.metoda && w.nazwa !== undefined)?.nazwa ?? GABARYTY[g]).toLowerCase()
    const [a, b] = lista.flatMap((g, i) => lista.slice(i + 1).filter((h) => nazwa(h) === nazwa(g)).map((h) => [g, h] as const))[0] ?? []
    if (a && b) return { ok: false, powod: `${GABARYTY[a]} i ${GABARYTY[b]} mają tę samą nazwę przycisku: nadaj im różne nazwy.` }
  }
  return { ok: true, wpisy }
}

/** Wpisy firmy z `Organization.settings` (pobłażliwie: zły wpis pominięty, nie przerywa podglądu przesyłki). */
export function czytajGabarytyFirmy(settings: unknown): WpisGabarytu[] {
  const raw = obiekt(obiekt(settings)['gabaryty'])['wpisy']
  if (!Array.isArray(raw)) return []
  const out: WpisGabarytu[] = []
  const klucze = new Set<string>()
  for (const [i, x] of raw.slice(0, LIMITY.wpisow).entries()) {
    const r = wpisZ(x, i + 1)
    if (!r.ok || klucze.has(kluczWpisu(r.wpis))) continue
    klucze.add(kluczWpisu(r.wpis))
    out.push(r.wpis)
  }
  return out
}

/**
 * Szablon gabarytu dla metody dostawy: stałe z kodu, na nie wpis ogólny, na niego wpisy pasujące do metody (kolejność
 * z listy, późniejszy wygrywa per pole). Deterministycznie, bez zgadywania po historii.
 */
export function szablonGabarytu(wpisy: readonly WpisGabarytu[], gabaryt: Gabaryt, metodaDostawy: string | null): SzablonGabarytu {
  const s: SzablonGabarytu = { gabaryt, nazwa: GABARYTY[gabaryt], wymiaryCm: DOMYSLNE_WYMIARY[gabaryt] ?? null, wagaMaxG: null, zmieniony: false, wymiaryFirmy: false, wylaczony: false }
  // wpis metody dotyczy zamówienia, gdy jego metoda zawiera fragment nazwy (ta sama reguła co limity pól Allegro)
  const kolejne = wpisyGabarytuDlaMetody(wpisy, gabaryt, metodaDostawy)
  for (const w of kolejne) {
    if (w.nazwa !== undefined) s.nazwa = w.nazwa
    if (w.wymiaryCm !== undefined && s.wymiaryCm !== null) {
      s.wymiaryCm = w.wymiaryCm
      s.wymiaryFirmy = true
    }
    if (w.wagaMaxKg !== undefined) s.wagaMaxG = Math.round(w.wagaMaxKg * 1000)
    if (w.wylaczony !== undefined) s.wylaczony = w.wylaczony
    if (w.nazwa !== undefined || w.wymiaryCm !== undefined || w.wagaMaxKg !== undefined) s.zmieniony = true
  }
  return s
}

/** Nazwy przycisków po ustawieniach firmy (do ekranu stanowiska i karty zamówienia). */
export function nazwyGabarytow(wpisy: readonly WpisGabarytu[], lista: readonly Gabaryt[], metodaDostawy: string | null): Record<Gabaryt, string> {
  return Object.fromEntries(lista.map((g) => [g, szablonGabarytu(wpisy, g, metodaDostawy).nazwa])) as Record<Gabaryt, string>
}

/**
 * Przyciski do pokazania dla metody dostawy: bez wyłączonych przez firmę. Gdy firma wyłączyła wszystkie, zostaje pełna
 * lista (pakujący zawsze ma co wybrać; ustawienie nie może zatrzymać pakowania).
 */
export function gabarytyWlaczone(wpisy: readonly WpisGabarytu[], lista: readonly Gabaryt[], metodaDostawy: string | null): Gabaryt[] {
  return przyciskiGabarytow(wpisy, lista, metodaDostawy).map((p) => p.kod)
}

/**
 * Limit wagi firmy ponad limit przewoźnika nic nie daje (moduł przewoźnika i tak odmówi), więc ekran go nie przyjmuje.
 * Osobno od `walidujGabarytyFirmy`: odczyt zapisanych wpisów nie może ich gubić, gdy przewoźnik zmieni limit w kodzie.
 */
export function ponadLimitPrzewoznika(wpisy: readonly WpisGabarytu[]): string | null {
  // bez numeru wiersza: puste wiersze ogólne odpadają przed walidacją, więc numer nie pokrywałby się z ekranem
  for (const w of wpisy) {
    const lim = LIMIT_PRZEWOZNIKA_G[w.gabaryt]
    if (w.wagaMaxKg !== undefined && lim !== undefined && Math.round(w.wagaMaxKg * 1000) > lim)
      return `${GABARYTY[w.gabaryt]}${w.metoda ? ` (metoda „${w.metoda}”)` : ''}: przewoźnik przyjmuje najwyżej ${kg(lim)}, wpisz limit do tej wagi albo zostaw pole puste.`
  }
  return null
}

/** Wiersz formularza „Gabaryty paczek” (tekst z pól; liczby z przecinkiem albo kropką). */
export interface WierszFormularzaGabarytu {
  gabaryt: string
  metoda?: string
  /** wiersz z karty „Formaty dla metody dostawy”: pusta metoda to błąd, nie wpis ogólny */
  zMetoda?: boolean
  nazwa?: string
  wymiary?: [string, string, string]
  waga?: string
  wylaczony?: boolean
}

const liczba = (v: unknown): number | null => {
  const t = typeof v === 'string' ? v.trim().replace(',', '.') : ''
  return t === '' ? null : Number(t)
}

/**
 * Wiersze formularza → kandydaci na wpisy (sprawdza je potem `walidujGabarytyFirmy`). Puste pole = wartość domyślna,
 * więc nietknięty wiersz ogólny znika z listy; wiersz metody zostaje zawsze (pusty dostanie powód od walidacji), a jego
 * przełącznik zapisuje się jawnie, bo „włączony” w metodzie nadpisuje wyłączenie ogólne.
 */
export function wpisyZFormularza(wiersze: unknown): unknown[] | null {
  if (!Array.isArray(wiersze) || wiersze.length > LIMITY.wpisow * 2) return null
  const out: unknown[] = []
  for (const x of wiersze) {
    const o = obiekt(x)
    const zMetoda = o['zMetoda'] === true
    const metoda = typeof o['metoda'] === 'string' && o['metoda'].trim() ? o['metoda'] : zMetoda ? ' ' : null
    const wpis: Record<string, unknown> = { gabaryt: o['gabaryt'], metoda }
    if (typeof o['nazwa'] === 'string' && o['nazwa'].trim()) wpis['nazwa'] = o['nazwa']
    const w = Array.isArray(o['wymiary']) ? o['wymiary'].slice(0, 3).map(liczba) : []
    if (w.some((b) => b !== null)) wpis['wymiaryCm'] = w.length === 3 ? w : [...w, null, null].slice(0, 3)
    const k = liczba(o['waga'])
    if (k !== null) wpis['wagaMaxKg'] = k
    if (metoda) wpis['wylaczony'] = o['wylaczony'] === true
    else if (o['wylaczony'] === true) wpis['wylaczony'] = true
    if (!metoda && Object.keys(wpis).length === 2) continue
    out.push(wpis)
  }
  return out
}

const kg = (g: number) => `${(g / 1000).toLocaleString('pl-PL')} kg`
const cm = (w: Wymiary) => w.join('×')

/**
 * Nakłada szablon firmy na paczkę policzoną przez moduł przewoźnika (podgląd i nadanie biorą paczkę z tego samego
 * miejsca). Bez zmian firmy = ta sama paczka. Wymiary firmy zastępują stałe skrytki tylko tam, gdzie moduł je podał
 * (gabaryt ze skrytką) i zdejmują ostrzeżenie o wymiarach roboczych; ponad limit wagi firmy = BLAD (nie do nadania).
 */
export function zastosujSzablonGabarytu(parcel: PreparedParcel, s: SzablonGabarytu): PreparedParcel {
  if (!s.zmieniony || parcel.gabaryt !== s.gabaryt) return parcel
  const problems: ShipmentProblem[] = [...parcel.problems]
  const out: PreparedParcel = { ...parcel, problems }
  if (s.wymiaryFirmy && s.wymiaryCm && parcel.sideXCm !== null && parcel.sideYCm !== null && parcel.sideZCm !== null) {
    ;[out.sideXCm, out.sideYCm, out.sideZCm] = s.wymiaryCm
    const i = problems.findIndex((p) => p.kod === 'wymiary_domyslne')
    if (i >= 0) problems.splice(i, 1)
    problems.push({ kod: 'wymiary_gabarytu', poziom: 'INFO', tekst: `Wymiary ${cm(s.wymiaryCm)} cm z ustawień gabarytu „${s.nazwa}”.` })
  }
  if (s.wagaMaxG !== null && parcel.weightKg !== null && Math.round(parcel.weightKg * 1000) > s.wagaMaxG) {
    problems.push({ kod: 'waga_limit_gabarytu', poziom: 'BLAD', tekst: `Paczka waży ${kg(Math.round(parcel.weightKg * 1000))}, a gabaryt „${s.nazwa}” przyjmuje najwyżej ${kg(s.wagaMaxG)}: wybierz większy gabaryt albo innego przewoźnika.` })
  }
  return out
}

/**
 * Zapis listy wpisów firmy pod blokadą wiersza firmy (reszta ustawień nietknięta). Zwraca stan przed i po do historii
 * zmian; zła lista = wyjątek z powodem (wołający sprawdza ją wcześniej `walidujGabarytyFirmy`).
 */
export async function zapiszGabarytyFirmy(
  tx: Prisma.TransactionClient,
  organizationId: string,
  wpisy: unknown,
): Promise<{ zmieniono: boolean; przed: WpisGabarytu[]; po: WpisGabarytu[] }> {
  const v = walidujGabarytyFirmy(wpisy)
  if (!v.ok) throw new Error(v.powod)
  let przed: WpisGabarytu[] = []
  const zmieniono = await zmienUstawieniaFirmy(tx, organizationId, (u) => {
    przed = czytajGabarytyFirmy(u)
    if (JSON.stringify(przed) === JSON.stringify(v.wpisy)) return null
    return { ...u, gabaryty: { ...obiekt(u['gabaryty']), wpisy: v.wpisy as unknown as Prisma.JsonValue[] } }
  })
  return { zmieniono, przed, po: v.wpisy }
}
