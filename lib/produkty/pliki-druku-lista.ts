// Lista produktów → „Drukuj pliki” (druk masowy): czysta funkcja budująca pozycje zlecenia z zaznaczonych produktów,
// wybranych rodzajów i mapy plików (bez bazy, wspólna dla przeglądarki i testów). Para produkt + rodzaj bez pliku nie
// trafia do zlecenia, tylko do listy `bezPliku`. Liczba sztuk: wspólna albo nadpisana przy produkcie (puste pole =
// wspólna), zawsze 1–500. Pozycje dzielone na paczki po tyle, ile przyjmuje jedno żądanie trasy
// POST /api/wydruki/pliki-produktow (MAKS_POZYCJI_PLIKOW w lib/druk/panel.ts; zgodność pilnuje test).
import { sztukZPola } from './pliki-druku-karta'

export const POZYCJI_NA_ZADANIE = 200
export const MAKS_SZTUK = 500

export interface PozycjaDrukuListy {
  productId: string
  kindId: string
  kopie: number
}

export interface WejscieDrukuListy {
  /** zaznaczone produkty, w kolejności listy */
  zaznaczone: readonly string[]
  /** wybrane rodzaje, w kolejności z ustawień */
  rodzaje: readonly string[]
  /** produkt → rodzaje, w których ma aktywny plik */
  pliki: Readonly<Record<string, readonly string[]>>
  /** wspólna liczba sztuk (pole formularza) */
  sztuk: string
  /** liczba sztuk przy produkcie; puste = wspólna */
  nadpisania?: Readonly<Record<string, string>>
}

export type WynikDrukuListy =
  | {
      ok: true
      pozycje: PozycjaDrukuListy[]
      /** produkty bez pliku w co najmniej jednym wybranym rodzaju; `rodzaje` = brakujące rodzaje */
      bezPliku: { productId: string; rodzaje: string[] }[]
      sztukRazem: number
      paczki: PozycjaDrukuListy[][]
    }
  | { ok: false; blad: string; productId?: string }

export const MSG_BEZ_PRODUKTOW = 'Najpierw zaznacz produkty na liście.'
export const MSG_BEZ_RODZAJU = 'Wybierz co najmniej jeden rodzaj pliku.'
export const MSG_ZLE_SZTUK = `Podaj liczbę sztuk od 1 do ${MAKS_SZTUK}.`
export const MSG_ZLE_SZTUK_PRODUKTU = `Liczba sztuk przy produkcie: od 1 do ${MAKS_SZTUK} (puste pole = wspólna liczba). Żeby pominąć produkt, odznacz go na liście.`
export const MSG_NIC_DO_DRUKU = 'Żaden zaznaczony produkt nie ma pliku wybranego rodzaju.'

export function pozycjeDrukuListy(w: WejscieDrukuListy, naZadanie = POZYCJI_NA_ZADANIE): WynikDrukuListy {
  const produkty = [...new Set(w.zaznaczone)]
  const rodzaje = [...new Set(w.rodzaje)]
  if (!produkty.length) return { ok: false, blad: MSG_BEZ_PRODUKTOW }
  if (!rodzaje.length) return { ok: false, blad: MSG_BEZ_RODZAJU }
  const wspolne = sztukZPola(w.sztuk, MAKS_SZTUK)
  if (wspolne === null) return { ok: false, blad: MSG_ZLE_SZTUK }

  const pozycje: PozycjaDrukuListy[] = []
  const bezPliku: { productId: string; rodzaje: string[] }[] = []
  let sztukRazem = 0
  for (const productId of produkty) {
    const pole = (w.nadpisania?.[productId] ?? '').trim()
    let kopie = wspolne
    if (pole !== '') {
      const n = sztukZPola(pole, MAKS_SZTUK)
      if (n === null) return { ok: false, blad: MSG_ZLE_SZTUK_PRODUKTU, productId }
      kopie = n
    }
    const ma = new Set(w.pliki[productId] ?? [])
    const brak: string[] = []
    for (const kindId of rodzaje) {
      if (!ma.has(kindId)) {
        brak.push(kindId)
        continue
      }
      pozycje.push({ productId, kindId, kopie })
      sztukRazem += kopie
    }
    if (brak.length) bezPliku.push({ productId, rodzaje: brak })
  }
  if (!pozycje.length) return { ok: false, blad: MSG_NIC_DO_DRUKU }
  const paczki: PozycjaDrukuListy[][] = []
  for (let i = 0; i < pozycje.length; i += naZadanie) paczki.push(pozycje.slice(i, i + naZadanie))
  return { ok: true, pozycje, bezPliku, sztukRazem, paczki }
}

