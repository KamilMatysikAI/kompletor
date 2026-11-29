// Odświeżanie liczników menu w otwartej karcie panelu. Layout Next (`app/(panel)/layout.tsx`) liczy menu
// tylko przy pełnym wczytaniu strony i przy akcji serwera w tej samej karcie; przy nawigacji w kliencie, zmianie z innej
// karty, stanowiska pakowania, workera (import zamówień, statusy z kanałów i od kurierów) albo innej osoby menu stało
// na stanie z rana. Ten sterownik decyduje, KIEDY karta pyta GET /api/panel/menu (samo menu z licznikami, bez listy):
//  - co `coMs` (60 s), tylko gdy karta jest widoczna; karta ukryta nie pyta wcale;
//  - po powrocie do karty (widoczność, fokus okna) i po nawigacji, najwyżej raz na `minOdstepMs` (5 s);
//  - gdy inna karta tej firmy zgłosi zmianę (akcja serwera tam dała menu o INNEJ treści niż poprzednie, `czyRozglosic`):
//    od razu, ale nie częściej niż co `odstepZmianyMs` (2,5 s); seria zmian w tym odstępie = jedno zaległe ponowienie
//    po jego upływie (ekrany z `router.refresh()` w pętli nie mogą sterować zapytaniami innych kart);
//  - jedno zapytanie naraz; świeże menu z layoutu (akcja serwera w tej karcie) przerywa zapytanie w locie, żeby starszy
//    wynik go nie nadpisał. Błąd sieci i 5xx = ostatni znany stan, bez komunikatu;
//  - odmowa (401 wylogowanie/wygasła sesja, 403 hasło startowe, 404 bez podglądu) i odpowiedź innej firmy (przełączenie
//    firmy w drugiej karcie) kończą odpytywanie w tej karcie (`ocenOdpowiedz`); przy 401 hook
//    raz odświeża stronę, a layout sam odsyła na /logowanie.
// Czysty moduł (bez DOM i Reacta): zegar, widoczność i zapytanie podaje hook `app/(panel)/_komponenty/menu-na-biezaco.ts`.
import type { SekcjaMenu } from './nawigacja'

export const ODSWIEZANIE_MENU = { coMs: 60_000, minOdstepMs: 5_000, odstepZmianyMs: 2_500 } as const

/** Kanał BroadcastChannel, którym karta po świeżym menu z serwera mówi pozostałym kartom tej firmy: „coś się zmieniło”. */
export const KANAL_MENU = 'kompletor:menu-liczniki'

export type PowodOdswiezenia = 'interwal' | 'widocznosc' | 'nawigacja' | 'zmiana'

export interface Odswiezacz {
  zadaj(powod: PowodOdswiezenia): void
  /** Menu przyszło świeże z serwera (render layoutu): liczy się jak odświeżenie, zapytanie w locie przerwane. */
  swiezeZSerwera(): void
  zatrzymaj(): void
}

/** Zaplanowanie wywołania po `ms`; zwraca funkcję odwołania. Domyślnie setTimeout (test podstawia własny zegar). */
export type Zaplanuj = (fn: () => void, ms: number) => () => void

const zaplanujTimeout: Zaplanuj = (fn, ms) => {
  const t = setTimeout(fn, ms)
  return () => clearTimeout(t)
}

