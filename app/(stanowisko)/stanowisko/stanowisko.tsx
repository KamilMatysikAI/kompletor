'use client'
// Stanowisko pakowania („na sucho” w cieniu, naprawdę na koncie w PRACY) — część w przeglądarce: pole skanu, sesja zamówień, okno pakowania
// (układ jak asystent pakowania BL). Produkty nie mają kodów — pozycje potwierdzane dotykiem.
import { zdjecieUrl } from '@/lib/produkty/zdjecia-url'
import { useCallback, useEffect, useRef, useState } from 'react'
import { krokCzytnika, poEsc, poleTekstowe, PUSTY_BUFOR, type BuforCzytnika } from '@/lib/stanowisko/czytnik'
import { GABARYTY, gabarytyDla, ocenaGabarytu, type Gabaryt } from '@/lib/stanowisko/gabaryty'
import { komunikatPrzelaczenia, nastepneWSesji, pasekInnegoZamowienia, pasekPominietych, poBrakuWPracy, poCofnieciuWPracy, podsumowanieSesji, poPrzelaczeniu, poZapisie, poZmianieWTrakcie, type PozycjaSesji } from '@/lib/stanowisko/sesja'
import type { UstawieniaStanowiska } from '@/lib/stanowisko/ustawienia'
import {
  dolozDoPaczki,
  otworzZListy,
  podgladZamowienia,
  przejmijZamowienie,
  skanujKarte,
  towarUzupelnionyNaStanowisku,
  usunBrak,
  wynikTowaruUzupelnionego,
  zapiszBrak,
  zapiszWynik,
  type WynikAkcji,
  type WynikTowaruStanowiska,
  type ZamowienieEkranu,
} from './akcje'
import { StanDrukarek } from '@/app/(panel)/_komponenty/stan-drukarek'
import { NadaniePrzesylki, zapamietaneStanowisko } from '@/app/(panel)/_komponenty/nadanie-przesylki'
import { ogloszPrzeliczeniePrzesylki } from '@/app/(panel)/_komponenty/przeliczenie-przesylki-zdarzenie'
import { useStanowiskaDruku } from '@/app/(panel)/_komponenty/druk'
import { etykietaOdbioruPoSpakowaniu, nadajPoSpakowaniuAkcja, stanNadania, type StanNadania } from '@/app/(panel)/zamowienia/[id]/akcje-przesylka'
import { PrzyciskiRegulStanowiska } from './przyciski-regul'
import { opcjeTekst } from '@/lib/zamowienia/opcje-pozycji'
import { limityPakowania, odtworzIlosci, PUSTY_POSTEP, zmienioneIlosci, type PostepPakowania } from '@/lib/stanowisko/postep'
import { kluczOperacji, pamietajProbe, probaZKarty, sprawdzPolaczenie, stanZapisu, type ProbaZapisu, type StanZapisu } from './polaczenie'
import { DrukPaczki } from './druk-paczki'
import { tekstDlaPakujacego } from '@/lib/zamowienia/ponowna-wysylka-widok'

type Ton = 'ok' | 'info' | 'blad' | 'czerwona'
interface Pasek {
  /** zamówienie pakowane przez inną osobę, które ta osoba może przejąć (przycisk przy komunikacie). */
  przejmij?: PozycjaSesji
  tekst: string
  ton: Ton
}

type Brak = { fixId: string; ilosc: number }

type Akcja =
  | { typ: 'ilosc'; klucz: string; przed: number }
  | { typ: 'wszystko'; przed: Record<string, number> }
  | { typ: 'brak'; klucz: string; przed: Brak | null; po: Brak }
  | { typ: 'jednak'; klucz: string; przed: Brak }

type Dialog = { klucz: string; etap: 'wybor' | 'ilosc'; ilosc: number } | { etap: 'nie_spakowano' } | { etap: 'wyczysc' }

interface Okno {
  z: ZamowienieEkranu
  drillId: string
  zebrane: Record<string, number>
  potwierdzone?: PostepPakowania
  braki: Record<string, Brak>
  historia: Akcja[]
  uwagiOk: boolean
  krok: 'pozycje' | 'gabaryt' | 'zapisane' | 'podsumowanie'
  dialog: Dialog | null
  pasek: Pasek | null
  zapisano: string | null
  zajety: boolean
  /** gabaryt wybrany przy „Spakowane” — przycisk „Utwórz przesyłkę” na ekranie zapisu bierze go od razu. */
  gabaryt?: Gabaryt | null
  stanNadania?: StanNadania
  spakowane?: boolean
  drukBlokada?: boolean
  /** 19.11.2026: okno otwarte ponownie dla już spakowanego zamówienia: sam podgląd, bez zapisu. */
  podglad?: boolean
  /** 02.12.2026: podgląd zamówienia zablokowanego („NIE PAKUJ”, uwaga) klikniętego na liście: pozycje i powód, bez pakowania i nadania. */
  zablokowane?: boolean
  /** „Towar uzupełniony”: sprawdzanie stanu w toku i ostatni wynik pokazany w ramce „Brakuje, nie pakuj”. */
  sprawdzam?: boolean
  towar?: Pasek | null
  /** 02.12.2026: zamówienie zmienione po wydruku karty albo skan starszej karty: stały bursztynowy pasek, a pozycje z `pozycje` (orderLineId) trzeba odhaczyć osobno. */
  ostrzezenie?: OstrzezenieOkna | null
}

type OstrzezenieOkna = NonNullable<Extract<WynikAkcji, { typ: 'ok' }>['cwiczenie']['ostrzezenie']>

/** Pozycja inna niż na kartce (doszła, inna ilość albo produkt): nie zalicza jej „Wszystko w koszyku”. */
const zmienionaPoWydruku = (o: Pick<Okno, 'ostrzezenie'>, p: { orderLineId: string }) => Boolean(o.ostrzezenie?.pozycje.includes(p.orderLineId))

/** Stanowisko czeka na wynik „Towar uzupełniony” (odczyt wFirmy w workerze) najwyżej tyle, pytając co `TOWAR_CO_MS`. */
const TOWAR_NAJDLUZEJ_MS = 5 * 60_000
const TOWAR_CO_MS = 2500

/** Potwierdzenie zapisu po przejściu do następnego zamówienia: ok. 2 s, z możliwością zostania przy poprzednim. */
const POTWIERDZENIE_MS = 2000

const ilosc = (n: number, j: 'szt' | 'g') => (j === 'g' ? `${n} g` : `${n} szt.`)

/** Tryb konta raz przy zamówieniu: pakowanie próbne (konto „Tylko podgląd”) dostaje plakietkę, zwykłe — nic. */
function Plakietka({ tryb }: { tryb: 'CIEN' | 'PRACA' }) {
  return tryb === 'CIEN' ? <span className="st-tag sucho">PRÓBNE</span> : null
}

/** Następne zamówienie z kolejki pakowania (pusty stan stanowiska). */
export interface NastepneDoSpakowania {
  id: string
  numer: string
  przewoznik: string
  tryb: 'CIEN' | 'PRACA'
  koszyk: string | null
  pozycji: number
}

function Miniatura({ zdjecie, zdjecieOferty }: { zdjecie?: string | null; zdjecieOferty?: string }) {
  // główne zdjęcie produktu, bez niego zdjęcie z oferty kanału; bez obu zaślepka „brak” w stałym miejscu
  const [blad, setBlad] = useState<string>()
  if (zdjecie) return <img className="st-thumb" src={zdjecieUrl(zdjecie, 'm')} alt="" width={96} height={96} loading="lazy" />
  if (zdjecieOferty && zdjecieOferty !== blad)
    return <img className="st-thumb" src={zdjecieOferty} referrerPolicy="no-referrer" alt="" width={96} height={96} loading="lazy" onError={() => setBlad(zdjecieOferty)} />
  return (
    <span className="st-thumb" aria-hidden="true">
      brak
    </span>
  )
}

/**
 * `onZamknijNakladke` = stanowisko w oknie nad kolejką pakowania: bez pola skanu, pierwsze zamówienie
 * otwiera się samo, a X zamyka całość. Bez niego: samodzielna strona /stanowisko.
 */