/** Ile zaznaczonych produktów ma plik danego rodzaju (licznik przy polu wyboru rodzaju). */
export function ileZPlikiem(zaznaczone: readonly string[], pliki: Readonly<Record<string, readonly string[]>>, kindId: string): number {
  return [...new Set(zaznaczone)].filter((id) => pliki[id]?.includes(kindId)).length
}

// ── Wysyłka paczek z kluczami idempotencji (druk masowy i druk z karty produktu) ──────────────────────────────────
// Klucz paczki chroni przed podwójnym wydrukiem: serwer z tym samym kluczem i tą samą pozycją zwraca istniejące
// zlecenie zamiast tworzyć drugie. Dlatego klucz jest ustalany raz dla konkretnej paczki (stanowisko + pozycje
// + sztuki) i używany przy każdej powtórce: automatycznym ponowieniu po błędzie sieci albo 5xx i przy „Ponów
// niewysłane”. Nowy klucz dostaje dopiero inna paczka (inne pozycje, sztuki albo stanowisko) i paczka z pozycjami,
// które serwer odesłał z powodem „za dużo danych” (limit bajtów na jedno żądanie).

/** Powód pozycji przy przekroczonym limicie danych jednego żądania (POWOD_ZA_DUZO_DANYCH w lib/druk/panel.ts; zgodność pilnuje test). */
export const POWOD_ZA_DUZO_DANYCH = 'Za dużo danych w jednym zleceniu. Zleć pozostałe pliki osobno.'
export const MSG_ZA_DUZY_PLIK = 'Plik jest za duży na jedno zlecenie druku.'
export const MSG_NIEPOTWIERDZONE = 'Brak potwierdzenia z serwera (połączenie przerwane). Kliknij „Ponów niewysłane”: powtórka nie wydrukuje drugi raz tego, co już doszło.'

export interface PaczkaDruku {
  klucz: string
  pozycje: PozycjaDrukuListy[]
}

export interface WynikPozycjiDruku {
  productId: string
  kindId: string
  stan: 'zlecone' | 'brak-pliku' | 'blad'
  jobId?: string
  powod?: string
}

/** Odpowiedź na jedno żądanie paczki, sprowadzona do trzech przypadków. */
export type OdpowiedzPaczki =
  /** błąd sieci, 5xx albo odpowiedź bez wyników: nie wiadomo, czy serwer zlecił druk */
  | { rodzaj: 'niepewna' }
  /** błąd całego żądania (4xx, `{ error }`): serwer niczego nie zlecił */
  | { rodzaj: 'blad'; error: string }
  | { rodzaj: 'wyniki'; wyniki: WynikPozycjiDruku[] }

/** Odpowiedź HTTP (status + treść JSON albo null, gdy nie dało się jej odczytać) → OdpowiedzPaczki. */
export function odpowiedzPaczki(status: number, json: unknown): OdpowiedzPaczki {
  const o = (typeof json === 'object' && json !== null ? json : {}) as { error?: unknown; wyniki?: unknown }
  if (status >= 500) return { rodzaj: 'niepewna' }
  if (status >= 400) return { rodzaj: 'blad', error: typeof o.error === 'string' && o.error ? o.error : `Nie udało się zlecić druku (${status}).` }
  if (status >= 200 && status < 300 && Array.isArray(o.wyniki)) return { rodzaj: 'wyniki', wyniki: o.wyniki as WynikPozycjiDruku[] }
  return { rodzaj: 'niepewna' }
}