export function utworzOdswiezacz(o: {
  pobierz: (sygnal: AbortSignal) => Promise<void>
  teraz: () => number
  widoczna: () => boolean
  minOdstepMs?: number
  odstepZmianyMs?: number
  zaplanuj?: Zaplanuj
}): Odswiezacz {
  const minOdstep = o.minOdstepMs ?? ODSWIEZANIE_MENU.minOdstepMs
  const odstepZmiany = o.odstepZmianyMs ?? ODSWIEZANIE_MENU.odstepZmianyMs
  const zaplanuj = o.zaplanuj ?? zaplanujTimeout
  let ostatnio = Number.NEGATIVE_INFINITY
  let wLocie: AbortController | null = null
  let ponow = false
  let zalegle = false
  let zatrzymany = false
  // jedno zaległe ponowienie po „zmianie” w odstępie; kolejne zmiany w tym czasie się w nim mieszczą
  let odwolajZalegle: (() => void) | null = null
  const anulujZalegle = () => {
    odwolajZalegle?.()
    odwolajZalegle = null
  }

  const uruchom = () => {
    anulujZalegle()
    const ac = new AbortController()
    wLocie = ac
    ostatnio = o.teraz()
    zalegle = false
    const koniec = () => {
      if (wLocie !== ac) return
      wLocie = null
      if (ponow && !zatrzymany) {
        ponow = false
        zadaj('zmiana')
      }
    }
    o.pobierz(ac.signal).then(koniec, koniec)
  }

  function zadaj(powod: PowodOdswiezenia): void {
    if (zatrzymany) return
    if (!o.widoczna()) {
      // ukryta karta nie pyta; po powrocie pyta od razu, bez czekania na odstęp
      zalegle = true
      return
    }
    if (wLocie) {
      if (powod === 'zmiana') ponow = true
      return
    }
    const minelo = o.teraz() - ostatnio
    if (powod === 'zmiana') {
      if (!zalegle && minelo < odstepZmiany) {
        odwolajZalegle ??= zaplanuj(() => {
          odwolajZalegle = null
          zadaj('zmiana')
        }, odstepZmiany - minelo)
        return
      }
    } else if (!zalegle && minelo < minOdstep) return
    uruchom()
  }

  return {
    zadaj,
    swiezeZSerwera() {
      anulujZalegle()
      wLocie?.abort()
      wLocie = null
      ponow = false
      zalegle = false
      ostatnio = o.teraz()
    },
    zatrzymaj() {
      zatrzymany = true
      anulujZalegle()
      wLocie?.abort()
      wLocie = null
    },
  }
}

/** Menu z odpowiedzi trasy albo null: inna firma niż karta (zmiana firmy w drugiej karcie), błąd, zły kształt. */
export function menuZOdpowiedzi(j: unknown, firma: string): SekcjaMenu[] | null {
  if (!j || typeof j !== 'object') return null
  const { firma: f, menu } = j as { firma?: unknown; menu?: unknown }
  if (f !== firma || !Array.isArray(menu)) return null
  const dobre = menu.every((s: unknown) => !!s && typeof s === 'object' && typeof (s as SekcjaMenu).sekcja === 'string' && Array.isArray((s as SekcjaMenu).pozycje))
  return dobre ? (menu as SekcjaMenu[]) : null
}

/**
 * Czy karta ma powiedzieć innym kartom „zmiana” po nowym menu z layoutu. Liczy się TREŚĆ menu,
 * nie tożsamość propsa: każde `router.refresh()` daje nową tablicę, także gdy liczniki stoją (ekrany odświeżające się
 * w pętli co 3–5 s). Pierwsze menu karty (`poprzedni === null`) niczego nie rozgłasza.
 */
export function czyRozglosic(poprzedni: string | null, menu: SekcjaMenu[]): { rozglos: boolean; klucz: string } {
  const klucz = kluczMenu(menu)
  return { rozglos: poprzedni !== null && poprzedni !== klucz, klucz }
}

/** Treść menu jako napis do porównań (etykiety, adresy, liczniki, kolejność). */
export function kluczMenu(menu: SekcjaMenu[]): string {
  return JSON.stringify(menu)
}

export type OcenaOdpowiedzi =
  | { typ: 'menu'; menu: SekcjaMenu[] }
  /** koniec odpytywania w tej karcie; `odswiezStrone` przy 401: layout odeśle na /logowanie */
  | { typ: 'stop'; odswiezStrone: boolean }
  /** zostaje ostatni znany stan, odpytywanie trwa (5xx, 503 przy awarii liczników, zły kształt) */
  | { typ: 'zostaw' }

/**
 * Co karta robi z odpowiedzią trasy: 401/403/404 = odmowa, koniec pytania (przy 401 raz
 * odświeżenie strony); inna firma niż karta (przełączenie w drugiej karcie) = koniec pytania bez podmiany; poprawne
 * menu tej firmy = podmiana; reszta (5xx, 503 „liczniki niedostępne”, śmieci) = ostatni stan i pytamy dalej.
 */
export function ocenOdpowiedz(status: number, j: unknown, firma: string): OcenaOdpowiedzi {
  if (status === 401) return { typ: 'stop', odswiezStrone: true }
  if (status === 403 || status === 404) return { typ: 'stop', odswiezStrone: false }
  if (status < 200 || status >= 300) return { typ: 'zostaw' }
  const f = j && typeof j === 'object' ? (j as { firma?: unknown }).firma : undefined
  if (typeof f === 'string' && f !== firma) return { typ: 'stop', odswiezStrone: false }
  const menu = menuZOdpowiedzi(j, firma)
  return menu ? { typ: 'menu', menu } : { typ: 'zostaw' }
}