export function Stanowisko({
  sesjaStart,
  ustawienia,
  kto,
  firma,
  onZamknijNakladke,
  nastepne = [],
  przykladKodu = 'SD48213/1',
}: {
  sesjaStart: PozycjaSesji[]
  ustawienia: UstawieniaStanowiska
  kto: string
  firma: string
  onZamknijNakladke?: () => void
  /** Samodzielne stanowisko: kilka pierwszych zamówień z kolejki do kliknięcia, gdy nie ma czytnika. */
  nastepne?: NastepneDoSpakowania[]
  /** Przykład kodu karty w polu skanu, z przedrostka konta firmy („SH48083/1”). */
  przykladKodu?: string
}) {
  const wNakladce = onZamknijNakladke !== undefined
  const [sesja, setSesja] = useState<PozycjaSesji[]>(sesjaStart)
  const [pasek, setPasek] = useState<Pasek | null>(null)
  const [okno, setOkno] = useState<Okno | null>(null)
  const [skan, setSkan] = useState('')
  const [zajety, setZajety] = useState(false)
  const [odliczanie, setOdliczanie] = useState<number | null>(null)
  const [brakPolaczenia, setBrakPolaczenia] = useState(false)
  const [sprawdzamPolaczenie, setSprawdzamPolaczenie] = useState(false)
  const [doSprawdzenia, setDoSprawdzenia] = useState<string | null>(null)
  const offline = useRef(false)
  const proba = useRef<ProbaZapisu | null>(null)
  const sprawdzamPolaczenieTeraz = useRef(false)
  const zapamietaj = useCallback((p: ProbaZapisu | null) => {
    proba.current = p
    pamietajProbe(p)
  }, [])
  const przerwane = useCallback(() => {
    offline.current = true
    setBrakPolaczenia(true)
    setOdliczanie(null)
  }, [])
  const zacznij = (p: ProbaZapisu) => {
    if (offline.current || proba.current) return false
    zapamietaj(p)
    return true
  }
  const stanowiskaDruku = useStanowiskaDruku()
  // 19.11.2026: pasek na dole ekranu ze stanem etykiety ostatnich paczek (niezależny od okna pakowania)
  const [etykiety, setEtykiety] = useState<{ id: string; numer: string; stan: 'trwa' | 'ok' | 'blad'; tekst: string }[]>([])
  const ustawEtykiete = useCallback((id: string, numer: string, stan: 'trwa' | 'ok' | 'blad', tekst: string) => {
    setEtykiety((l) => [...l.filter((e) => e.id !== id), { id, numer, stan, tekst }].slice(-4))
    if (stan === 'ok') setTimeout(() => setEtykiety((l) => l.filter((e) => !(e.id === id && e.stan === 'ok'))), 12000)
  }, [])
  /** Przejście do następnego zamówienia po zapisie: tekst potwierdzenia i okno, do którego można wrócić. */
  const [przejscie, setPrzejscie] = useState<{ tekst: string; poprzednie: Okno } | null>(null)
  const pole = useRef<HTMLInputElement>(null)
  const przejscieTeraz = useRef(przejscie)
  useEffect(() => {
    przejscieTeraz.current = przejscie
  }, [przejscie])
  const naglowekOkna = useRef<HTMLButtonElement>(null)
  // generacja otwierania: Esc, X, usunięcie z listy albo wybór innego zamówienia porzucają odpowiedź serwera w locie
  const generacja = useRef(0)
  const sesjaTeraz = useRef(sesja)
  useEffect(() => {
    sesjaTeraz.current = sesja
  }, [sesja])

  const doPola = useCallback(() => setTimeout(() => pole.current?.focus(), 0), [])

  // sesja w adresie (?z=…): odświeżenie strony nie gubi listy; kontrakt z kolejką pakowania
  useEffect(() => {
    const ids = sesja.map((s) => s.id).join(',')
    const url = new URL(window.location.href)
    if (ids) url.searchParams.set(wNakladce ? 'pakuj' : 'z', ids)
    else url.searchParams.delete(wNakladce ? 'pakuj' : 'z')
    window.history.replaceState(window.history.state, '', url)
  }, [sesja, wNakladce])

  const dodajDoSesji = useCallback((p: PozycjaSesji) => {
    setSesja((s) => (s.some((x) => x.id === p.id) ? s.map((x) => (x.id === p.id ? { ...x, ...p, stan: x.stan === 'spakowane' ? x.stan : p.stan } : x)) : [...s, p]))
  }, [])

  const otworzOkno = useCallback(
    (w: Extract<WynikAkcji, { typ: 'ok' }>, printId: string | null, pojedynczy = false, pasek: Pasek | null = null) => {
      const braki: Record<string, Brak> = {}
      for (const b of w.cwiczenie.braki) braki[b.klucz] = { fixId: b.fixId, ilosc: b.ilosc }
      dodajDoSesji({ id: w.zamowienie.id, numer: w.zamowienie.numer, tryb: w.zamowienie.tryb, printId, stan: 'czeka', komunikat: null, czerwona: false, przejecie: undefined, ...(pojedynczy ? { pojedynczy } : {}) })
      setOdliczanie(null)
      setPrzejscie(null)
      const potwierdzone = w.cwiczenie.postep ?? PUSTY_POSTEP
      const zebrane = odtworzIlosci(potwierdzone, limityPakowania(w.zamowienie.pozycje, braki))
      const zmienione = zmienioneIlosci(potwierdzone.zebrane, zebrane)
      setDoSprawdzenia(zmienione.length ? 'Ilość do zebrania zmieniła się. Sprawdź zawartość paczki przy pozycjach bez potwierdzenia.' : null)
      setOkno({ z: w.zamowienie, drillId: w.cwiczenie.drillId, zebrane, potwierdzone, braki, historia: [], uwagiOk: false, krok: 'pozycje', dialog: null, pasek, zapisano: null, zajety: false, ostrzezenie: w.cwiczenie.ostrzezenie ?? null })
    },
    [dodajDoSesji],
  )

  const pokazBlokade = useCallback(
    (w: Extract<WynikAkcji, { typ: 'blokada' }>) => {
      if (w.zamowienie) {
        dodajDoSesji({
          id: w.zamowienie.id,
          numer: w.zamowienie.numer,
          tryb: w.zamowienie.tryb,
          printId: null,
          stan: w.blokada.rodzaj === 'spakowane' ? 'spakowane' : 'blokada',
          komunikat: w.blokada.komunikat,
          czerwona: w.blokada.czerwona,
          przejecie: w.blokada.przejecie,
        })
      }
      // „pakuje je inna osoba” z prawem przejęcia: przycisk „Przejmij zamówienie” przy komunikacie
      const przejmij: PozycjaSesji | undefined =
        w.zamowienie && w.blokada.przejecie
          ? { id: w.zamowienie.id, numer: w.zamowienie.numer, tryb: w.zamowienie.tryb, printId: null, stan: 'blokada', komunikat: w.blokada.komunikat, czerwona: false, przejecie: w.blokada.przejecie }
          : undefined
      const pk: Pasek = { tekst: w.blokada.komunikat, ton: w.blokada.czerwona ? 'czerwona' : 'blad', ...(przejmij ? { przejmij } : {}) }
      return pk
    },
    [dodajDoSesji],
  )

  // ─── skan w polu (okno zamknięte) ───
  async function wyslijSkan(e?: React.FormEvent) {
    e?.preventDefault()
    const t = skan.trim()
    if (zajety || offline.current) return
    if (!t) {
      setPasek({ tekst: `Zeskanuj albo wpisz kod z karty zamówienia (np. ${przykladKodu}) lub z koszyka.`, ton: 'blad' })
      doPola()
      return
    }
    setZajety(true)
    try {
      const w = await skanujKarte(t, false)
      setSkan('')
      if (w.typ === 'koszyk') {
        setPasek({ tekst: w.tekst, ton: w.ton })
        doPola()
      } else if (w.typ === 'ok') {
        setPasek({ tekst: `${w.zamowienie.numer}: otwarte do pakowania.`, ton: 'ok' })
        otworzOkno(w, null, true)
      } else if (w.typ === 'blokada') {
        setPasek(pokazBlokade(w))
        doPola()
      }
    } catch {
      przerwane()
      setSkan('')
      doPola()
    } finally {
      setZajety(false)
    }
  }

  // ─── skan w trakcie pakowania: czytnik „pisze” szybko i kończy Enterem — dokłada zamówienie do sesji ───
  const bufor = useRef<BuforCzytnika>(PUSTY_BUFOR)
  const oknoOtwarte = okno !== null
  useEffect(() => {
    if (!oknoOtwarte) return
    const onKey = (e: KeyboardEvent) => {
      // fokus na checkboksie „Przeczytane i zrobione” albo przycisku nie blokuje czytnika — tylko pola tekstowe
      const el = e.target
      const cel = el instanceof HTMLInputElement ? { tagName: 'INPUT', type: el.type } : el instanceof HTMLElement ? { tagName: el.tagName } : null
      const k = krokCzytnika(bufor.current, { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, teraz: performance.now(), wPoluTekstowym: poleTekstowe(cel) })
      bufor.current = k.bufor
      if (k.skan !== null) {
        e.preventDefault()
        void skanWTrakcie(k.skan)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // skanWTrakcie czyta tylko setterami — bez zależności
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oknoOtwarte])

  // numer ostatniego skanu w trakcie; przełączenie bierze tylko odpowiedź na najnowszy skan
  const skanNr = useRef(0)
  // po przełączeniu komunikat ma być widać: okno przewinięte przy poprzednim zamówieniu (390 px) wraca do paska
  const doPaska = useRef(false)
  const pasekOkna = okno?.pasek ?? null
  useEffect(() => {
    if (!doPaska.current || !pasekOkna) return
    doPaska.current = false
    document.querySelector('.st-okno .st-okno-tresc .st-pasek')?.scrollIntoView({ block: 'nearest' })
  }, [pasekOkna])

  /** Przełączenie okna na inne zamówienie (skan jego karty albo koszyka): odłożone zostaje niespakowane na liście. */
  function przelacz(w: Extract<WynikAkcji, { typ: 'ok' }>, printId: string | null) {
    const otwarte = oknoTeraz.current
    // 02.12.2026 (A-531): podgląd (spakowane, zablokowane) niczego nie edytuje — przełączenie jak otwarcie przy pustym
    // stanowisku, bez paska o „niezapisanych” odhaczeniach; to samo zamówienie, teraz już do pakowania, otwiera się normalnie
    const o = otwarte?.podglad ? null : otwarte
    if (o?.z.id === w.zamowienie.id) {
      ustawPasekOkna({ tekst: `${w.zamowienie.numer}: to zamówienie jest już otwarte.`, ton: 'info' })
      return
    }
    generacja.current++
    const nowa: PozycjaSesji = { id: w.zamowienie.id, numer: w.zamowienie.numer, tryb: w.zamowienie.tryb, printId, stan: 'czeka', komunikat: null, czerwona: false }
    // przy podglądzie zeskanowane staje na liście przed nim (jak przy zwykłym przełączeniu); ten sam = wpis bez przenoszenia
    const odlozone = otwarte && otwarte.z.id !== w.zamowienie.id ? otwarte.z.id : null
    setSesja((s) => (odlozone ? poPrzelaczeniu(s, odlozone, nowa) : s))
    const tekst = komunikatPrzelaczenia(
      w.zamowienie.numer,
      o
        ? {
            numer: o.z.numer,
            zapisane: o.krok === 'zapisane' || o.krok === 'podsumowanie',
            odhaczone: Object.values(o.zebrane).some((n) => n > 0),
            braki: Object.keys(o.braki).length > 0,
          }
        : null,
    )
    doPaska.current = true
    otworzOkno(w, printId, false, { tekst, ton: o && o.krok !== 'zapisane' && o.krok !== 'podsumowanie' ? 'info' : 'ok' })
  }

  async function skanWTrakcie(t: string) {
    if (offline.current) return
    const nr = ++skanNr.current
    const g = generacja.current
    // odpowiedź na starszy skan albo okno zamknięte / zmienione w międzyczasie: bez przełączania
    const nieaktualne = () => nr !== skanNr.current || g !== generacja.current
    try {
      const o = oknoTeraz.current
      if (o?.drukBlokada) {
        ustawPasekOkna({ tekst: 'Sprawdź etykietę przy zamkniętej paczce przed skanowaniem następnego zamówienia.', ton: 'blad' })
        return
      }
      if (o?.podglad) return await skanPrzyPodgladzie(t, o.z, nieaktualne)
      // „zajety” poza podglądem = zapis „Spakowano” / „Nie spakowano” w toku
      if (o?.zajety) {
        ustawPasekOkna({ tekst: 'Chwila, zapisuję bieżące zamówienie. Zeskanuj jeszcze raz za moment.', ton: 'blad' })
        return
      }
      if (proba.current) return
      const w = await skanujKarte(t, true, o?.z.id ?? null)
      if (w.typ === 'koszyk') {
        // koszyk przypisany bieżącemu zamówieniu — widać go w nagłówku okna
        const { koszyk, orderId } = w
        if (koszyk && orderId) setOkno((o) => (o && o.z.id === orderId ? { ...o, z: { ...o.z, koszyk }, pasek: { tekst: w.tekst, ton: w.ton } } : o))
        else ustawPasekOkna({ tekst: w.tekst, ton: w.ton })
      } else if (w.typ === 'ok') {
        // koszyk innego zamówienia — przełączenie na zamówienie z koszyka (otwarte zostaje w swoim koszyku)
        if (!nieaktualne()) przelacz(w, null)
      } else if (w.typ === 'do_sesji') {
        // karta innego zamówienia przełącza okno; ta sama karta nic nie zmienia
        if (oknoTeraz.current?.z.id === w.zamowienie.id) {
          ustawPasekOkna({ tekst: `${w.zamowienie.numer}: to zamówienie jest już otwarte.`, ton: 'info' })
          return
        }
        const otw = await otworzZListy(w.zamowienie.id, w.printId)
        if (nieaktualne()) return
        if (otw.typ === 'ok') przelacz(otw, w.printId)
        else if (otw.typ === 'blokada') ustawPasekOkna(pasekDlaOkna(pokazBlokade(otw), otw.zamowienie?.id))
      } else if (w.typ === 'blokada') {
        ustawPasekOkna(pasekDlaOkna(pokazBlokade(w), w.zamowienie?.id))
      }
    } catch {
      przerwane()
    }
  }

  /**
   * 02.12.2026 (A-531): skan przy otwartym podglądzie (spakowane albo zablokowane, `zajety` na stałe) działa jak skan przy
   * pustym stanowisku: karta i koszyk idą bez bieżącego zamówienia (koszyk nie trafia do zamówienia z podglądu, tylko
   * otwiera swoje), otwiera się zeskanowane zamówienie albo podgląd jego blokady. Ta sama karta = informacja, bez zmian.
   */
  async function skanPrzyPodgladzie(t: string, z: ZamowienieEkranu, nieaktualne: () => boolean) {
    const w = await skanujKarte(t, false)
    if (nieaktualne()) return
    if (w.typ === 'koszyk') ustawPasekOkna({ tekst: w.tekst, ton: w.ton })
    else if (w.typ === 'ok') przelacz(w, null)
    else if (w.typ === 'blokada') {
      const pk = pokazBlokade(w)
      if (!w.zamowienie) ustawPasekOkna(pk)
      else if (w.zamowienie.id === z.id) ustawPasekOkna({ tekst: `${z.numer}: to zamówienie jest już otwarte (podgląd).`, ton: 'info' })
      else {
        const p: PozycjaSesji = { id: w.zamowienie.id, numer: w.zamowienie.numer, tryb: w.zamowienie.tryb, printId: null, stan: w.blokada.rodzaj === 'spakowane' ? 'spakowane' : 'blokada', komunikat: w.blokada.komunikat, czerwona: w.blokada.czerwona, przejecie: w.blokada.przejecie }
        const g = ++generacja.current
        if (w.blokada.rodzaj === 'spakowane') await pokazSpakowane(p)
        else await pokazZablokowane(p, pk, g)
      }
    }
  }

  const ustawPasekOkna = (p: Pasek | null) => setOkno((o) => (o ? { ...o, pasek: p } : o))

  /**
   * 02.12.2026: komunikat o INNYM zamówieniu (skan jego karty, przejęcie, nieudany podgląd) nad otwartym oknem mówi wprost,
   * że otwarte zostaje i że go nie dotyczy; ton bursztynowy zamiast czerwonego. Komunikat o samym otwartym bez zmian.
   */
  const pasekDlaOkna = (pk: Pasek, idZamowienia: string | undefined): Pasek => {
    const o = oknoTeraz.current
    return o && idZamowienia && o.z.id !== idZamowienia ? { ...pk, ton: 'blad', tekst: pasekInnegoZamowienia(pk.tekst, o.z.numer) } : pk
  }

  async function otworzZSesji(p: PozycjaSesji) {
    if (offline.current || proba.current) return
    if (okno?.z.id === p.id) return
    // podgląd spakowanego (19.11.2026) niczego nie edytuje, więc nie blokuje przejścia do kolejnego zamówienia
    if (okno && !okno.podglad && okno.krok !== 'zapisane' && okno.krok !== 'podsumowanie' && (Object.keys(okno.zebrane).length || okno.historia.length)) {
      ustawPasekOkna({ tekst: 'Najpierw zapisz bieżące zamówienie („Spakowano” albo „Nie spakowano”) albo zamknij okno ✕.', ton: 'blad' })
      return
    }
    const g = ++generacja.current
    try {
      const w = await otworzZListy(p.id, p.printId)
      if (g !== generacja.current) return
      if (w.typ === 'ok') otworzOkno(w, p.printId)
      else if (w.typ === 'blokada') {
        const pk = pokazBlokade(w)
        // 02.12.2026: zablokowane zamówienie kliknięte na liście otwiera się w podglądzie (pozycje i powód), bez pakowania
        if (w.zamowienie && w.blokada.rodzaj === 'spakowane') await pokazSpakowane(p)
        else if (w.zamowienie) await pokazZablokowane(p, pk, g)
        else if (okno) ustawPasekOkna(pk)
        else setPasek(pk)
      }
    } catch {
      if (g === generacja.current) setPasek({ tekst: 'Brak połączenia z serwerem — spróbuj jeszcze raz.', ton: 'blad' })
    }
  }

  // ─── przejęcie zamówienia, które pakuje inna osoba (pytanie „Przejąć?”, potem otwarcie okna) ───
  const [pytanie, setPytanie] = useState<PozycjaSesji | null>(null)
  const [przejmuje, setPrzejmuje] = useState(false)

  function zapytajOPrzejecie(p: PozycjaSesji) {
    if (okno && !okno.podglad && okno.krok !== 'zapisane' && okno.krok !== 'podsumowanie' && (Object.keys(okno.zebrane).length || okno.historia.length)) {
      ustawPasekOkna({ tekst: 'Najpierw zapisz bieżące zamówienie („Spakowano” albo „Nie spakowano”) albo zamknij okno ✕.', ton: 'blad' })
      return
    }
    if (p.przejecie) setPytanie(p)
  }

  async function przejmij(p: PozycjaSesji) {
    if (!p.przejecie || przejmuje || offline.current || proba.current) return
    const g = ++generacja.current
    const wSesji = sesjaTeraz.current.find((x) => x.id === p.id)
    const printId = wSesji?.printId ?? p.printId
    setPrzejmuje(true)
    try {
      const w = await przejmijZamowienie(p.id, printId, p.przejecie.drillId)
      if (g !== generacja.current) return
      setPytanie(null)
      if (w.typ === 'ok') {
        const tekst = `${w.zamowienie.numer}: przejęte od ${p.przejecie.kto}. Odhacz pozycje od nowa, zgłoszone braki zostały.`
        setPasek({ tekst, ton: 'ok' })
        otworzOkno(w, printId, wSesji ? Boolean(wSesji.pojedynczy) : !wNakladce, { tekst, ton: 'ok' })
      } else if (w.typ === 'blokada') {
        const pk = pokazBlokade(w)
        if (okno) ustawPasekOkna(pasekDlaOkna(pk, w.zamowienie?.id))
        else setPasek(pk)
        // w międzyczasie przejął ktoś inny: od razu nowe pytanie z nową osobą
        if (pk.przejmij) setPytanie(pk.przejmij)
      }
    } catch {
      if (g === generacja.current) setPasek({ tekst: 'Brak połączenia z serwerem. Spróbuj jeszcze raz.', ton: 'blad' })
    } finally {
      setPrzejmuje(false)
    }
  }

  function usunZSesji(id: string) {
    generacja.current++
    setSesja((s) => s.filter((x) => x.id !== id))
    if (okno?.z.id !== id) return
    // w nakładce X przy zamówieniu usuwa tylko je z sesji; zamknięcie całości to X w nagłówku
    if (wNakladce) {
      setOkno(null)
      setPrzejscie(null)
    } else zamknijOkno()
  }

  const zamknijOkno = useCallback(() => {
    generacja.current++
    setOkno(null)
    setOdliczanie(null)
    setPrzejscie(null)
    if (onZamknijNakladke) onZamknijNakladke()
    else doPola()
  }, [doPola, onZamknijNakladke])

  /**
   * Otwiera następne zamówienie „czeka” z listy. Zablokowane w międzyczasie (np. brak doszedł po wczytaniu sesji)
   * oznacza na liście i idzie dalej. `koniec` = nie ma już nic do pakowania, `przerwane` = w trakcie zapytania ktoś
   * zamknął okno albo wybrał coś innego (odpowiedź serwera porzucona). Sieć w połowie = wyjątek.
   * 02.12.2026: pominięte po drodze (nie spakowane) nie znikają po cichu: otwarte okno dostaje bursztynowy pasek
   * „Pominięte (N): … Teraz otwarte: …”, a przy `koniec` ten sam tekst wraca w `pasek` do wołającego.
   */
  const otworzNastepne = useCallback(
    async (lista: PozycjaSesji[], odId: string | null): Promise<{ co: 'otwarte' | 'koniec' | 'przerwane'; pasek: Pasek | null }> => {
      const g = generacja.current
      let l = lista
      const pominiete: { numer: string; komunikat: string | null }[] = []
      for (let n = nastepneWSesji(l, odId); n; n = nastepneWSesji(l, odId)) {
        const id = n.id
        const w = await otworzZListy(id, n.printId)
        if (g !== generacja.current) return { co: 'przerwane', pasek: null }
        if (w.typ === 'ok') {
          otworzOkno(w, n.printId, false, pasekPominietych(pominiete, w.zamowienie.numer))
          return { co: 'otwarte', pasek: null }
        }
        if (w.typ !== 'blokada') return { co: 'koniec', pasek: pasekPominietych(pominiete, null) }
        const zmiana = { stan: (w.blokada.rodzaj === 'spakowane' ? 'spakowane' : 'blokada') as PozycjaSesji['stan'], komunikat: w.blokada.komunikat, czerwona: w.blokada.czerwona, przejecie: w.blokada.przejecie }
        if (zmiana.stan === 'blokada') pominiete.push({ numer: n.numer, komunikat: w.blokada.komunikat })
        l = l.map((x) => (x.id === id ? { ...x, ...zmiana } : x))
        setSesja((s) => s.map((x) => (x.id === id ? { ...x, ...zmiana } : x)))
      }
      return { co: 'koniec', pasek: pasekPominietych(pominiete, null) }
    },
    [otworzOkno],
  )

  // okno nad kolejką: „Pakuj zaznaczone” od razu otwiera pierwsze zamówienie (ref: StrictMode woła efekt dwa razy)
  const startNakladki = useRef(false)
  useEffect(() => {
    if (!wNakladce || startNakladki.current || probaZKarty() || navigator.onLine === false) return
    startNakladki.current = true
    const g = generacja.current
    otworzNastepne(sesjaStart, null)
      .then((r) => {
        if (r.co === 'koniec' && r.pasek && g === generacja.current) setPasek(r.pasek)
      })
      .catch(() => {
        if (g === generacja.current) setPasek({ tekst: 'Brak połączenia z serwerem — otwórz zamówienie z listy.', ton: 'blad' })
      })
  }, [wNakladce, sesjaStart, otworzNastepne])

  // nowe okno w nakładce przejmuje fokus z przycisku na kolejce pod spodem
  const idOkna = okno?.z.id ?? null
  useEffect(() => {
    if (wNakladce && idOkna) naglowekOkna.current?.focus({ preventScroll: true })
  }, [wNakladce, idOkna])

  // długa sesja: bieżące zamówienie zawsze widać w lewej kolumnie
  useEffect(() => {
    if (idOkna) document.querySelector('.st-okno-sesja .aktywne')?.scrollIntoView({ block: 'nearest' })
  }, [idOkna])

  // potwierdzenie zapisu znika samo
  useEffect(() => {
    if (!przejscie) return
    const t = setTimeout(() => setPrzejscie(null), POTWIERDZENIE_MS)
    return () => clearTimeout(t)
  }, [przejscie])

  const zostanPrzyPoprzednim = useCallback(() => {
    const p = przejscieTeraz.current
    if (p) setOkno(p.poprzednie)
    setPrzejscie(null)
  }, [])

  // w nakładce Esc zamyka tylko okno zamówienia (widok listy); nakładkę zamyka X albo drugi Esc z widoku listy
  const doListy = useCallback(() => {
    generacja.current++
    setOkno(null)
    setOdliczanie(null)
    setPrzejscie(null)
  }, [])

  // Esc: najpierw okienko, potem okno pakowania. Decyzja z bieżącego stanu w ref — updatery setOkno czyste (StrictMode)
  const oknoTeraz = useRef<Okno | null>(okno)
  useEffect(() => {
    oknoTeraz.current = okno
  }, [okno])

  function przywrocSesje(r: StanZapisu, drillId: string, p: ProbaZapisu | null) {
    if (r.typ === 'blokada') {
      setOkno((o) => o?.drillId === drillId ? { ...o, zajety: true, podglad: true, zablokowane: true, krok: 'pozycje', dialog: null, pasek: { tekst: r.tekst, ton: 'blad' } } : o)
      setPasek({ tekst: r.tekst, ton: 'blad' })
      setDoSprawdzenia(r.tekst)
      return
    }
    if (r.typ === 'spakowane') {
      dodajDoSesji({ id: r.z.id, numer: r.z.numer, tryb: r.z.tryb, printId: null, stan: 'spakowane', komunikat: null, czerwona: false })
      setOkno({ z: r.z, drillId, zebrane: {}, braki: {}, historia: [], uwagiOk: true, krok: 'zapisane', dialog: null, pasek: null, zapisano: `${r.z.numer}: serwer potwierdził spakowanie.`, zajety: false, spakowane: true, drukBlokada: p?.rodzaj === 'nadanie' })
      setDoSprawdzenia(p?.rodzaj === 'nadanie' ? 'Sprawdź stan przesyłki i etykiety przed kolejnym nadaniem.' : null)
      return
    }
    const limity = limityPakowania(r.z.pozycje, r.z.tryb === 'CIEN' ? r.braki : {})
    const zebrane = odtworzIlosci(r.postep, limity)
    const ruszone = new Set(zmienioneIlosci(r.postep.zebrane, zebrane))
    if (p?.po && p.po.id !== r.postep.ostatnia) for (const klucz of p.zmienione ?? []) ruszone.add(klucz)
    const pozycje = r.z.pozycje.filter((poz) => ruszone.has(poz.klucz)).map((poz) => poz.nazwa)
    setDoSprawdzenia(ruszone.size ? `Sprawdź zawartość paczki${pozycje.length ? `: ${pozycje.join(', ')}` : ' (pozycje zmieniły się w zamówieniu)'}. Liczniki pokazują potwierdzony zapis.` : p?.rodzaj === 'zmiana' ? 'Sprawdź zgłoszone braki i zawartość paczki po przerwanej operacji.' : null)
    dodajDoSesji({ id: r.z.id, numer: r.z.numer, tryb: r.z.tryb, printId: null, stan: 'czeka', komunikat: null, czerwona: false })
    setOkno((o) => ({
      z: r.z.tryb === 'PRACA' ? { ...r.z, pozycje: poCofnieciuWPracy({ pozycje: o?.z.pozycje ?? [], braki: r.braki, zebrane }, r.z.pozycje).pozycje } : r.z,
      drillId, zebrane, potwierdzone: r.postep, braki: r.braki, historia: [], uwagiOk: false, krok: 'pozycje', dialog: null, pasek: null, zapisano: null, zajety: false, ostrzezenie: o?.ostrzezenie,
    }))
  }

  const polacz = useRef<() => Promise<void>>(async () => {})
  polacz.current = async () => {
    if (sprawdzamPolaczenieTeraz.current) return
    sprawdzamPolaczenieTeraz.current = true
    const odzyskuje = offline.current
    if (odzyskuje) setSprawdzamPolaczenie(true)
    try {
      await sprawdzPolaczenie()
      if (odzyskuje) {
        const p = proba.current
        const o = oknoTeraz.current
        const drillId = p?.drillId ?? o?.drillId
        if (drillId) przywrocSesje(await stanZapisu(drillId, { typ: 'odczytaj', ...(p?.po ? { po: p.po } : {}) }), drillId, p)
        zapamietaj(null)
        offline.current = false
        setBrakPolaczenia(false)
      }
    } catch {
      przerwane()
    } finally {
      sprawdzamPolaczenieTeraz.current = false
      setSprawdzamPolaczenie(false)
    }
  }

  useEffect(() => {
    const uruchom = () => { void polacz.current() }
    proba.current = probaZKarty()
    if (proba.current || !navigator.onLine) przerwane()
    uruchom()
    const t = setInterval(uruchom, 5000)
    window.addEventListener('online', uruchom)
    window.addEventListener('offline', przerwane)
    return () => {
      clearInterval(t)
      window.removeEventListener('online', uruchom)
      window.removeEventListener('offline', przerwane)
    }
  }, [przerwane])
  useEffect(() => {
    if (!oknoOtwarte && !wNakladce) return
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const o = oknoTeraz.current
      const co = poEsc(o, Boolean(przejscieTeraz.current) && !o?.historia.length, wNakladce)
      if (co === 'zostan') zostanPrzyPoprzednim()
      else if (co === 'lista') doListy()
      else if (co === 'dialog') setOkno((o) => (o ? { ...o, dialog: null } : o))
      else if (co === 'gabaryt') setOkno((o) => (o ? { ...o, krok: 'pozycje' } : o))
      else zamknijOkno()
    }
    document.addEventListener('keydown', onEsc)
    return () => document.removeEventListener('keydown', onEsc)
  }, [oknoOtwarte, wNakladce, zamknijOkno, zostanPrzyPoprzednim, doListy])

  // powrót do skanu po zapisie (ustawienie firmy, domyślnie 3 s) z „Zostań tutaj”
  useEffect(() => {
    if (odliczanie === null) return
    if (odliczanie <= 0) {
      zamknijOkno()
      return
    }
    const t = setTimeout(() => setOdliczanie((n) => (n === null ? null : n - 1)), 1000)
    return () => clearTimeout(t)
  }, [odliczanie, zamknijOkno])

  // ─── pozycje ───
  async function zapiszIlosci(o: Okno, nastepne: Okno) {
    const potwierdzone = o.potwierdzone ?? PUSTY_POSTEP
    const id = kluczOperacji()
    const wersja = potwierdzone.wersja
    const p: ProbaZapisu = { drillId: o.drillId, rodzaj: 'ilosci', zmienione: zmienioneIlosci(potwierdzone.zebrane, nastepne.zebrane), po: { id, wersja } }
    if (!zacznij(p)) return
    setOkno({ ...nastepne, zajety: true })
    try {
      const r = await stanZapisu(o.drillId, { typ: 'zapisz', id, wersja, zebrane: nastepne.zebrane, limity: limityPakowania(nastepne.z.pozycje, nastepne.braki) })
      if (offline.current || proba.current !== p) return
      if (r.typ === 'otwarte' && r.postep.ostatnia === id) {
        setOkno((x) => x?.drillId === o.drillId ? { ...nastepne, potwierdzone: r.postep, zajety: false } : x)
      } else {
        const odczyt = await stanZapisu(o.drillId, { typ: 'odczytaj', po: { id, wersja } })
        przywrocSesje(odczyt, o.drillId, p)
      }
      zapamietaj(null)
    } catch {
      przerwane()
    }
  }

  function zmien(klucz: string, nowa: number) {
    const o = okno
    if (!o || o.krok !== 'pozycje' || o.zajety) return
    const p = o.z.pozycje.find((x) => x.klucz === klucz)
    if (!p) return
    const max = p.ilosc - (o.braki[klucz]?.ilosc ?? 0)
    const v = Math.max(0, Math.min(max, nowa))
    const przed = o.zebrane[klucz] ?? 0
    if (v === przed) return
    void zapiszIlosci(o, { ...o, zebrane: { ...o.zebrane, [klucz]: v }, historia: [...o.historia, { typ: 'ilosc', klucz, przed }], pasek: null })
  }

  function wszystkoWKoszyku() {
    const o = okno
    if (!o || o.zajety) return
    const zebrane: Record<string, number> = {}
    let pominiete = 0
    for (const p of o.z.pozycje) {
      // zmienione po wydruku: „Wszystko w koszyku” ich nie odhacza, bo kartka mówi co innego niż ekran (samo ostrzeżenie)
      if (zmienionaPoWydruku(o, p) && (o.zebrane[p.klucz] ?? 0) + (o.braki[p.klucz]?.ilosc ?? 0) < p.ilosc) {
        if (o.zebrane[p.klucz]) zebrane[p.klucz] = o.zebrane[p.klucz]!
        pominiete++
        continue
      }
      zebrane[p.klucz] = p.ilosc - (o.braki[p.klucz]?.ilosc ?? 0)
    }
    const tekst = pominiete
      ? `Reszta w koszyku. Pozycje „zmienione po wydruku” (${pominiete}) sprawdź według ekranu.`
      : 'Wszystko w koszyku. Czego nie było na półce (kratka BRAK na karcie) — „Nie ma w koszyku” przy tej pozycji.'
    void zapiszIlosci(o, { ...o, zebrane, historia: [...o.historia, { typ: 'wszystko', przed: o.zebrane }], pasek: { tekst, ton: pominiete ? 'blad' : 'info' } })
  }

  async function zapiszBrakPozycji(klucz: string, ile: number) {
    const o = okno
    if (!o || !zacznij({ drillId: o.drillId, rodzaj: 'zmiana' })) return
    setOkno({ ...o, zajety: true })
    try {
      const r = await zapiszBrak(o.drillId, klucz, ile)
      if (offline.current) return
      zapamietaj(null)
      setOkno((x) => {
        if (!x) return x
        if (!r.ok) return { ...x, zajety: false, dialog: null, pasek: { tekst: r.komunikat, ton: 'blad' } }
        const p = x.z.pozycje.find((y) => y.klucz === klucz)!
        const zeb = Math.min(x.zebrane[klucz] ?? 0, p.ilosc - r.wynik.ilosc)
        const przed = x.braki[klucz] ?? null
        const braki = { ...x.braki, [klucz]: { fixId: r.wynik.fixId, ilosc: r.wynik.ilosc } }
        const zebrane = { ...x.zebrane, [klucz]: zeb }
        // PRACA: lista z rdzenia, bo brak składnika wyjmuje z paczki cały zestaw
        const stan = x.z.tryb === 'PRACA' && r.wynik.doZebrania ? poBrakuWPracy({ pozycje: x.z.pozycje, braki, zebrane }, r.wynik.doZebrania) : { pozycje: x.z.pozycje, zebrane }
        const tekst =
          x.z.tryb === 'CIEN'
            ? `${p.nazwa}: „na półce nie było” ${ilosc(r.wynik.ilosc, p.jednostka)} — na liście „Do poprawy w wFirmie”.`
            : r.wynik.zestawPoza
              ? `${p.nazwa}: brak zapisany. Zestaw nie wychodzi: jego pozostałe składniki odłóż na półkę, spakuj resztę.`
              : `${p.nazwa}: brak ${ilosc(r.wynik.ilosc, p.jednostka)} zapisany w zamówieniu, biuro zdecyduje, co dalej.`
        return {
          ...x,
          z: { ...x.z, pozycje: stan.pozycje, gabarytZHistorii: null },
          zajety: false,
          dialog: null,
          braki,
          zebrane: stan.zebrane,
          // PRACA: brak jest już w zamówieniu, „Cofnij” go nie zdejmie (serwer odmawia mniejszej ilości); cofa „Jednak jest”
          historia: x.z.tryb === 'PRACA' ? x.historia : [...x.historia, { typ: 'brak', klucz, przed, po: { fixId: r.wynik.fixId, ilosc: r.wynik.ilosc } }],
          pasek: { tekst, ton: 'info' },
        }
      })
    } catch {
      przerwane()
    }
  }

  async function jednakJest(klucz: string) {
    const o = okno
    const b = o?.braki[klucz]
    if (!o || !b || !zacznij({ drillId: o.drillId, rodzaj: 'zmiana' })) return
    setOkno({ ...o, zajety: true })
    try {
      const r = await usunBrak(o.drillId, b.fixId)
      if (offline.current) return
      zapamietaj(null)
      setOkno((x) => {
        if (!x) return x
        if (!r.ok) return { ...x, zajety: false, pasek: { tekst: r.komunikat, ton: 'blad' } }
        const braki = { ...x.braki }
        delete braki[klucz]
        // PRACA: brak cofnięty w zamówieniu; lista z serwera, bo zestaw wraca do paczki cały
        if (x.z.tryb === 'PRACA' && r.wynik.pozycje) {
          const nazwa = x.z.pozycje.find((p) => p.klucz === klucz)?.nazwa ?? 'Pozycja'
          const stan = poCofnieciuWPracy({ pozycje: x.z.pozycje, braki, zebrane: x.zebrane }, r.wynik.pozycje)
          const tekst = r.wynik.wrocilo ? `${nazwa}: brak cofnięty, towar wraca do paczki — zbierz go.` : `${nazwa}: brak cofnięty, ale towaru nie da się już przypisać do tej paczki — biuro zdecyduje, co dalej.`
          return { ...x, z: { ...x.z, pozycje: stan.pozycje }, zajety: false, braki, zebrane: stan.zebrane, pasek: { tekst, ton: 'info' } }
        }
        return { ...x, zajety: false, braki, historia: [...x.historia, { typ: 'jednak', klucz, przed: b }], pasek: null }
      })
    } catch {
      przerwane()
    }
  }

  // „Jednak jest w paczce” przy ramce „Brakuje, nie pakuj” — serwer dopisuje towar do paczki, gdy stan pozwala
  async function jednakWPaczce(orderLineId: string) {
    const o = okno
    if (!o || o.zajety || !zacznij({ drillId: o.drillId, rodzaj: 'zmiana' })) return
    setOkno({ ...o, zajety: true })
    try {
      const r = await dolozDoPaczki(o.drillId, orderLineId)
      if (offline.current) return
      zapamietaj(null)
      setOkno((x) => {
        if (!x) return x
        if (!r.ok) return { ...x, zajety: false, pasek: { tekst: r.komunikat, ton: 'blad' } }
        const nazwa = x.z.brakujace.find((b) => b.orderLineId === orderLineId)?.nazwa ?? 'Pozycja'
        const stan = poCofnieciuWPracy({ pozycje: x.z.pozycje, braki: x.braki, zebrane: x.zebrane }, r.wynik.pozycje)
        const tekst = r.wynik.units > 0 ? `${nazwa}: dołożone do paczki — zbierz pełną ilość.` : `${nazwa}: brak był już zamknięty.`
        return { ...x, z: { ...x.z, pozycje: stan.pozycje, brakujace: r.wynik.brakujace }, zajety: false, zebrane: stan.zebrane, pasek: { tekst, ton: 'info' } }
      })
    } catch {
      przerwane()
    }
  }

  // „Towar uzupełniony” w ramce „Brakuje, nie pakuj”: serwer odświeża stan brakujących pozycji ze źródła stanów i dokłada
  // do paczki to, na co stan pozwala (jak „Jednak jest w paczce”); stan z wFirmy czyta worker, więc okno pyta o wynik.
  // Czekanie blokuje tylko ten przycisk: reszta okna i skaner działają. Wynik trafia wyłącznie do okna, które go zleciło
  // i dalej na niego czeka; po przejściu do innego zamówienia pytanie się kończy, a ponownie otwarte okno ma świeży stan.
  async function towarUzupelniony() {
    const o = okno
    if (!o || o.zajety || o.sprawdzam || offline.current) return
    const drillId = o.drillId
    const czekaTo = () => oknoTeraz.current?.drillId === drillId && !!oknoTeraz.current?.sprawdzam
    setOkno({ ...o, sprawdzam: true, towar: null })
    let r: WynikTowaruStanowiska
    try {
      r = await towarUzupelnionyNaStanowisku(drillId)
      const start = Date.now()
      while (r.typ === 'czekaj' && Date.now() - start < TOWAR_NAJDLUZEJ_MS) {
        await new Promise((ok) => setTimeout(ok, TOWAR_CO_MS))
        if (!czekaTo()) return
        r = await wynikTowaruUzupelnionego(drillId, r.od)
      }
    } catch {
      setOkno((x) => (x && x.drillId === drillId && x.sprawdzam ? { ...x, sprawdzam: false, towar: { tekst: 'Brak połączenia z serwerem: wynik sprawdzenia nieznany. Otwórz zamówienie jeszcze raz.', ton: 'blad' } } : x))
      return
    }
    const w = r
    setOkno((x) => {
      if (!x || x.drillId !== drillId || !x.sprawdzam) return x
      if (w.typ !== 'wynik') {
        const tekst = w.typ === 'blad' ? w.komunikat : 'Sprawdzenie trwa za długo. Kliknij „Towar uzupełniony” jeszcze raz za chwilę.'
        return { ...x, sprawdzam: false, towar: { tekst, ton: 'blad' } }
      }
      const stan = poCofnieciuWPracy({ pozycje: x.z.pozycje, braki: x.braki, zebrane: x.zebrane }, w.pozycje)
      const dolozone = w.wynik === 'ZAMKNIETY' || w.wynik === 'CZESCIOWO'
      const tekst = `Towar uzupełniony: ${w.wnioski.join(' ')}`
      const komunikat: Pasek = { tekst, ton: w.wynik === 'BLAD' ? 'blad' : dolozone ? 'info' : 'blad' }
      // ramka zniknęła (wszystko dołożone): wynik na pasku; inaczej w ramce, obok tego, czego dalej brakuje
      const pusta = w.brakujace.length === 0
      return { ...x, z: { ...x.z, pozycje: stan.pozycje, brakujace: w.brakujace }, zebrane: stan.zebrane, sprawdzam: false, towar: pusta ? null : komunikat, pasek: pusta ? komunikat : x.pasek }
    })
  }

  async function cofnij() {
    const o = okno
    if (!o || !o.historia.length || o.zajety || offline.current) return
    const a = o.historia[o.historia.length - 1]!
    const historia = o.historia.slice(0, -1)
    if (a.typ === 'ilosc') return zapiszIlosci(o, { ...o, historia, zebrane: { ...o.zebrane, [a.klucz]: a.przed }, pasek: null })
    if (a.typ === 'wszystko') return zapiszIlosci(o, { ...o, historia, zebrane: a.przed, pasek: null })
    setOkno({ ...o, zajety: true })
    try {
      if (a.typ === 'brak') {
        if (a.przed) {
          const r = await zapiszBrak(o.drillId, a.klucz, a.przed.ilosc)
          if (!r.ok) throw new Error(r.komunikat)
          setOkno((x) => (x ? { ...x, zajety: false, historia, braki: { ...x.braki, [a.klucz]: { fixId: r.wynik.fixId, ilosc: r.wynik.ilosc } }, pasek: null } : x))
        } else {
          const r = await usunBrak(o.drillId, a.po.fixId)
          if (!r.ok) throw new Error(r.komunikat)
          setOkno((x) => {
            if (!x) return x
            const braki = { ...x.braki }
            delete braki[a.klucz]
            return { ...x, zajety: false, historia, braki, pasek: null }
          })
        }
      } else {
        const r = await zapiszBrak(o.drillId, a.klucz, a.przed.ilosc)
        if (!r.ok) throw new Error(r.komunikat)
        setOkno((x) => (x ? { ...x, zajety: false, historia, braki: { ...x.braki, [a.klucz]: { fixId: r.wynik.fixId, ilosc: r.wynik.ilosc } }, pasek: null } : x))
      }
    } catch (e) {
      setOkno((x) => (x ? { ...x, zajety: false, pasek: { tekst: e instanceof Error && e.message ? e.message : 'Nie udało się cofnąć.', ton: 'blad' } } : x))
    }
  }

  async function wyczysc() {
    const o = okno
    if (!o || offline.current || proba.current) return
    setOkno({ ...o, zajety: true, dialog: null })
    try {
      // PRACA: brak jest już w zamówieniu, stanowisko go nie cofa; czyści się tylko to, co zebrane w tym oknie
      const wPracy = o.z.tryb === 'PRACA'
      if (!wPracy) {
        for (const b of Object.values(o.braki)) {
          const r = await usunBrak(o.drillId, b.fixId)
          if (!r.ok) throw new Error(r.komunikat)
        }
      }
      await zapiszIlosci(o, { ...o, zajety: false, dialog: null, zebrane: {}, braki: wPracy ? o.braki : {}, historia: [], uwagiOk: false, pasek: { tekst: 'Wyczyszczone — zbieraj od początku.', ton: 'info' } })
    } catch (e) {
      setOkno((x) => (x ? { ...x, zajety: false, pasek: { tekst: e instanceof Error && e.message ? e.message : 'Nie udało się wyczyścić.', ton: 'blad' } } : x))
    }
  }

  function nadajPoSpakowaniu(drillId: string, orderId: string, numer: string, stan: StanNadania, stationId: string | null) {
    const blad = (powod: string) => ustawEtykiete(orderId, numer, 'blad', `etykieta nie wyszła: ${powod}`)
    void (async () => {
      try {
        if (stan.nieDotyczy) {
          // odbiór osobisty — etykieta odbioru do naklejenia na paczkę, tym samym torem druku
          const w = await etykietaOdbioruPoSpakowaniu(orderId, zapamietaneStanowisko(stanowiskaDruku))
          if (!w) return
          if (w.blad || !w.druk) ustawEtykiete(orderId, numer, 'blad', `etykieta odbioru nie wyszła: ${w.blad ?? 'brak zlecenia druku'}`)
          else ustawEtykiete(orderId, numer, 'ok', `etykieta odbioru wysłana do druku (${w.druk.stanowisko})`)
          return
        }
        if (!stationId) return
        if (!zacznij({ drillId, rodzaj: 'nadanie' })) return
        ustawEtykiete(orderId, numer, 'trwa', 'tworzę przesyłkę i etykietę…')
        const w = await nadajPoSpakowaniuAkcja(orderId, drillId, stationId)
        if (offline.current) return
        zapamietaj(null)
        // inne ostrzeżenia czekają na potwierdzenie, to nie jest błąd nadania. Blok przesyłki
        // w oknie (gdy jest otwarty) dostaje świeże teksty z odmowy, a pasek mówi, co zrobić, także gdy okna już nie ma
        ogloszPrzeliczeniePrzesylki({ orderId, doPotwierdzenia: w.doPotwierdzenia })
        if (w.doPotwierdzenia?.length) {
          ustawEtykiete(orderId, numer, 'blad', 'przesyłka czeka na potwierdzenie (nic nie nadano): w zamówieniu zaznacz pola w „Sprawdź przed nadaniem” i kliknij „Potwierdzam i tworzę przesyłkę”')
        }
        else if (w.blad) blad(w.blad)
        else ustawEtykiete(orderId, numer, 'ok', w.info ?? 'Sprawdź stan przesyłki i wydruku.')
      } catch {
        przerwane()
        blad('utracono połączenie. Sprawdź stan przesyłki i wydruku.')
      }
    })()
  }

  /** Podgląd spakowanego zamówienia w oknie pakowania: pozycje, przesyłka i ponowny druk etykiety; niczego nie zapisuje. */
  async function pokazSpakowane(p: PozycjaSesji) {
    try {
      const z = await podgladZamowienia(p.id)
      if (!z) {
        setPasek({ tekst: `${p.numer}: nie udało się wczytać zamówienia, otwórz jego kartę.`, ton: 'blad' })
        return
      }
      setOdliczanie(null)
      setOkno({ z, drillId: '', zebrane: Object.fromEntries(z.pozycje.map((x) => [x.klucz, x.ilosc])), braki: {}, historia: [], uwagiOk: true, krok: 'pozycje', dialog: null, pasek: { tekst: `${z.numer}: już spakowane. Podgląd: przyciski są zablokowane.`, ton: 'info' }, zapisano: null, zajety: true, gabaryt: null, spakowane: true, podglad: true })
    } catch {
      setPasek({ tekst: 'Brak połączenia z serwerem — spróbuj jeszcze raz.', ton: 'blad' })
    }
  }

  /**
   * 02.12.2026: podgląd zamówienia zablokowanego („NIE PAKUJ”, uwaga, pakuje inna osoba) w oknie pakowania: pozycje,
   * ramka „Brakuje, nie pakuj” i powód blokady u góry; przyciski pakowania wyłączone, bez nadania przesyłki.
   * Gdy wczytanie się nie uda, powód zostaje paskiem jak dotąd (nad otwartym innym zamówieniem z dopiskiem, że go nie dotyczy).
   */
  async function pokazZablokowane(p: PozycjaSesji, pk: Pasek, g: number) {
    let z: ZamowienieEkranu | null = null
    try {
      z = await podgladZamowienia(p.id)
    } catch {
      z = null
    }
    if (g !== generacja.current) return
    if (!z) {
      if (oknoTeraz.current) ustawPasekOkna(pasekDlaOkna(pk, p.id))
      else setPasek(pk)
      return
    }
    const wczytane = z
    setOdliczanie(null)
    setPrzejscie(null)
    setOkno({ z: wczytane, drillId: '', zebrane: {}, braki: {}, historia: [], uwagiOk: false, krok: 'pozycje', dialog: null, pasek: { ...pk, tekst: `${pk.tekst.trim()} Podgląd: przyciski są zablokowane.` }, zapisano: null, zajety: true, gabaryt: null, spakowane: false, podglad: true, zablokowane: true })
  }

  async function zakoncz(wynik: 'SPAKOWANE' | 'NIE_SPAKOWANO', gabaryt: Gabaryt | null, bezAutomatu = false) {
    const o = okno
    if (!o || o.zajety) return
    const wersja = o.potwierdzone?.wersja ?? null
    const p: ProbaZapisu = { drillId: o.drillId, rodzaj: 'pakowanie', po: { id: kluczOperacji(), wersja } }
    if (!zacznij(p)) return
    setOkno({ ...o, zajety: true, dialog: null })
    const g = generacja.current
    try {
      const r = await zapiszWynik({ drillId: o.drillId, wynik, gabaryt, zebrane: o.zebrane, uwagiOdhaczone: o.uwagiOk, wersjaPostepu: wersja })
      if (offline.current || proba.current !== p) return
      zapamietaj(null)
      if (!r.ok) {
        if (r.postepZmieniony) {
          przywrocSesje(await stanZapisu(o.drillId, { typ: 'odczytaj' }), o.drillId, null)
          setDoSprawdzenia(r.komunikat)
          return
        }
        const odswiez = r.odswiez
        setOkno((x) => {
          if (!x) return x
          const pasek: Pasek = { tekst: r.komunikat, ton: 'blad' }
          // zamówienie zmieniło się w trakcie zapisu: świeże pozycje, zmienione do ponownego potwierdzenia; historia „Cofnij”
          // znika, bo cofnięcie przywróciłoby zebrane sprzed zmiany
          if (odswiez && x.drillId === o.drillId) {
            const stan = poZmianieWTrakcie({ tryb: x.z.tryb, pozycje: x.z.pozycje, braki: x.braki, zebrane: x.zebrane }, odswiez.pozycje)
            return { ...x, z: { ...x.z, pozycje: stan.pozycje, brakujace: odswiez.brakujace, gabarytZHistorii: null }, zebrane: stan.zebrane, historia: [], zajety: false, krok: 'pozycje', pasek }
          }
          return { ...x, zajety: false, krok: 'pozycje', pasek }
        })
        return
      }
      const tekst = wynik === 'SPAKOWANE' ? `${o.z.numer}: spakowane${o.z.tryb === 'CIEN' ? ' próbnie' : ''}${gabaryt ? ` (${GABARYTY[gabaryt]})` : ''}.` : `${o.z.numer}: zapisane „Nie spakowano”.`
      const zBrakiem = Object.keys(o.braki).length > 0
      const lista = sesjaTeraz.current.map((x) => (x.id === o.z.id ? { ...x, stan: (wynik === 'SPAKOWANE' ? 'spakowane' : 'nie_spakowano') as PozycjaSesji['stan'], komunikat: null, zBrakiem } : x))
      setSesja(lista)
      const zapisane: Okno = { ...o, zajety: false, dialog: null, krok: 'zapisane', zapisano: tekst, pasek: null, gabaryt, spakowane: wynik === 'SPAKOWANE' }
      // w nakładce pasek widać tylko w widoku listy, gdzie komunikat o poprzednim zamówieniu byłby nieaktualny
      if (!wNakladce) setPasek({ tekst, ton: 'ok' })
      const nadaj = wynik === 'SPAKOWANE' && o.z.tryb !== 'CIEN'
      const stanPrzesylki = nadaj ? await stanNadania(o.z.id) : null
      if (g !== generacja.current) {
        // zapis się udał, ale okno już zamknięte albo zmienione: nie otwieramy go z powrotem, tylko zdejmujemy „zajęte”
        setOkno((x) => (x && x.z.id === o.z.id ? zapisane : x))
        return
      }
      if (stanPrzesylki && !stanPrzesylki.nieDotyczy && !stanPrzesylki.reczna?.zeZdarzenia && (stanPrzesylki.przesylka || !stanPrzesylki.powod)) {
        const stationId = zapamietaneStanowisko(stanowiskaDruku)
        const automatycznie = !bezAutomatu && !!stationId && !!stanPrzesylki.autoStanowiska?.includes(stationId)
          && stanPrzesylki.gabaryty.filter((p) => p.kod.startsWith('profil_')).length === 1 && !stanPrzesylki.przesylka
        setOkno({ ...zapisane, stanNadania: stanPrzesylki, drukBlokada: automatycznie || !!stanPrzesylki.przesylka })
        setOdliczanie(null)
        if (automatycznie) nadajPoSpakowaniu(o.drillId, o.z.id, o.z.numer, stanPrzesylki, stationId)
        return
      }
      if (poZapisie(lista, o.z.id) !== 'zapisane') {
        await poZapisieWSesji(lista, zapisane, tekst)
      } else {
        setOkno(zapisane)
        setOdliczanie(ustawienia.powrotDoSkanu ? ustawienia.powrotPoSekundach : null)
      }
      if (stanPrzesylki?.nieDotyczy) nadajPoSpakowaniu(o.drillId, o.z.id, o.z.numer, stanPrzesylki, null)
    } catch {
      przerwane()
    }
  }

  // sesja: od razu następne zamówienie, potwierdzenie krótkim komunikatem; ostatnie = podsumowanie
  async function poZapisieWSesji(lista: PozycjaSesji[], zapisane: Okno, tekst: string) {
    if (offline.current) return
    setOkno(zapisane)
    const g = generacja.current
    try {
      const { co, pasek } = await otworzNastepne(lista, zapisane.z.id)
      if (co === 'otwarte') setPrzejscie({ tekst, poprzednie: zapisane })
      else if (co === 'koniec') setOkno({ ...zapisane, krok: 'podsumowanie', ...(pasek ? { pasek } : {}) })
    } catch {
      if (g === generacja.current) setOkno({ ...zapisane, pasek: { tekst: 'Brak połączenia z serwerem — następne zamówienie otwórz z listy.', ton: 'blad' } })
    }
  }

  const wrocNapis = wNakladce ? 'Wróć do kolejki' : 'Wróć do skanu'
  const podsumowaniePoWyborze = !!okno?.stanNadania && poZapisie(sesja, okno.z.id) === 'podsumowanie'
  const spakowanych = sesja.filter((x) => x.stan === 'spakowane').length
  const zKolejki = !wNakladce && sesjaStart.length > 0
  const potwierdzone = okno?.potwierdzone?.zebrane ?? {}
  const ostatniaPozycja = okno?.z.pozycje.find((p) => p.klucz === okno.potwierdzone?.ostatniKlucz)
  const informacjaSieci = brakPolaczenia || doSprawdzenia ? (
    <div className="st-pasek blad" role="status">
      {brakPolaczenia && (
        <>
          <p>Brak połączenia z serwerem. Pakowanie i nadawanie wstrzymane.</p>
          {ostatniaPozycja ? <p>Potwierdzono {ostatniaPozycja.nazwa} ({ilosc(potwierdzone[ostatniaPozycja.klucz] ?? 0, ostatniaPozycja.jednostka)}). Łącznie potwierdzonych pozycji: {Object.values(potwierdzone).filter((n) => n > 0).length}.</p> : <p>Brak potwierdzonej pozycji.</p>}
          <button type="button" className="btn small" disabled={sprawdzamPolaczenie} onClick={() => void polacz.current()}>
            {sprawdzamPolaczenie ? 'Sprawdzam połączenie…' : 'Sprawdź połączenie'}
          </button>
        </>
      )}
      {!brakPolaczenia && doSprawdzenia && <p>{doSprawdzenia}</p>}
    </div>
  ) : null
  const stanOperacjiNadania = useCallback((etap: 'start' | 'wynik' | 'przerwane') => {
    if (etap === 'przerwane') return przerwane()
    if (etap === 'wynik') {
      if (!offline.current) zapamietaj(null)
      return
    }
    if (offline.current || proba.current) return false
    const o = oknoTeraz.current
    if (o?.drillId) zapamietaj({ drillId: o.drillId, rodzaj: 'nadanie' })
    if (o?.krok === 'zapisane') setOkno({ ...o, drukBlokada: true })
    return true
  }, [przerwane, zapamietaj])
  const drukRozwiazany = () => setOkno((o) => o ? { ...o, drukBlokada: false } : o)

  return (
    <div className={wNakladce ? 'st-root st-nakladka' : 'st-page'}>
      {etykiety.length > 0 && (
        <div className="st-etykiety" role="status" aria-live="polite">
          {etykiety.map((e) => (
            <div key={e.id} className={`st-etykieta ${e.stan}`}>
              <b className="mono">{e.numer}</b>
              <span>{e.tekst}</span>
              <a href={`/zamowienia/${e.id}`} target="_blank" rel="noreferrer">
                Otwórz zamówienie
              </a>
              {e.stan !== 'trwa' && (
                <button type="button" onClick={() => setEtykiety((l) => l.filter((x) => x.id !== e.id))} aria-label={`Zamknij komunikat o etykiecie ${e.numer}`}>
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {wNakladce && !okno && (
        <div className="st-okno" role="dialog" aria-modal="true" aria-labelledby="h-okno">
          <header className="st-okno-head">
            <h1 id="h-okno">
              Pakowanie ({spakowanych}/{sesja.length})
            </h1>
            <button className="st-x" type="button" onClick={zamknijOkno} aria-label="Zamknij okno pakowania (Esc)">
              ✕
            </button>
          </header>
          <div className="st-okno-body">
            <aside className="st-okno-sesja" aria-label="Zamówienia w sesji">
              <div className="st-muted st-small">W sesji: {sesja.length}</div>
              <ListaSesji sesja={sesja} aktywne={null} onOtworz={otworzZSesji} onPodglad={pokazSpakowane} onUsun={usunZSesji} onPrzejmij={zapytajOPrzejecie} />
            </aside>
            <section className="st-okno-tresc">
              {informacjaSieci}
              {pasek && (
                <div className={`st-pasek ${pasek.ton}`} role="status" aria-live="polite">
                  <TrescPaska pasek={pasek} onPrzejmij={zapytajOPrzejecie} />
                </div>
              )}
              {nastepneWSesji(sesja, null) ? <p className="st-muted">Wybierz zamówienie z listy.</p> : <Podsumowanie sesja={sesja} onWroc={zamknijOkno} wrocNapis={wrocNapis} />}
            </section>
          </div>
        </div>
      )}
      {!wNakladce && (
      <>
      <header className="st-top">
        <div>
          <b className="st-brand">Kompletor</b> <span className="st-muted">Stanowisko pakowania · {firma}</span>
        </div>
        <div className="st-muted st-who">
          {kto} · <a href="/pulpit">Panel</a>
        </div>
        <StanDrukarek />
      </header>

      <main className="st-scan-wrap">
        <form className="st-scan" onSubmit={wyslijSkan}>
          <label htmlFor="skan" className="st-label">
            Zeskanuj kartę zamówienia albo koszyk
          </label>
          <div className="st-scan-row">
            <input
              id="skan"
              ref={pole}
              className="st-input"
              value={skan}
              onChange={(e) => setSkan(e.target.value)}
              autoFocus
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              inputMode="text"
              placeholder={`np. ${przykladKodu}`}
              aria-describedby="pasek-skanu"
              disabled={okno !== null || brakPolaczenia}
            />
            <button className="btn primary st-btn-skan" type="submit" disabled={zajety || okno !== null || brakPolaczenia}>
              Otwórz
            </button>
          </div>
          {!okno && informacjaSieci}
          <div id="pasek-skanu" className={`st-pasek ${pasek?.ton ?? ''}`} role="status" aria-live="polite">
            {pasek ? <TrescPaska pasek={pasek} onPrzejmij={zapytajOPrzejecie} /> : 'Czytnik wpisuje kod sam. Pozycje potwierdzasz dotykiem; skan pustego koszyka przy otwartym zamówieniu wkłada je do koszyka, a skan innej karty albo zajętego koszyka przełącza na tamto zamówienie.'}
          </div>
        </form>

        <section className="st-sesja-lista" aria-labelledby="h-sesja">
          <h2 id="h-sesja">
            Zamówienia w sesji <span className="st-licznik">{sesja.length}</span>
          </h2>
          {sesja.length === 0 ? (
            <p className="st-muted">Pusto. Skan karty albo koszyka otwiera zamówienie i dokłada je tutaj.</p>
          ) : (
            <ListaSesji sesja={sesja} aktywne={okno?.z.id ?? null} onOtworz={otworzZSesji} onPodglad={pokazSpakowane} onUsun={usunZSesji} onPrzejmij={zapytajOPrzejecie} />
          )}
        </section>

        {sesja.length === 0 && (
          <section className="st-nastepne" aria-labelledby="h-nastepne">
            <h2 id="h-nastepne">Następne do spakowania</h2>
            {nastepne.length === 0 ? (
              <p className="st-muted">Kolejka pakowania jest pusta. Nowe zamówienia pojawią się w Pakowaniu same.</p>
            ) : (
              <ul className="st-nastepne-lista">
                {nastepne.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      className="st-nastepne-poz"
                      disabled={zajety || okno !== null}
                      onClick={() => void otworzZSesji({ id: n.id, numer: n.numer, tryb: n.tryb, printId: null, stan: 'czeka', komunikat: null, czerwona: false, pojedynczy: true })}
                    >
                      <span className="mono st-sesja-nr">{n.numer}</span>
                      <Plakietka tryb={n.tryb} />
                      <span className="st-muted">
                        {n.przewoznik} · {n.pozycji} poz.
                      </span>
                      {n.koszyk ? <span className="st-koszyk">Koszyk {n.koszyk}</span> : null}
                      <span className="st-nastepne-akcja">Pakuj</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="st-small st-muted">
              <a href="/pakowanie">Cała kolejka pakowania</a>
            </p>
          </section>
        )}
      </main>
      </>
      )}

      {okno && (
        <div className="st-okno" role="dialog" aria-modal="true" aria-labelledby="h-okno">
          <header className="st-okno-head">
            <h1 id="h-okno">
              Pakowanie ({spakowanych}/{sesja.length}) <span className="st-nr mono">{okno.z.numer}</span> <Plakietka tryb={okno.z.tryb} />
              {okno.z.koszyk ? <span className="st-koszyk">Koszyk {okno.z.koszyk}</span> : null}
              <a className="st-karta-link" href={`/zamowienia/${okno.z.id}`} target="_blank" rel="noreferrer">
                Karta zamówienia ↗
              </a>
            </h1>
            <button ref={naglowekOkna} className="st-x" type="button" onClick={zamknijOkno} aria-label={wNakladce ? "Zamknij okno pakowania" : "Zamknij okno pakowania (Esc)"}>
              ✕
            </button>
          </header>
          <div className="st-okno-body">
            <aside className="st-okno-sesja" aria-label="Zamówienia w sesji">
              <div className="st-muted st-small">W sesji: {sesja.length}</div>
              <ListaSesji sesja={sesja} aktywne={okno.z.id} onOtworz={otworzZSesji} onPodglad={pokazSpakowane} onUsun={usunZSesji} onPrzejmij={zapytajOPrzejecie} />
            </aside>
            <section className="st-okno-tresc">
              {informacjaSieci}
              {!brakPolaczenia && okno.krok === 'pozycje' && okno.zajety && proba.current?.rodzaj === 'ilosci' && <p className="st-muted" role="status">Potwierdzam zapis liczników.</p>}
              {przejscie && !okno.historia.length && (
                <div className="st-pasek ok st-potw" role="status" aria-live="polite">
                  <span>{przejscie.tekst}</span>
                  <button type="button" className="btn small" onClick={zostanPrzyPoprzednim}>
                    Zostań przy {przejscie.poprzednie.z.numer}
                  </button>
                </div>
              )}
              {okno.pasek && (
                <div className={`st-pasek ${okno.pasek.ton}`} role="status" aria-live="polite">
                  <TrescPaska pasek={okno.pasek} onPrzejmij={zapytajOPrzejecie} />
                </div>
              )}
              {okno.krok === 'podsumowanie' ? (
                <Podsumowanie sesja={sesja} onWroc={zamknijOkno} wrocNapis={wrocNapis} linkDoKolejki={zKolejki} />
              ) : okno.krok === 'zapisane' ? (
                <>
                  <Zapisane
                    tekst={okno.zapisano ?? ''}
                    naSucho={okno.z.tryb === 'CIEN'}
                    odliczanie={odliczanie}
                    onZostan={() => setOdliczanie(null)}
                    onWroc={podsumowaniePoWyborze ? () => setOkno({ ...okno, krok: 'podsumowanie' }) : zamknijOkno}
                    wrocNapis={podsumowaniePoWyborze ? 'Podsumowanie sesji' : wrocNapis}
                    onDalej={!brakPolaczenia && !okno.drukBlokada && nastepneWSesji(sesja, okno.z.id) ? () => poZapisieWSesji(sesjaTeraz.current, okno, okno.zapisano ?? '') : undefined}
                  />
                  {/* po „Spakowane” przesyłka z gabarytem z pakowania i druk etykiety na tym stanowisku; konto w cieniu widzi przycisk nieaktywny z powodem */}
                  {/* akcja przesyłki zatrzymuje odliczanie powrotu do skanu, okno nie zamknie się w trakcie */}
                  {okno.spakowane && !brakPolaczenia && <NadaniePrzesylki orderId={okno.z.id} poczatkowy={okno.stanNadania} gabarytZPakowania={okno.gabaryt ?? null} onStart={() => setOdliczanie(null)} onOperacja={stanOperacjiNadania} kontrolaDruku podzialAdresu />}
                  {okno.spakowane && okno.z.tryb === 'PRACA' && !brakPolaczenia && <DrukPaczki key={okno.z.id} orderId={okno.z.id} onRozwiazane={drukRozwiazany} onSiec={przerwane} />}
                  {/* przyciski automatycznych akcji firmy (Ustawienia → Automatyczne akcje) */}
                  {okno.spakowane && !brakPolaczenia && <PrzyciskiRegulStanowiska orderId={okno.z.id} onStart={() => setOdliczanie(null)} />}
                </>
              ) : okno.krok === 'gabaryt' ? (
                <WyborGabarytu z={okno.z} zebrane={okno.zebrane} zajety={okno.zajety || brakPolaczenia} onWybierz={(g, recznie) => zakoncz('SPAKOWANE', g, recznie)} onWroc={() => setOkno({ ...okno, krok: 'pozycje' })} />
              ) : (
                <>
                  <Pozycje okno={{ ...okno, zajety: okno.zajety || brakPolaczenia }} setOkno={setOkno} zmien={zmien} wszystko={wszystkoWKoszyku} jednakJest={jednakJest} jednakWPaczce={jednakWPaczce} towarUzupelniony={towarUzupelniony} />
                  {/* 19.11.2026: podgląd spakowanego zamówienia: pod pozycjami przesyłka i ponowny druk etykiety; zablokowanego (02.12.2026) bez nadania */}
                  {okno.podglad && !okno.zablokowane && !brakPolaczenia && <NadaniePrzesylki orderId={okno.z.id} gabarytZPakowania={null} onOperacja={stanOperacjiNadania} kontrolaDruku podzialAdresu />}
                  {okno.podglad && !okno.zablokowane && okno.z.tryb === 'PRACA' && !brakPolaczenia && <DrukPaczki key={okno.z.id} orderId={okno.z.id} onSiec={przerwane} />}
                </>
              )}
            </section>
          </div>
          {okno.krok === 'pozycje' && (
            <Stopka okno={{ ...okno, zajety: okno.zajety || brakPolaczenia }} koszykWymagany={ustawienia.koszykWymagany} onWyczysc={() => setOkno({ ...okno, dialog: { etap: 'wyczysc' } })} onCofnij={cofnij} onNie={() => setOkno({ ...okno, dialog: { etap: 'nie_spakowano' } })} onTak={() => zapiszIlosci(okno, { ...okno, zebrane: limityPakowania(okno.z.pozycje, okno.braki), krok: 'gabaryt', pasek: null })} />
          )}
          {okno.dialog && !brakPolaczenia && <Okienko okno={okno} setOkno={setOkno} onBrak={zapiszBrakPozycji} onNie={() => zakoncz('NIE_SPAKOWANO', null)} onWyczysc={wyczysc} />}
        </div>
      )}
      {pytanie?.przejecie && <PytaniePrzejecia p={pytanie} zajety={przejmuje} onTak={() => void przejmij(pytanie)} onNie={() => setPytanie(null)} />}
    </div>
  )
}

/** Tekst paska; przy „pakuje je inna osoba” z prawem przejęcia przycisk „Przejmij zamówienie”. */
function TrescPaska({ pasek, onPrzejmij }: { pasek: Pasek; onPrzejmij: (p: PozycjaSesji) => void }) {
  if (!pasek.przejmij) return <>{pasek.tekst}</>
  const p = pasek.przejmij
  return (
    <span className="st-pasek-przejmij">
      <span>{pasek.tekst}</span>
      <button type="button" className="btn st-btn-przejmij" onClick={() => onPrzejmij(p)}>
        Przejmij zamówienie
      </button>
    </span>
  )
}

/**
 * świadome potwierdzenie przejęcia. Druga osoba mogła naprawdę pakować, więc pytanie mówi, kto i od kiedy,
 * i co stanie się z jej oknem. Esc i „Nie, zostaw” zamykają samo pytanie (okno pakowania zostaje).
 */
function PytaniePrzejecia({ p, zajety, onTak, onNie }: { p: PozycjaSesji; zajety: boolean; onTak: () => void; onNie: () => void }) {
  const x = p.przejecie!
  return (
    <div
      className="st-modal"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="h-przejecie"
      aria-describedby="opis-przejecia"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        onNie()
      }}
    >
      <div className="st-modal-box">
        <h2 id="h-przejecie">
          Przejąć <span className="mono">{p.numer}</span>?
        </h2>
        <p>
          Pakuje je <b>{x.kto}</b> od {x.od}. Przejąć?
        </p>
        <p id="opis-przejecia" className="st-muted">
          Przejmij tylko wtedy, gdy ta osoba już go nie pakuje. Jej okno przestanie zapisywać. Pozycje odhaczysz od nowa, a zgłoszone braki zostają.
        </p>
        <div className="st-modal-akcje">
          <button type="button" className="btn st-btn-duzy" onClick={onNie} autoFocus>
            Nie, zostaw
          </button>
          <button type="button" className="btn primary st-btn-duzy" onClick={onTak} disabled={zajety}>
            {zajety ? 'Przejmuję…' : 'Tak, przejmij'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ListaSesji({
  sesja,
  aktywne,
  onOtworz,
  onPodglad,
  onUsun,
  onPrzejmij,
}: {
  sesja: PozycjaSesji[]
  aktywne: string | null
  onOtworz: (p: PozycjaSesji) => void
  onPodglad: (p: PozycjaSesji) => void
  onUsun: (id: string) => void
  onPrzejmij: (p: PozycjaSesji) => void
}) {
  return (
    <ul className="st-sesja">
      {sesja.map((s) => (
        <li key={s.id} className={`st-sesja-poz ${s.stan} ${s.czerwona ? 'czerwona' : ''} ${aktywne === s.id ? 'aktywne' : ''}`}>
          {s.stan === 'spakowane' ? (
            // 19.11.2026: spakowane zamówienie otwiera się w oknie pakowania jako podgląd (jak w BL), bez komunikatu „już spakowane”
            <button type="button" className="st-sesja-otworz" onClick={() => onPodglad(s)} aria-current={aktywne === s.id ? 'true' : undefined} title="Pokaż spakowane zamówienie">
              <span className="mono st-sesja-nr">{s.numer}</span>
              <Plakietka tryb={s.tryb} />
              <span className="st-sesja-stan">✓ spakowane</span>
            </button>
          ) : (
            <button type="button" className="st-sesja-otworz" onClick={() => onOtworz(s)} aria-current={aktywne === s.id ? 'true' : undefined}>
              <span className="mono st-sesja-nr">{s.numer}</span>
              <Plakietka tryb={s.tryb} />
              <span className="st-sesja-stan">{s.stan === 'nie_spakowano' ? 'nie spakowano' : s.stan === 'blokada' ? (s.czerwona ? 'NIE PAKUJ' : 'uwaga') : 'czeka'}</span>
              {s.komunikat && <span className="st-sesja-kom">{s.komunikat}</span>}
            </button>
          )}
          <button type="button" className="st-sesja-x" onClick={() => onUsun(s.id)} aria-label={`Usuń ${s.numer} z sesji`}>
            ✕
          </button>
          {s.stan === 'blokada' && s.przejecie && (
            <button type="button" className="btn st-sesja-przejmij" onClick={() => onPrzejmij(s)}>
              Przejmij zamówienie
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

function Pozycje({
  okno,
  setOkno,
  zmien,
  wszystko,
  jednakJest,
  jednakWPaczce,
  towarUzupelniony,
}: {
  okno: Okno
  setOkno: React.Dispatch<React.SetStateAction<Okno | null>>
  zmien: (k: string, n: number) => void
  wszystko: () => void
  jednakJest: (k: string) => void
  jednakWPaczce: (orderLineId: string) => void
  towarUzupelniony: () => void
}) {
  const z = okno.z
  const maUwagi = Boolean(z.komentarzKlienta || z.uwagiBiura)
  return (
    <>
      <div className="st-info">
        <div className="st-info-wiersz">
          <span className="st-label">Komentarz klienta</span>
          {z.komentarzKlienta ? <p className="st-uwaga">{z.komentarzKlienta}</p> : <span className="st-muted">brak komentarza</span>}
        </div>
        <div className="st-info-wiersz">
          <span className="st-label">Uwagi biura</span>
          {z.uwagiBiura ? <p className="st-uwaga">{z.uwagiBiura}</p> : <span className="st-muted">brak</span>}
        </div>
        {maUwagi && (
          <label className="st-odhacz">
            <input type="checkbox" checked={okno.uwagiOk} onChange={(e) => setOkno((o) => (o ? { ...o, uwagiOk: e.target.checked } : o))} /> Przeczytane i zrobione
          </label>
        )}
        <div className="st-info-wiersz">
          <span className="st-label">Dostawa</span>
          <b>
            {z.przewoznik}
            {z.metodaDostawy ? ` · ${z.metodaDostawy}` : ''}
          </b>
          <span className="st-muted"> · {z.kanal}</span>
        </div>
      </div>
      {z.ponownaWysylka && (
        <div className="st-pasek info" role="status" data-ponowna-wysylka>
          {tekstDlaPakujacego(z.ponownaWysylka)}
        </div>
      )}
      {okno.ostrzezenie && (
        <div className="st-pasek blad st-ostrzezenie-karty" role="status" data-ostrzezenie={okno.ostrzezenie.rodzaj}>
          {okno.ostrzezenie.komunikat}
        </div>
      )}
      <div className="st-pozycje-head">
        <h2>Pozycje ({z.pozycje.length})</h2>
        {/* ponowna wysyłka bez pozycji: nie ma czego odhaczać */}
        {!(z.ponownaWysylka && z.pozycje.length === 0) && (
          <button type="button" className="btn st-btn-duzy" onClick={wszystko} disabled={okno.zajety}>
            Wszystko w koszyku
          </button>
        )}
      </div>
      {z.brakujace.length > 0 && (
        <div className="st-brakujace" role="status">
          <h2>Brakuje, nie pakuj ({z.brakujace.length})</h2>
          <ul>
            {z.brakujace.map((b) => (
              <li key={b.klucz}>
                <b>{ilosc(b.ilosc, b.jednostka)}</b> {b.nazwa}
                {b.dopisek ? <span className="st-muted"> {b.dopisek}</span> : null}
                {b.opcje?.length ? <span className="st-muted"> ({opcjeTekst(b.opcje, ', ')})</span> : null}
                {z.tryb === 'PRACA' && !okno.braki[b.klucz] && (
                  <button type="button" className="btn small" onClick={() => jednakWPaczce(b.orderLineId)} disabled={okno.zajety}>
                    Jednak jest w paczce
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="st-small">Reszta wychodzi w tej paczce. Brak zostaje u biura: dosłanie albo zwrot.</p>
          {z.tryb === 'PRACA' && (
            <>
              <div className="st-towar">
                <button type="button" className="btn st-btn-duzy" onClick={towarUzupelniony} disabled={okno.zajety || !!okno.sprawdzam} aria-busy={!!okno.sprawdzam}>
                  {okno.sprawdzam ? 'Sprawdzam…' : 'Towar uzupełniony'}
                </button>
                <span className="st-small">Towar przyjęty w programie magazynowym? System od razu sprawdzi stan i dołoży do paczki to, co już jest.</span>
              </div>
              {okno.towar && (
                <p className={`st-towar-wynik ${okno.towar.ton === 'blad' ? 'blad' : ''}`} role="status">
                  {okno.towar.tekst}
                </p>
              )}
              <p className="st-small">
                Masz ten towar w ręku? Kliknij „Jednak jest w paczce”: system dołoży go do paczki, jeśli jest na stanie. Gdy powie, że stanu nie ma, towar trzeba najpierw przyjąć w programie magazynowym i kliknąć „Towar uzupełniony” (odczyta stan od razu). Pełny odczyt wszystkich stanów: Produkty → „Synchronizuj stany” (
                <a href="/produkty" target="_blank" rel="noreferrer">
                  otwórz Produkty
                </a>
                ).
              </p>
            </>
          )}
        </div>
      )}
      <ul className="st-pozycje">
        {z.pozycje.map((p) => {
          const zeb = okno.zebrane[p.klucz] ?? 0
          const b = okno.braki[p.klucz]
          const max = p.ilosc - (b?.ilosc ?? 0)
          const gotowe = zeb + (b?.ilosc ?? 0) >= p.ilosc
          return (
            <li key={p.klucz} className={`st-poz ${gotowe ? (b ? 'brak' : 'gotowe') : ''}`}>
              <Miniatura zdjecie={p.zdjecie} zdjecieOferty={p.zdjecieOferty} />
              <div className="st-poz-lok mono">{p.lokalizacja ?? '—'}</div>
              <div className="st-poz-opis">
                <div className="st-poz-nazwa">
                  <b>{p.jednostka === 'g' ? `${p.ilosc} g` : `${p.ilosc} ×`}</b> {p.nazwa}
                </div>
                {zmienionaPoWydruku(okno, p) && (
                  <ul className="st-poz-opcje st-poz-zmienione" aria-label="Zmiana po wydruku">
                    <li>
                      <b>zmienione po wydruku</b>: pakuj według ekranu
                    </li>
                  </ul>
                )}
                {p.opcje?.length ? (
                  <ul className="st-poz-opcje" aria-label="Wybór klienta">
                    {p.opcje.map((o, i) => (
                      <li key={i}>
                        {o.name}: <b>{o.value}</b>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {p.dopisek && <div className="st-muted st-small">{p.dopisek}</div>}
                {p.sku && <div className="mono st-small st-muted">{p.sku}</div>}
                {b && (
                  <div className="st-poz-brak">
                    Na półce nie było: <b>{ilosc(b.ilosc, p.jednostka)}</b>
                    <button type="button" className="btn small" onClick={() => jednakJest(p.klucz)} disabled={okno.zajety}>
                      Jednak jest
                    </button>
                  </div>
                )}
              </div>
              <div className="st-poz-ster">
                <button type="button" className="st-krok" onClick={() => zmien(p.klucz, zeb - 1)} disabled={zeb <= 0 || okno.zajety} aria-label={`Mniej: ${p.nazwa}`}>
                  −
                </button>
                <span className={`st-ile ${p.ilosc !== 1 || p.jednostka === 'g' ? 'wiele' : ''}`} aria-live="polite">
                  <b>{zeb}</b> z {p.jednostka === 'g' ? `${p.ilosc} g` : p.ilosc}
                </span>
                <button type="button" className="st-krok" onClick={() => zmien(p.klucz, zeb + 1)} disabled={zeb >= max || okno.zajety} aria-label={`Więcej: ${p.nazwa}`}>
                  +
                </button>
                <button type="button" className="st-krok ok" onClick={() => zmien(p.klucz, max)} disabled={zeb >= max || okno.zajety} aria-label={`Wszystko: ${p.nazwa}`}>
                  ✓
                </button>
              </div>
              <div className="st-poz-nie">
                {!gotowe && p.productId && (
                  <button type="button" className="btn st-btn-nie" disabled={okno.zajety} onClick={() => setOkno((o) => (o ? { ...o, dialog: { klucz: p.klucz, etap: 'wybor', ilosc: Math.max(1, max - zeb) } } : o))}>
                    Nie ma w koszyku
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </>
  )
}

function Stopka({ okno, koszykWymagany, onWyczysc, onCofnij, onNie, onTak }: { okno: Okno; koszykWymagany: boolean; onWyczysc: () => void; onCofnij: () => void; onNie: () => void; onTak: () => void }) {
  const z = okno.z
  // 19.11.2026: „Spakowano” nie wymaga odhaczania pozycji; kliknięcie znaczy „wszystko w paczce” poza zgłoszonymi brakami
  // ponowna wysyłka zwróconej paczki: bez pozycji i bez koszyka, pakujący nadaje paczkę, która wróciła
  const cokolwiek = Boolean(z.ponownaWysylka) || z.pozycje.some((p) => p.ilosc - (okno.braki[p.klucz]?.ilosc ?? 0) > 0)
  const uwagiBrak = Boolean(z.komentarzKlienta || z.uwagiBiura) && !okno.uwagiOk
  const bezKoszyka = koszykWymagany && !z.koszyk && !z.ponownaWysylka
  // 03.12.2026: pozycje zmienione po wydruku karty to tylko ostrzeżenie; „Spakowano” działa bez ich odhaczania,
  // a podpowiedź na przycisku przypomina, żeby sprawdzić je według ekranu
  const zmienioneNieodhaczone = z.pozycje.some((p) => zmienionaPoWydruku(okno, p) && (okno.zebrane[p.klucz] ?? 0) + (okno.braki[p.klucz]?.ilosc ?? 0) < p.ilosc)
  const mozna = cokolwiek && !uwagiBrak && !bezKoszyka && !okno.zajety
  const podpowiedz = okno.zablokowane ? 'Nie pakuj' : okno.podglad ? 'Już spakowane' : !cokolwiek ? 'Nic do spakowania' : uwagiBrak ? 'Odhacz uwagi' : bezKoszyka ? 'Zeskanuj koszyk' : zmienioneNieodhaczone ? 'Sprawdź zmienione pozycje' : 'Wszystko w paczce'
  return (
    <footer className="st-stopka">
      <button type="button" className="btn st-btn-duzy" onClick={onWyczysc} disabled={okno.zajety}>
        Wyczyść
      </button>
      <button type="button" className="btn st-btn-duzy" onClick={onCofnij} disabled={!okno.historia.length || okno.zajety}>
        Cofnij
      </button>
      <button type="button" className="btn danger st-btn-duzy" onClick={onNie} disabled={okno.zajety}>
        Nie spakowano
      </button>
      <button type="button" className="btn primary st-btn-duzy st-btn-tak" onClick={onTak} disabled={!mozna}>
        Spakowano
        <small>{podpowiedz}</small>
      </button>
    </footer>
  )
}

function WyborGabarytu({ z, zebrane, zajety, onWybierz, onWroc }: { z: ZamowienieEkranu; zebrane: Record<string, number>; zajety: boolean; onWybierz: (g: Gabaryt, recznie: boolean) => void; onWroc: () => void }) {
  const [recznie, setRecznie] = useState(false)
  const lista = gabarytyDla(z.carrier)
  const { gabaryt: zOceny, ostrzezenie } = ocenaGabarytu(
    z.carrier,
    z.pozycje.map((p) => ({ ilosc: zebrane[p.klucz] ?? 0, jednostka: p.jednostka, wymiaryCm: p.wymiaryCm ?? null })),
  )
  const zHistorii = lista.length > 1 && !z.maBrak && !z.brakujace.length && z.pozycje.every((p) => (zebrane[p.klucz] ?? 0) === p.ilosc)
    && z.gabarytZHistorii && lista.includes(z.gabarytZHistorii) ? z.gabarytZHistorii : null
  const hint = zHistorii ?? zOceny
  return (
    <div className="st-gabaryt">
      <h2>Gabaryt paczki — {z.przewoznik}</h2>
      <p className="st-muted">Jedno dotknięcie zapisuje „spakowane{z.tryb === 'CIEN' ? ' próbnie' : ''}”. {zHistorii ? 'Podpowiedź z ostatniej udanej wysyłki takiego samego zestawu i dostawy.' : 'Podpowiedź z wymiarów produktów, a gdy któryś ich nie ma, z liczby rzeczy w paczce.'}</p>
      {ostrzezenie && (
        <p className="st-uwaga" role="alert">
          {ostrzezenie}
        </p>
      )}
      {z.tryb !== 'CIEN' && <label className="checkrow"><input type="checkbox" checked={recznie} disabled={zajety} onChange={e => setRecznie(e.target.checked)} />Pomiń automatyczne nadanie tej paczki. Po spakowaniu wybiorę usługę i wymiary.</label>}
      <div className="st-gabaryty">
        {lista.map((g) => (
          <button key={g} type="button" className={`st-gab ${g === hint ? 'hint' : ''}`} onClick={() => onWybierz(g, recznie)} disabled={zajety}>
            <b>{GABARYTY[g]}</b>
            {g === hint && <small>{zHistorii ? 'Z historii' : 'podpowiedź'}</small>}
          </button>
        ))}
      </div>
      <button type="button" className="btn st-btn-duzy" onClick={onWroc} disabled={zajety}>
        ← Wróć do pozycji
      </button>
    </div>
  )
}

function Podsumowanie({ sesja, onWroc, wrocNapis, linkDoKolejki = false }: { sesja: PozycjaSesji[]; onWroc: () => void; wrocNapis: string; linkDoKolejki?: boolean }) {
  const p = podsumowanieSesji(sesja)
  return (
    <div className="st-zapisane" role="status">
      <h2>Koniec sesji</h2>
      <p>
        Spakowane: <b>{p.spakowane}</b> · z brakiem: <b>{p.zBrakiem}</b> · pominięte: <b>{p.pominiete}</b>
      </p>
      {sesja.some((s) => s.stan === 'nie_spakowano') && <p className="st-muted st-small">Zamówienie „nie spakowano” otworzysz ponownie z listy zamówień.</p>}
      {sesja.every((s) => s.tryb === 'CIEN') && <p className="st-muted st-small">Pakowanie próbne: zamówienia, rezerwacje i stan bez zmian.</p>}
      <div className="st-zapisane-akcje">
        {linkDoKolejki && (
          <a className="btn primary st-btn-duzy" href="/pakowanie">
            Wróć do kolejki
          </a>
        )}
        <button type="button" className={`btn st-btn-duzy ${linkDoKolejki ? '' : 'primary'}`} onClick={onWroc}>
          {wrocNapis}
        </button>
      </div>
    </div>
  )
}

function Zapisane({ tekst, naSucho, odliczanie, onZostan, onWroc, wrocNapis, onDalej }: { tekst: string; naSucho: boolean; odliczanie: number | null; onZostan: () => void; onWroc: () => void; wrocNapis: string; onDalej?: () => void }) {
  return (
    <div className="st-zapisane" role="status">
      <h2>Zapisane ✓</h2>
      <p>{tekst}</p>
      {naSucho && <p className="st-muted st-small">Pakowanie próbne: zamówienie, rezerwacje i stan bez zmian.</p>}
      <div className="st-zapisane-akcje">
        {odliczanie !== null && (
          <button type="button" className="btn st-btn-duzy" onClick={onZostan}>
            Zostań tutaj ({odliczanie})
          </button>
        )}
        {onDalej && (
          <button type="button" className="btn primary st-btn-duzy" onClick={onDalej}>
            Następne zamówienie
          </button>
        )}
        <button type="button" className={`btn st-btn-duzy ${onDalej ? '' : 'primary'}`} onClick={onWroc}>
          {wrocNapis}
        </button>
      </div>
    </div>
  )
}

function Okienko({
  okno,
  setOkno,
  onBrak,
  onNie,
  onWyczysc,
}: {
  okno: Okno
  setOkno: React.Dispatch<React.SetStateAction<Okno | null>>
  onBrak: (klucz: string, ile: number) => void
  onNie: () => void
  onWyczysc: () => void
}) {
  const d = okno.dialog!
  const zamknij = () => setOkno((o) => (o ? { ...o, dialog: null } : o))
  if (d.etap === 'nie_spakowano' || d.etap === 'wyczysc') {
    return (
      <div className="st-modal" role="alertdialog" aria-modal="true" aria-labelledby="h-dlg">
        <div className="st-modal-box">
          <h2 id="h-dlg">{d.etap === 'nie_spakowano' ? `${okno.z.numer}: nie spakowano?` : 'Wyczyścić zebrane?'}</h2>
          <p className="st-muted">
            {d.etap === 'nie_spakowano'
              ? okno.z.tryb === 'PRACA' ? 'Koszyk wraca, zamówienie czeka. Zgłoszony brak zostaje w zamówieniu.' : 'Zapis „Nie spakowano” w ćwiczeniu. „Na półce nie było” zostaje na liście „Do poprawy w wFirmie”.'
              : 'Zebrane wracają do zera, „na półce nie było” z tego zamówienia znika z listy „Do poprawy”.'}
          </p>
          <div className="st-modal-akcje">
            <button type="button" className="btn st-btn-duzy" onClick={zamknij} autoFocus>
              Wróć
            </button>
            <button type="button" className="btn danger st-btn-duzy" onClick={d.etap === 'nie_spakowano' ? onNie : onWyczysc} disabled={okno.zajety}>
              {d.etap === 'nie_spakowano' ? 'Nie spakowano' : 'Wyczyść'}
            </button>
          </div>
        </div>
      </div>
    )
  }
  const p = okno.z.pozycje.find((x) => x.klucz === d.klucz)
  if (!p) return null
  const max = p.ilosc - (okno.zebrane[p.klucz] ?? 0)
  return (
    <div className="st-modal" role="alertdialog" aria-modal="true" aria-labelledby="h-dlg">
      <div className="st-modal-box">
        <h2 id="h-dlg">Nie ma w koszyku: {p.nazwa}</h2>
        {d.etap === 'wybor' ? (
          <div className="st-modal-akcje pion">
            <button type="button" className="btn st-btn-duzy" onClick={zamknij} autoFocus>
              Doniosę z półki
            </button>
            <button type="button" className="btn danger st-btn-duzy" onClick={() => setOkno((o) => (o ? { ...o, dialog: { ...d, etap: 'ilosc' } } : o))}>
              Na półce nie było
            </button>
          </div>
        ) : (
          <>
            <p className="st-muted">{okno.z.tryb === 'PRACA' ? 'Ile nie było na półce? Brak zapisze się w zamówieniu i zdejmie rezerwację; biuro zdecyduje, co dalej.' : 'Ile nie było na półce? Pozycja trafi od razu na listę „Do poprawy w wFirmie”. Rezerwacji i stanu ćwiczenie nie zmienia.'}</p>
            <div className="st-poz-ster st-modal-ile">
              <button type="button" className="st-krok" onClick={() => setOkno((o) => (o ? { ...o, dialog: { ...d, ilosc: Math.max(1, d.ilosc - 1) } } : o))} disabled={d.ilosc <= 1} aria-label="Mniej">
                −
              </button>
              <span className="st-ile wiele">
                <b>{d.ilosc}</b> z {p.jednostka === 'g' ? `${max} g` : max}
              </span>
              <button type="button" className="st-krok" onClick={() => setOkno((o) => (o ? { ...o, dialog: { ...d, ilosc: Math.min(max, d.ilosc + 1) } } : o))} disabled={d.ilosc >= max} aria-label="Więcej">
                +
              </button>
            </div>
            <div className="st-modal-akcje">
              <button type="button" className="btn st-btn-duzy" onClick={zamknij} autoFocus>
                Jednak jest
              </button>
              <button type="button" className="btn danger st-btn-duzy" onClick={() => onBrak(p.klucz, d.ilosc)} disabled={okno.zajety || max < 1}>
                Na półce nie było: {ilosc(d.ilosc, p.jednostka)}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