/** Jedno żądanie paczki do POST /api/wydruki/pliki-produktow (przeglądarka); błąd sieci rzuca — wyslijPaczki traktuje to jak odpowiedź niepewną. */
export const wyslijPaczkeDo =
  (stanowisko: string) =>
  async (p: PaczkaDruku): Promise<OdpowiedzPaczki> => {
    const r = await fetch('/api/wydruki/pliki-produktow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ stanowisko, klucz: p.klucz, pozycje: p.pozycje }),
    })
    return odpowiedzPaczki(r.status, await r.json().catch(() => null))
  }

/** Podpis paczki: ta sama treść = ten sam klucz. Kolejność pozycji ma znaczenie (tak idą do serwera). */
export const podpisPaczki = (stanowisko: string, pozycje: readonly PozycjaDrukuListy[]) =>
  `${stanowisko}\u0000${pozycje.map((p) => `${p.productId}\u0001${p.kindId}\u0001${p.kopie}`).join('\u0000')}`

/**
 * Paczki planu z kluczami: klucz brany z pamięci (podpis paczki → klucz), a gdy paczki jeszcze nie było, losowany
 * i zapisywany. Pamięć żyje tyle, co okno druku (useRef), więc powtórka tej samej paczki w oknie ma ten sam klucz.
 */
export function paczkiZKluczami(stanowisko: string, paczki: readonly PozycjaDrukuListy[][], pamiec: Map<string, string>, nowyKlucz: () => string): PaczkaDruku[] {
  return paczki.map((pozycje) => {
    const podpis = podpisPaczki(stanowisko, pozycje)
    let klucz = pamiec.get(podpis)
    if (!klucz) {
      klucz = nowyKlucz()
      pamiec.set(podpis, klucz)
    }
    return { klucz, pozycje: [...pozycje] }
  })
}

export interface ZleconaPozycja extends PozycjaDrukuListy {
  jobId?: string
}

export interface BladPozycji {
  productId: string
  kindId: string
  powod: string
}

export interface WynikWysylki {
  zlecone: ZleconaPozycja[]
  bledy: BladPozycji[]
  /** paczki bez potwierdzenia (dwa razy błąd sieci albo 5xx), z niezmienionymi kluczami — do „Ponów niewysłane” */
  niepotwierdzone: PaczkaDruku[]
}

/**
 * Wysyła paczki po kolei. Błąd sieci albo 5xx = jedno automatyczne ponowienie z tym samym kluczem; drugi raz =
 * paczka trafia do `niepotwierdzone` (z tym samym kluczem). Błąd całego żądania (4xx) = każda pozycja paczki
 * z tym komunikatem. Pozycje z powodem „za dużo danych” idą w kolejnej paczce z nowym kluczem. Pierwsza z nich
 * w odpowiedzi, gdy przed nią w paczce nic nie przyjęto (plik sam przekracza limit) albo gdy dostaje ten powód drugi
 * raz, trafia do błędów — każda runda albo zleca, albo odrzuca co najmniej jedną pozycję, więc pętli nie ma
 * (dodatkowo twardy limit rund).
 */
export async function wyslijPaczki(paczki: readonly PaczkaDruku[], wyslij: (p: PaczkaDruku) => Promise<OdpowiedzPaczki>, nowyKlucz: () => string): Promise<WynikWysylki> {
  const wynik: WynikWysylki = { zlecone: [], bledy: [], niepotwierdzone: [] }
  const kolejka = [...paczki]
  const zaDuzoRazy = new Map<string, number>()
  const id = (p: { productId: string; kindId: string }) => `${p.productId}\u0000${p.kindId}`
  // twardy bezpiecznik: każda paczka „za dużo” zmniejsza pulę pozycji, więc więcej rund niż pozycji być nie może
  let limitRund = paczki.reduce((s, p) => s + p.pozycje.length, 0) + paczki.length
  while (kolejka.length) {
    const paczka = kolejka.shift()!
    if (limitRund-- <= 0) {
      paczka.pozycje.forEach((p) => wynik.bledy.push({ productId: p.productId, kindId: p.kindId, powod: MSG_ZA_DUZY_PLIK }))
      continue
    }
    let odp = await wyslijBezpiecznie(wyslij, paczka)
    if (odp.rodzaj === 'niepewna') odp = await wyslijBezpiecznie(wyslij, paczka)
    if (odp.rodzaj === 'niepewna') {
      wynik.niepotwierdzone.push(paczka)
      continue
    }
    if (odp.rodzaj === 'blad') {
      paczka.pozycje.forEach((p) => wynik.bledy.push({ productId: p.productId, kindId: p.kindId, powod: odp.error }))
      continue
    }
    const poId = new Map(odp.wyniki.map((w) => [id(w), w]))
    const doPonowienia: PozycjaDrukuListy[] = []
    let przyjetaWczesniej = false
    let pierwszaZaDuzo = false
    for (const p of paczka.pozycje) {
      const w = poId.get(id(p))
      if (w?.stan === 'zlecone') {
        przyjetaWczesniej = true
        wynik.zlecone.push({ ...p, ...(w.jobId ? { jobId: w.jobId } : {}) })
        continue
      }
      if (w?.stan === 'blad' && w.powod === POWOD_ZA_DUZO_DANYCH) {
        // serwer od pierwszej pozycji ponad limit odsyła ten powód wszystkim kolejnym bez sprawdzania rozmiaru,
        // więc liczy się tylko pierwsza taka pozycja w odpowiedzi; pozostałe wracają do kolejki bez liczenia
        if (!pierwszaZaDuzo) {
          pierwszaZaDuzo = true
          const razy = (zaDuzoRazy.get(id(p)) ?? 0) + 1
          zaDuzoRazy.set(id(p), razy)
          if (razy >= 2 || !przyjetaWczesniej) {
            wynik.bledy.push({ productId: p.productId, kindId: p.kindId, powod: MSG_ZA_DUZY_PLIK })
            continue
          }
        }
        doPonowienia.push(p)
        continue
      }
      wynik.bledy.push({ productId: p.productId, kindId: p.kindId, powod: w?.powod ?? (w?.stan === 'brak-pliku' ? 'brak pliku' : 'nie udało się zlecić druku') })
    }
    if (doPonowienia.length) kolejka.unshift({ klucz: nowyKlucz(), pozycje: doPonowienia })
  }
  return wynik
}

async function wyslijBezpiecznie(wyslij: (p: PaczkaDruku) => Promise<OdpowiedzPaczki>, paczka: PaczkaDruku): Promise<OdpowiedzPaczki> {
  try {
    return await wyslij(paczka)
  } catch {
    return { rodzaj: 'niepewna' }
  }
}

/** Wynik „Ponów niewysłane” dołożony do poprzedniego: zlecone i błędy się sumują, niepotwierdzone = z powtórki. */
export function polaczWyniki(poprzedni: WynikWysylki, powtorka: WynikWysylki): WynikWysylki {
  return { zlecone: [...poprzedni.zlecone, ...powtorka.zlecone], bledy: [...poprzedni.bledy, ...powtorka.bledy], niepotwierdzone: powtorka.niepotwierdzone }
}

// ── Daty na etykietach z szablonu w oknie „Drukuj pliki” ────────────────────────────────────────────────────────
// Plik wygenerowany z szablonu ma datę na etykiecie (`labelDate`): dd.mm.rrrr albo mm.rrrr (format rodzaju). Okno
// druku pokazuje wspólną datę przy rodzaju i ostrzega przed drukiem, gdy pozycje planu mają różne daty albo data
// minęła. Ostrzeżenie nie blokuje druku. „Dziś” w strefie Europe/Warsaw, jak `sprawdzDateEtykiety`
// (lib/produkty/pliki-druku-szablon.ts, tam funkcja serwera; tu kopia bez zależności, bo działa w przeglądarce).

const STREFA_DATY = 'Europe/Warsaw'

/** Dzisiejsza data w strefie magazynu jako rrrr-mm-dd. */
export function dzisWStrefieMagazynu(now: Date): string {
  const czesci = new Intl.DateTimeFormat('en-CA', { timeZone: STREFA_DATY, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const v = (t: string) => czesci.find((c) => c.type === t)?.value ?? ''
  return `${v('year')}-${v('month')}-${v('day')}`
}

/**
 * Ostatni dzień, w którym data z etykiety jest jeszcze ważna, jako rrrr-mm-dd: dd.mm.rrrr = ten dzień, mm.rrrr =
 * ostatni dzień miesiąca. Tekst w innym formacie albo nieprawdziwa data = null (taki plik nie dostaje ostrzeżenia
 * o minionej dacie).
 */
export function ostatniDzienDaty(tekst: string): string | null {
  const m = /^(?:(\d{2})\.)?(\d{2})\.(\d{4})$/.exec(tekst.trim())
  if (!m) return null
  const r = Number(m[3])
  const mies = Number(m[2])
  if (mies < 1 || mies > 12 || r < 1000) return null
  const dniWMies = new Date(Date.UTC(r, mies, 0)).getUTCDate()
  const d = m[1] === undefined ? dniWMies : Number(m[1])
  if (d < 1 || d > dniWMies) return null
  return `${m[3]}-${m[2]}-${String(d).padStart(2, '0')}`
}

export interface GrupaDaty {
  /** tekst daty z etykiety; null = plik bez daty (np. wgrany ręcznie PDF w rodzaju z szablonu) */
  data: string | null
  produktow: number
}

export interface DatyRodzaju {
  kindId: string
  /** daty od najwcześniejszej, plik bez daty na końcu */
  grupy: GrupaDaty[]
  /** jedna data dla wszystkich pozycji rodzaju (bez plików bez daty), inaczej null */
  wspolna: string | null
  /** produkty, których data na etykiecie tego rodzaju już minęła (kolejność pozycji) */
  minione: string[]
}

/**
 * Podsumowanie dat etykiet z szablonu dla pozycji druku: osobno dla każdego rodzaju z `rodzajeSzablonu` (kolejność
 * tej listy), tylko te pozycje, które są w `pozycje` (wybrane rodzaje, produkty z plikiem). Rodzaj bez pozycji
 * nie trafia do wyniku. `daty`: produkt → rodzaj → tekst daty z pliku.
 */
export function podsumowanieDat(
  pozycje: readonly { productId: string; kindId: string }[],
  daty: Readonly<Record<string, Readonly<Record<string, string>>>>,
  rodzajeSzablonu: readonly string[],
  now: Date,
): DatyRodzaju[] {
  const dzis = dzisWStrefieMagazynu(now)
  const wynik: DatyRodzaju[] = []
  for (const kindId of [...new Set(rodzajeSzablonu)]) {
    const produkty = [...new Set(pozycje.filter((p) => p.kindId === kindId).map((p) => p.productId))]
    if (!produkty.length) continue
    const liczba = new Map<string | null, number>()
    const minione: string[] = []
    for (const productId of produkty) {
      const data = daty[productId]?.[kindId]?.trim() || null
      liczba.set(data, (liczba.get(data) ?? 0) + 1)
      const koniec = data ? ostatniDzienDaty(data) : null
      if (koniec !== null && koniec < dzis) minione.push(productId)
    }
    const klucz = (d: string | null) => (d === null ? '￿' : (ostatniDzienDaty(d) ?? `￾${d}`))
    const grupy = [...liczba].map(([data, produktow]) => ({ data, produktow })).sort((a, b) => (klucz(a.data) < klucz(b.data) ? -1 : klucz(a.data) > klucz(b.data) ? 1 : 0))
    wynik.push({ kindId, grupy, wspolna: grupy.length === 1 ? grupy[0]!.data : null, minione })
  }
  return wynik
}

/** Czy podsumowanie wymaga ostrzeżenia przed drukiem: różne daty w rodzaju albo data, która minęła. */
export const ostrzezenieDat = (d: DatyRodzaju): boolean => d.grupy.length > 1 || d.minione.length > 0
