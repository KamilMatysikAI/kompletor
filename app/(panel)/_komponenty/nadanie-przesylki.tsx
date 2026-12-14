'use client'
// Przyciski przesyłki: „Utwórz przesyłkę” z gabarytem (odpowiednik zdarzeń BL „InPost Gabaryt A/B/C”,
// „Kurier DPD”), druk etykiety na stanowisku od razu po utworzeniu, „Sprawdź u przewoźnika” przy wyniku niejasnym,
// „Pobierz etykietę” i ponowny druk bez drugiej przesyłki. Ten sam komponent na karcie zamówienia i na stanowisku
// pakowania po „Spakowane”. Przy wyłączonym nadawaniu przyciski są widoczne, nieaktywne, z powodem pod spodem.
// na komponentach app/ui (Przycisk, Odznaka, ListaOpisowa, Baner, Zaawansowane, WyborJednej).
// ostrzeżenia do potwierdzenia to krok „Sprawdź przed nadaniem” z polami wyboru przed pierwszym kliknięciem.
import { useCallback, useEffect, useState, useTransition } from 'react'
import { Baner, ListaOpisowa, Odznaka, PoleTekstowe, Przelacznik, Przycisk, PrzyciskPotwierdz, Wybor, WyborJednej, Zaawansowane } from '@/app/ui'
import { ReczneNadanie, type UslugiNadania } from './reczne-nadanie'
import type { RecznaPaczka } from '@/lib/wysylka/profil-paczki'
import { uslugiNadaniaAkcja, wybierzUslugeAkcja, anulujPrzesylkeAkcja, pobierzEtykieteAkcja, poprawNumerRecznieAkcja, rozstrzygnijPrzesylkeAkcja, sprawdzPrzesylkeAkcja, stanNadania, utworzPrzesylkeAkcja, wpiszNumerRecznieAkcja, wycofajReczneAkcja, type StanNadania, type WynikPrzyciskuPrzesylki } from '../zamowienia/[id]/akcje-przesylka'
import type { PoprzedniaPrzesylka } from '@/lib/wysylka/poprzednia'
import { DrukujNaStanowisku, useStanowiskaDruku } from './druk'
import { NumerNadania } from './numer-nadania'
import { PodzialAdresuAi } from './podzial-adresu-ai'
import { poleFormularzaZKomunikatu } from '@/lib/wysylka/allegro-pola'
import { idFormularzaPoprawki, naPoprawkeAdresu, otworzPoprawkeAdresu } from './poprawka-adresu-zdarzenie'
import { naPrzeliczeniePrzesylki } from './przeliczenie-przesylki-zdarzenie'

const KLUCZ_STANOWISKA = 'kompletor-druk-stanowisko'
/** Co ile karta pyta o stan przesyłki, która się tworzy (wynik z workera pojawia się bez F5). */
const ODSWIEZANIE_W_TOKU_MS = 3_000

/** zdarzenie okna po udanej poprawce adresu albo punktu (w `poprawka-adresu-zdarzenie.ts`). */
export { ogloszPoprawkeAdresu } from './poprawka-adresu-zdarzenie'

const STAN: Record<string, { tekst: string; ton: 'info' | 'sukces' | 'ostrzezenie' | 'blad' | 'neutralny' }> = {
  TWORZENIE: { tekst: 'Tworzy się u przewoźnika', ton: 'info' },
  UTWORZONA: { tekst: 'Utworzona', ton: 'sukces' },
  NIEJEDNOZNACZNA: { tekst: 'Do sprawdzenia u przewoźnika', ton: 'ostrzezenie' },
  BLAD: { tekst: 'Nie utworzono', ton: 'blad' },
  ANULOWANA: { tekst: 'Anulowana', ton: 'neutralny' },
}

/** etykieta pola formularza poprawki do przycisku („Popraw pole Firma”). */
const ETYKIETA_POLA: Record<string, string> = { imie: 'Imię i nazwisko', firma: 'Firma', ulica: 'Ulica', dom: 'Numer domu', kod: 'Kod pocztowy', miasto: 'Miasto', telefon: 'Telefon', punkt: 'Punkt odbioru' }

/**
 * pole formularza „Popraw adres…”, do którego prowadzi przycisk przy tekście; null = tekst nie wskazuje pola
 * odbiorcy albo na tym ekranie formularza nie ma (stanowisko pakowania, brak prawa do danych klientów, tryb podglądu).
 */
export function poleDoPrzycisku(tekst: string | null | undefined, formularzJest: boolean): string | null {
  if (!formularzJest) return null
  const pole = poleFormularzaZKomunikatu(tekst)
  return pole && ETYKIETA_POLA[pole] ? pole : null
}

/** przycisk otwierający formularz poprawki odbiorcy na polu wskazanym w komunikacie. */
function PrzyciskPoprawPola({ orderId, pole }: { orderId: string; pole: string }) {
  return (
    <Przycisk rozmiar="sm" onClick={() => otworzPoprawkeAdresu(orderId, pole)}>
      Popraw pole {ETYKIETA_POLA[pole]}
    </Przycisk>
  )
}

/** linia o poprzedniej przesyłce paczki (anulowanej albo oznaczonej jako niepowstała). */
function tekstPoprzedniej(p: PoprzedniaPrzesylka): string {
  const kiedy = new Date(p.kiedy).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  const kto = p.kto ? ` (${p.kto}, ${kiedy})` : ` (${kiedy})`
  return p.recznie
    ? `Poprzednią przesyłkę tej paczki oznaczono ręcznie jako niepowstałą${kto}. Jeśli nie masz pewności, sprawdź w panelu przewoźnika, zanim utworzysz nową.`
    : `Poprzednią przesyłkę tej paczki anulowano u przewoźnika${kto}.`
}

/** ostrzeżenia z podglądu i z odpowiedzi nadania bez powtórzeń (kod jest kluczem; nowszy tekst wygrywa). */
export function polaczPotwierdzenia(...listy: readonly { kod: string; tekst: string }[][]): { kod: string; tekst: string }[] {
  const m = new Map<string, { kod: string; tekst: string }>()
  for (const l of listy) for (const o of l) m.set(o.kod, { kod: o.kod, tekst: o.tekst })
  return [...m.values()]
}

/**
 * co idzie z kliknięciem „Potwierdzam i tworzę przesyłkę”. Tylko kody widoczne w kroku, każdy
 * z tekstem, który człowiek zaznaczył; nadanie przyjmuje kod tylko przy tym samym tekście w świeżym liczeniu (inna waga,
 * inna kwota pobrania = nowy tekst do zaznaczenia).
 */
export function potwierdzeniaDoWyslania(widoczne: readonly { kod: string; tekst: string }[], zaznaczone: readonly string[]): { kod: string; tekst: string }[] {
  return widoczne.filter((d) => zaznaczone.includes(d.kod)).map((d) => ({ kod: d.kod, tekst: d.tekst }))
}

/** Po odmowie nadania: kody, które nadanie zwróciło do potwierdzenia, tracą zaznaczenie (ich tekst mógł się zmienić). */
export function zaznaczeniaPoOdmowie(zaznaczone: readonly string[], zwrocone: readonly { kod: string }[] | undefined): string[] {
  return zaznaczone.filter((k) => !zwrocone?.some((d) => d.kod === k))
}

const kiedyKrotko = (d: Date | string) => new Date(d).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

/** Pola numeru i przewoźnika paczki nadanej poza Kompletorem (wpis i poprawka). */
function PolaRecznej({ id, przewoznicy, numer, przewoznik, wymagaWyboru, wspolnaPaczka }: { id: string; przewoznicy: { carrier: string; nazwa: string }[]; numer?: string | null; przewoznik?: string; wymagaWyboru: boolean; wspolnaPaczka: boolean }) {
  // „Wysyłam z Allegro”: bez domyślnego przewoźnika (Allegro nie przyjmie numeru z przewoźnikiem „Allegro”), „inny” jawnie
  const opcje = wymagaWyboru
    ? [{ wartosc: '', etykieta: 'wybierz przewoźnika paczki…', wylaczona: true }, ...przewoznicy.map((x) => ({ wartosc: x.carrier, etykieta: x.nazwa })), { wartosc: 'BRAK', etykieta: 'inny przewoźnik (sam numer, bez linku śledzenia)' }]
    : [{ wartosc: '', etykieta: 'inny przewoźnik (sam numer, bez linku śledzenia)' }, ...przewoznicy.map((x) => ({ wartosc: x.carrier, etykieta: x.nazwa }))]
  const domyslny = przewoznik === 'BRAK' ? (wymagaWyboru ? 'BRAK' : '') : przewoznicy.some((x) => x.carrier === przewoznik) ? przewoznik! : ''
  return (
    <>
      <PoleTekstowe id={`rn-numer-${id}`} etykieta="Numer nadania z etykiety paczki" name="numer" required defaultValue={numer ?? ''} maxLength={40} autoComplete="off" spellCheck={false} pattern="[A-Za-z0-9\- ]*" className="mono" />
      <Wybor
        id={`rn-przewoznik-${id}`}
        etykieta="Przewoźnik paczki"
        name="przewoznik"
        required={wymagaWyboru}
        pomoc={wymagaWyboru ? 'Wysyłka „Wysyłam z Allegro”, a paczka wyszła poza Allegro: wybierz przewoźnika, którym ją nadano.' : undefined}
        defaultValue={domyslny}
        opcje={opcje}
      />
      {wspolnaPaczka && <Przelacznik id={`rn-wspolna-${id}`} etykieta="Tak, to wspólna paczka z tamtym zamówieniem" name="wspolnaPaczka" />}
    </>
  )
}

export function zapamietaneStanowisko(lista: { id: string }[] | null): string | null {
  if (!lista?.length) return null
  let z: string | null = null
  try {
    z = window.localStorage.getItem(KLUCZ_STANOWISKA)
  } catch {
    // bez localStorage — pierwsze stanowisko
  }
  return lista.some((s) => s.id === z) ? z : lista[0]!.id
}

export function NadaniePrzesylki({
  orderId,
  poczatkowy,
  sposob,
  gabarytZPakowania,
  onStart,
  onOperacja,
  kontrolaDruku = false,
  podzialAdresu = false,
}: {
  orderId: string
  poczatkowy?: StanNadania | null
  sposob?: string
  gabarytZPakowania?: string | null
  /** stanowisko zatrzymuje odliczanie powrotu do skanu, gdy zaczyna się akcja przesyłki. */
  onStart?: () => void
  onOperacja?: (etap: 'start' | 'wynik' | 'przerwane') => boolean | void
  kontrolaDruku?: boolean
  /** stanowisko pakowania — przy nieudanej przesyłce „Podpowiedz podział adresu” (karta ma go w bloku „Przesyłka”). */
  podzialAdresu?: boolean
}) {
  const [stan, setStan] = useState<StanNadania | null | undefined>(poczatkowy)
  const [poprzedniSposob, setPoprzedniSposob] = useState(sposob)
  const [wynik, setWynik] = useState<WynikPrzyciskuPrzesylki | null>(null)
  const [potwierdzone, setPotwierdzone] = useState<string[]>([])
  const [uslugi, setUslugi] = useState<UslugiNadania | null>(null)
  const [paczki, setPaczki] = useState<string[] | null>(null)
  if (sposob !== poprzedniSposob) {
    setPoprzedniSposob(sposob)
    setStan(poczatkowy)
    setPotwierdzone([])
    setPaczki(null)
    if (uslugi?.obecna !== sposob) {
      setUslugi(null)
      setWynik(null)
    }
  }
  const [pending, startTransition] = useTransition()
  const start = useCallback((f: () => Promise<void>) => {
    if (onOperacja?.('start') === false) return
    onStart?.()
    startTransition(async () => {
      try {
        await f()
        onOperacja?.('wynik')
      } catch (e) {
        if (!onOperacja) throw e
        onOperacja('przerwane')
      }
    })
  }, [onStart, onOperacja])
  const stanowiska = useStanowiskaDruku()
  // formularz „Popraw adres…” jest tylko na karcie zamówienia (z prawem do danych klientów, poza trybem
  // podglądu); przycisk do pola pokazujemy, gdy on naprawdę jest na stronie. Formularz bywa dorenderowany
  // później niż ten blok, więc obserwator drzewa strony sprawdza go przy każdej zmianie (jedno `getElementById`)
  const [formularzJest, setFormularzJest] = useState(false)
  useEffect(() => {
    const sprawdz = () => setFormularzJest(!!document.getElementById(idFormularzaPoprawki(orderId)))
    sprawdz()
    if (typeof MutationObserver === 'undefined') return
    const obserwator = new MutationObserver(sprawdz)
    obserwator.observe(document.body, { childList: true, subtree: true })
    return () => obserwator.disconnect()
  }, [orderId])

  const odswiez = useCallback(() => startTransition(async () => {
    try {
      setStan(await stanNadania(orderId))
    } catch (e) {
      if (!onOperacja) throw e
      onOperacja('przerwane')
    }
  }), [orderId, onOperacja])
  useEffect(() => {
    if (poczatkowy === undefined) odswiez()
  }, [poczatkowy, odswiez])
  // `poczatkowy` liczy się tylko przy montażu, więc po poprawce adresu blok trzymał stary powód blokady i stary
  // komunikat „Utwórz przesyłkę” aż do F5. Po sygnale z formularza poprawki: świeży stan z serwera, bez starego komunikatu.
  useEffect(
    () =>
      naPoprawkeAdresu(orderId, () => {
        setWynik(null)
        odswiez()
      }),
    [orderId, odswiez],
  )
  // po „Policz przesyłkę” albo odmowie automatu na stanowisku stare zaznaczenia i stare
  // teksty znikają; krok pokazuje świeże ostrzeżenia (z serwera albo z odmowy nadania)
  useEffect(
    () =>
      naPrzeliczeniePrzesylki(orderId, (p) => {
        setPotwierdzone([])
        setWynik(p.doPotwierdzenia?.length ? { blad: null, info: null, doPotwierdzenia: p.doPotwierdzenia } : null)
        odswiez()
      }),
    [orderId, odswiez],
  )

  // przesyłka w tworzeniu (np. GLS i Poczta Polska nadają w workerze): stan z serwera co kilka sekund, do wyniku
  // albo do progu zawieszenia (wtedy „Sprawdź u przewoźnika”); bez `startTransition`, żeby przyciski nie migały
  const wToku = !!stan?.przesylka?.wToku
  useEffect(() => {
    if (!wToku) return
    let zywy = true
    const t = setInterval(() => {
      void stanNadania(orderId).then((s) => {
        if (zywy) setStan(s)
      }).catch(() => {
        if (zywy) onOperacja?.('przerwane')
      })
    }, ODSWIEZANIE_W_TOKU_MS)
    return () => {
      zywy = false
      clearInterval(t)
    }
  }, [wToku, orderId, onOperacja])

  if (!stan || stan.nieDotyczy) return null
  const poleWyniku = poleDoPrzycisku(wynik?.blad, formularzJest)
  const aktywnaPrzesylka = !!stan.przesylka && stan.przesylka.stan !== 'BLAD' && stan.przesylka.stan !== 'ANULOWANA'
  // numer wpisany przy „Wysłane” sprzed przesyłek ręcznych: zastępuje starą nieudaną próbę (zostaje w historii zamówienia)
  const zeZdarzenia = !aktywnaPrzesylka ? (stan.reczna?.zeZdarzenia ?? null) : null
  const p = zeZdarzenia ? null : stan.przesylka
  const polePowodu = poleDoPrzycisku(p?.stan === 'BLAD' ? p.blad : null, formularzJest)
  const aktywna = aktywnaPrzesylka || !!zeZdarzenia
  const reczna = p?.stan === 'UTWORZONA' ? p.reczna : null
  const wpis = stan.reczna?.wpis ?? null
  const gabaryty = gabarytZPakowania ? stan.gabaryty.filter((g) => g.kod === gabarytZPakowania || g.kod.startsWith('profil_')) : stan.gabaryty
  const lista = gabaryty.length ? gabaryty : [{ kod: '', nazwa: stan.modul ?? 'przewoźnik' }]
  const kartony = lista.filter((g) => g.kod.startsWith('profil_'))
  const wybrane = stan.wielopaczka ? paczki : null
  const standardowe = lista.filter((g) => !g.kod.startsWith('profil_'))
  // ostrzeżenia do potwierdzenia jako zwykły krok przed nadaniem (z podglądu od razu, z odpowiedzi nadania,
  // gdy podgląd się zestarzał), a nie odmowa po pierwszym kliknięciu
  const doPotwierdzenia = aktywna || stan.powod ? [] : polaczPotwierdzenia(uslugi ? [] : stan.doPotwierdzenia ?? [], wynik?.doPotwierdzenia ?? [])
  const brakZaznaczen = doPotwierdzenia.some((d) => !potwierdzone.includes(d.kod))
  const noweDoPotwierdzenia = !!wynik?.doPotwierdzenia?.length

  const utworz = (gabaryt: string, dodatkoweGabaryty?: string[], recznaPaczka?: RecznaPaczka) =>
    start(async () => {
      const wysylane = potwierdzeniaDoWyslania(doPotwierdzenia, potwierdzone)
      const w = await utworzPrzesylkeAkcja(orderId, gabaryt || null, wysylane.map((d) => d.kod), zapamietaneStanowisko(stanowiska), wysylane, dodatkoweGabaryty, recznaPaczka)
      setWynik(w)
      const s = await stanNadania(orderId)
      setStan(s)
      if (s?.przesylka && s.przesylka.stan !== 'BLAD') {
        setPaczki(null)
        setUslugi(null)
      }
      // po utworzeniu przesyłki zaznaczenia nie przechodzą na następną (np. po anulowaniu)
      if (s?.przesylka && s.przesylka.stan !== 'BLAD' && s.przesylka.stan !== 'ANULOWANA') setPotwierdzone([])
      else setPotwierdzone((x) => zaznaczeniaPoOdmowie(x, w.doPotwierdzenia))
    })
  const reczne = (klucz?: string) => {
    onStart?.()
    startTransition(async () => {
      const w = klucz ? await wybierzUslugeAkcja(orderId, klucz) : null
      setWynik(w)
      if (w?.blad) return
      if (klucz) setStan(await stanNadania(orderId))
      const listaUslug = await uslugiNadaniaAkcja(orderId)
      if (!listaUslug) setWynik({ blad: 'Nie udało się wczytać usług dla zamówienia.', info: null })
      setUslugi(listaUslug)
      setPotwierdzone([])
    })
  }
  const przyciskiStandardowe = (
    <div className="ui-akcje-lista np-utworz">
      {standardowe.map((g) => (
        <Przycisk key={g.kod || 'jeden'} className={g.kod === stan.gabarytZHistorii ? 'np-z-historii' : undefined} wariant="glowny" ladowanie={pending} powodWylaczenia={stan.powod ?? (brakZaznaczen ? 'Najpierw zaznacz pola w „Sprawdź przed nadaniem”.' : null)} onClick={() => utworz(g.kod)}>
          {doPotwierdzenia.length ? `Potwierdzam i tworzę przesyłkę: ${g.nazwa}` : `Utwórz przesyłkę: ${g.nazwa}`}
          {g.kod === stan.gabarytZHistorii && <Odznaka ton="info" rozmiar="sm">Z historii</Odznaka>}
        </Przycisk>
      ))}
    </div>
  )

  const sprawdz = () =>
    start(async () => {
      setWynik(await sprawdzPrzesylkeAkcja(orderId, p!.id))
      setStan(await stanNadania(orderId))
    })
  const rozstrzygnij = (form: FormData) =>
    start(async () => {
      setWynik(await rozstrzygnijPrzesylkeAkcja(orderId, p!.id, String(form.get('wariant') ?? ''), String(form.get('numer') ?? '')))
      setStan(await stanNadania(orderId))
    })
  const anuluj = () =>
    start(async () => {
      setWynik(await anulujPrzesylkeAkcja(orderId, p!.id))
      setPotwierdzone([])
      setStan(await stanNadania(orderId))
    })
  const wpiszRecznie = (form: FormData) =>
    start(async () => {
      setWynik(await wpiszNumerRecznieAkcja(orderId, form))
      setPotwierdzone([])
      setStan(await stanNadania(orderId))
    })
  const poprawRecznie = (form: FormData) =>
    start(async () => {
      setWynik(await poprawNumerRecznieAkcja(orderId, p!.id, form))
      setStan(await stanNadania(orderId))
    })
  const wycofajRecznie = () =>
    start(async () => {
      setWynik(await wycofajReczneAkcja(orderId, p!.id))
      setStan(await stanNadania(orderId))
    })
  const pobierz = () =>
    start(async () => {
      setWynik(await pobierzEtykieteAkcja(orderId, p!.id))
      setStan(await stanNadania(orderId))
    })

  return (
    <div className="stack">
      {zeZdarzenia && (
        <ListaOpisowa
          pozycje={[
            { klucz: 'stan', etykieta: 'Przesyłka', wartosc: <Odznaka ton="info" rozmiar="sm">Nadana poza Kompletorem</Odznaka> },
            { klucz: 'przewoznik', etykieta: 'Przewoźnik', wartosc: zeZdarzenia.przewoznik },
            { klucz: 'numer', etykieta: 'Numer nadania', wartosc: <NumerNadania numer={zeZdarzenia.numer} href={zeZdarzenia.link} className="mono" /> },
            { klucz: 'kto', etykieta: 'Wpisano', wartosc: <span className="small">przy „Wysłane”{zeZdarzenia.kto ? `, ${zeZdarzenia.kto}` : ''} · {kiedyKrotko(zeZdarzenia.kiedy)}</span> },
          ]}
        />
      )}
      {p && reczna && (
        <ListaOpisowa
          pozycje={[
            { klucz: 'stan', etykieta: 'Przesyłka', wartosc: <Odznaka ton="info" rozmiar="sm">Nadana poza Kompletorem</Odznaka> },
            { klucz: 'przewoznik', etykieta: 'Przewoźnik', wartosc: reczna.przewoznik },
            { klucz: 'numer', etykieta: 'Numer nadania', wartosc: p.numer ? <NumerNadania numer={p.numer} href={p.link} className="mono" /> : <span className="mono">—</span> },
            ...(p.uKuriera?.nazwa ? [{ klucz: 'kurier', etykieta: 'U przewoźnika', wartosc: <span>{p.uKuriera.nazwa} <span className="small muted">· {kiedyKrotko(p.uKuriera.kiedy)}</span></span> }] : []),
            { klucz: 'kto', etykieta: 'Wpisano', wartosc: <span className="small">{reczna.kto ? `${reczna.kto} · ` : ''}{kiedyKrotko(reczna.kiedy)}</span> },
            { klucz: 'etykieta', etykieta: 'Etykieta', wartosc: <span className="small muted">bez etykiety z Kompletora (paczka nadana u przewoźnika)</span> },
          ]}
        />
      )}
      {p && !reczna && (
        <ListaOpisowa
          pozycje={[
            {
              klucz: 'stan',
              etykieta: 'Przesyłka',
              wartosc: (
                <>
                  <Odznaka ton={STAN[p.stan]?.ton ?? 'neutralny'} rozmiar="sm">
                    {STAN[p.stan]?.tekst ?? p.stan}
                  </Odznaka>
                  {p.gabaryt ? <span className="small muted"> · {p.gabaryt}</span> : null}
                </>
              ),
            },
            { klucz: 'numer', etykieta: 'Numer nadania', wartosc: p.numer ? <NumerNadania numer={p.numer} href={p.link} className="mono" /> : <span className="mono">—</span> },
            ...(p.numeryPodpaczek ?? []).slice(1).map((numer, i) => ({
              klucz: `podpaczka-${i}`, etykieta: `Karton ${i + 2}`,
              wartosc: numer ? <NumerNadania numer={numer} href={null} className="mono" /> : 'Brak osobnego numeru',
            })),
            ...(p.uKuriera?.nazwa
              ? [{ klucz: 'kurier', etykieta: 'U przewoźnika', wartosc: <span>{p.uKuriera.nazwa} <span className="small muted">· {new Date(p.uKuriera.kiedy).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' })}</span></span> }]
              : []),
            { klucz: 'etykieta', etykieta: 'Etykieta', wartosc: p.etykieta ? 'pobrana od przewoźnika' : p.stan === 'UTWORZONA' ? (p.etykietaBlad ?? 'jeszcze niepobrana') : '—' },
            ...(p.blad && p.stan !== 'UTWORZONA'
              ? [
                {
                  klucz: 'powod',
                  // nieudana próba zostaje na karcie obok nowego podglądu: z etykietą i godziną, żeby nie wyglądała na bieżący błąd
                  etykieta: p.stan === 'BLAD' ? 'Powód poprzedniej próby' : 'Powód',
                  wartosc: (
                    <>
                      <span className="small">
                        {p.stan === 'BLAD' && p.bladKiedy ? <span className="muted">{kiedyKrotko(p.bladKiedy)} · </span> : null}
                        {p.blad}
                      </span>
                      {/* odmowa wskazała pole odbiorcy: przycisk otwiera formularz poprawki na tym polu */}
                      {polePowodu && !poleWyniku && (
                        <div className="kz-odstep-gora">
                          <PrzyciskPoprawPola orderId={orderId} pole={polePowodu} />
                        </div>
                      )}
                    </>
                  ),
                },
              ]
            : []),
            ...(p.uwaga && p.stan === 'UTWORZONA' ? [{ klucz: 'uwaga', etykieta: 'Uwaga przewoźnika', wartosc: <span className="small">{p.uwaga}</span> }] : []),
          ]}
        />
      )}

      {p?.wToku && (
        <p className="small" role="status">
          Tworzę przesyłkę i sprawdzam u przewoźnika. Wynik pojawi się tu sam.
        </p>
      )}

      {!aktywna && doPotwierdzenia.length > 0 && (
        <fieldset className="np-sprawdz stack" aria-describedby={`np-sprawdz-${orderId}`}>
          <legend className="small">
            <b>Sprawdź przed nadaniem</b>
          </legend>
          <p id={`np-sprawdz-${orderId}`} className="small muted">
            {noweDoPotwierdzenia ? 'Przesyłka czeka na Twoje potwierdzenie (nic jeszcze nie zostało nadane). ' : ''}Zaznacz każde pole, potem utwórz przesyłkę.
          </p>
          {doPotwierdzenia.map((o) => (
            <label key={o.kod} className="checkrow must">
              <input
                type="checkbox"
                id={`np-potw-${orderId}-${o.kod}`}
                checked={potwierdzone.includes(o.kod)}
                onChange={(e) => setPotwierdzone((x) => (e.target.checked ? [...new Set([...x, o.kod])] : x.filter((k) => k !== o.kod)))}
              />
              <span>{o.tekst}</span>
            </label>
          ))}
          {/* ostrzeżenie o za długim polu odbiorcy: poprawka zamiast potwierdzania */}
          {[...new Set(doPotwierdzenia.map((o) => poleDoPrzycisku(o.tekst, formularzJest)).filter((x): x is string => !!x))].map((pole) => (
            <div key={pole}>
              <PrzyciskPoprawPola orderId={orderId} pole={pole} />
            </div>
          ))}
        </fieldset>
      )}

      {!aktywna && (
        <>
          {uslugi ? (
            <ReczneNadanie key={uslugi.obecna} orderId={orderId} uslugi={uslugi} modul={stan.modul} dostepna={!!stan.recznaDostepna}
              pending={pending} blokada={stan.powod ?? (brakZaznaczen ? 'Potwierdź ostrzeżenia przed nadaniem.' : null)}
              zmien={reczne} nadaj={paczka => utworz('', undefined, paczka)}
              wroc={() => { setUslugi(null); setWynik(null); setPotwierdzone([]) }} />
          ) : (
            <>
              {wybrane && (
                <fieldset className="stack">
                  <legend>Jedno nadanie, kilka kartonów</legend>
                  <p className="small">Kliknij karton, aby dodać go do przesyłki. Pobranie dotyczy całego nadania.</p>
                  <div className="ui-akcje-lista">
                    {kartony.map(g => <Przycisk key={g.kod} disabled={pending} onClick={() => setPaczki([...wybrane, g.kod])}>Dodaj {g.nazwa}</Przycisk>)}
                  </div>
                  <ol>
                    {wybrane.map((kod, i) => (
                      <li key={i}>
                        {kartony.find(g => g.kod === kod)?.nazwa ?? 'Karton niedostępny'}
                        <Przycisk wariant="cichy" rozmiar="sm" disabled={pending} aria-label={`Usuń karton ${i + 1}`} onClick={() => setPaczki(wybrane.filter((_, n) => n !== i))}>Usuń</Przycisk>
                      </li>
                    ))}
                  </ol>
                  <div className="ui-akcje-lista">
                    <Przycisk wariant="glowny" ladowanie={pending} powodWylaczenia={stan.powod ?? (wybrane.length < 2 ? 'Dodaj co najmniej dwa kartony.' : brakZaznaczen && noweDoPotwierdzenia ? 'Potwierdź ostrzeżenia przed nadaniem.' : null)} onClick={() => utworz(wybrane[0]!, wybrane.slice(1))}>Nadaj razem ({wybrane.length})</Przycisk>
                    <Przycisk disabled={pending} onClick={() => setPaczki(null)}>Wróć do jednej paczki</Przycisk>
                  </div>
                </fieldset>
              )}
              {!wybrane && kartony.length > 0 && (
                <div className="ui-akcje-lista np-utworz">
                  {kartony.map((g) => (
                    <Przycisk key={g.kod} className={g.kod === stan.gabarytZHistorii ? 'np-z-historii' : undefined} wariant="glowny" ladowanie={pending} powodWylaczenia={stan.powod ?? (brakZaznaczen && noweDoPotwierdzenia ? 'Najpierw zaznacz pola w „Sprawdź przed nadaniem”.' : null)} onClick={() => utworz(g.kod)}>
                      {g.nazwa}
                      {g.kod === stan.gabarytZHistorii && <Odznaka ton="info" rozmiar="sm">Z historii</Odznaka>}
                    </Przycisk>
                  ))}
                </div>
              )}
              {!wybrane && stan.wielopaczka && kartony.length > 0 && <Przycisk disabled={pending} onClick={() => setPaczki([])}>Nadaj kilka kartonów</Przycisk>}
              {!wybrane && standardowe.length > 0 && (kartony.length ? <details className="ui-zaawansowane" open={standardowe.some((g) => g.kod === stan.gabarytZHistorii) || undefined}><summary>Inne gabaryty</summary>{przyciskiStandardowe}</details> : przyciskiStandardowe)}
              {!wybrane && <Przycisk disabled={pending} onClick={() => reczne()}>Nadaj ręcznie</Przycisk>}
            </>
          )}
          {stan.powod && <p className="ui-akcja-powod">{stan.powod}</p>}
          {!p && stan.poprzednia && (
            <p className="small" role="note">
              {tekstPoprzedniej(stan.poprzednia)}
            </p>
          )}
          {p?.stan === 'BLAD' && <p className="small muted">Poprzednia próba nie utworzyła przesyłki, więc ponowienie jej nie zdubluje.</p>}
          {/* na stanowisku przy nieudanej przesyłce (np. brak numeru domu u kuriera), dla osób z pełnymi danymi klientów */}
          {podzialAdresu && p?.stan === 'BLAD' && stan.podzialAdresu && <PodzialAdresuAi orderId={orderId} powod={stan.podzialAdresu.powod} onStart={onStart} />}
        </>
      )}

      {p?.doSprawdzenia && (
        <div>
          <Przycisk ladowanie={pending} onClick={sprawdz}>
            Sprawdź u przewoźnika
          </Przycisk>
        </div>
      )}
      {p?.doSprawdzenia && stan.mozeRozstrzygnac && (
        // rozwinięte od razu: przy przesyłce do sprawdzenia to jedyna droga wyjścia, gdy „Sprawdź u przewoźnika” nic nie rozstrzyga;
        // zwinięta sekcja wyglądała jak nagłówek i ludzie uznawali, że nic więcej nie da się zrobić
        <Zaawansowane otwarte tytul="Rozstrzygnij ręcznie (po sprawdzeniu w panelu przewoźnika)">
          <p className="small">Gdy „Sprawdź u przewoźnika” nie daje odpowiedzi, sprawdź przesyłkę w panelu przewoźnika i zapisz tutaj, co tam jest.</p>
          <form action={rozstrzygnij} className="stack">
            <WyborJednej
              legenda="Co jest w panelu przewoźnika?"
              name="wariant"
              domyslna="ISTNIEJE"
              opcje={[
                { wartosc: 'ISTNIEJE', etykieta: 'Przesyłka istnieje u przewoźnika' },
                { wartosc: 'NIE_POWSTALA', etykieta: 'Przesyłka nie powstała (w panelu przewoźnika jej nie ma)' },
              ]}
            />
            <PoleTekstowe id={`rr-${p.id}`} etykieta={p.rozstrzygniecie.etykietaNumeru} pomoc={p.rozstrzygniecie.wskazowka} name="numer" className="mono" autoComplete="off" />
            <p className="small muted">Wybór trafia do dziennika zmian z Twoim nazwiskiem. „Nie powstała” pozwala utworzyć przesyłkę od nowa: zaznacz to tylko po sprawdzeniu w panelu przewoźnika, inaczej możesz zapłacić za dwie paczki.</p>
            <div>
              <Przycisk type="submit" ladowanie={pending}>
                Zapisz rozstrzygnięcie
              </Przycisk>
            </div>
          </form>
        </Zaawansowane>
      )}
      {/* paczka nadana poza Kompletorem: numer z etykiety bez zmiany statusu (od „Spakowane” do „Do wysłania”) */}
      {!aktywna && wpis && (
        <Zaawansowane tytul="Paczka nadana poza Kompletorem: wpisz numer nadania">
          {wpis.powod ? (
            <p className="ui-akcja-powod">{wpis.powod}</p>
          ) : (
            <form action={wpiszRecznie} className="stack">
              <p className="small muted">Dla paczki nadanej w panelu przewoźnika albo w punkcie, która czeka na kuriera. Zamówienie nie przechodzi do „Wysłane”: czeka na kuriera w „Do wysłania” (ze „Spakowane” przejdzie tam samo, jak przy przesyłce z Kompletora, gdy ma dokument sprzedaży). „Wysłane” kliknij, gdy kurier zabierze paczkę. Numer pójdzie do sklepu, a klient dostanie go w mailu przy „Wysłane”.</p>
              <PolaRecznej id={orderId} przewoznicy={wpis.przewoznicy} przewoznik={wpis.domyslny} wymagaWyboru={wpis.wymagaWyboru} wspolnaPaczka={!!wynik?.wspolnaPaczka} />
              <div>
                <Przycisk type="submit" ladowanie={pending}>
                  Zapisz numer nadania
                </Przycisk>
              </div>
            </form>
          )}
        </Zaawansowane>
      )}
      {p && reczna && wpis && !wpis.powod && (
        <div className="stack">
          <Zaawansowane tytul="Popraw numer albo przewoźnika">
            <form action={poprawRecznie} className="stack">
              <PolaRecznej id={p.id} przewoznicy={wpis.przewoznicy} numer={p.numer} przewoznik={p.przewoznik} wymagaWyboru={wpis.wymagaWyboru} wspolnaPaczka={!!wynik?.wspolnaPaczka} />
              <p className="small muted">Stary numer zostaje w historii zamówienia. Jeśli poszedł już do sklepu, poprawiony numer dojdzie obok starego (stary usuń w sklepie), a sama zmiana przewoźnika dojdzie tylko tam, gdzie sklep ją przyjmuje.</p>
              <div>
                <Przycisk type="submit" ladowanie={pending}>
                  Zapisz poprawiony numer
                </Przycisk>
              </div>
            </form>
          </Zaawansowane>
          <form action={wycofajRecznie}>
            <PrzyciskPotwierdz
              wariant="cichy"
              disabled={pending}
              tytul="Wycofać numer nadania?"
              pytanie="Numer wpisany przez pomyłkę zniknie z bloku przesyłki i nie pójdzie do sklepu, jeśli jeszcze nie poszedł. Potem możesz wpisać inny albo utworzyć przesyłkę w Kompletorze."
              tak="Tak, wycofaj numer"
              nie="Nie, zostaw"
            >
              Wycofaj numer (pomyłka)
            </PrzyciskPotwierdz>
          </form>
        </div>
      )}
      {p?.stan === 'UTWORZONA' && !reczna && (
        <div className="ui-akcje-lista">
          {(!p.etykieta || !p.numer || p.numeryPodpaczek?.includes('')) && (
            <Przycisk ladowanie={pending} onClick={pobierz}>
              {p.etykieta ? p.numer ? 'Odśwież numery podpaczek' : 'Pobierz numer nadania' : 'Pobierz etykietę'}
            </Przycisk>
          )}
          {p.etykieta && stanowiska?.length && !kontrolaDruku ? <DrukujNaStanowisku typ="etykieta" ids={[orderId]} etykieta="Drukuj etykietę ponownie" stanowiska={stanowiska} /> : null}
          {p.moznaAnulowac && (
            <form action={anuluj}>
              <PrzyciskPotwierdz
                wariant="niebezpieczny"
                disabled={pending}
                tytul="Anulować przesyłkę u przewoźnika?"
                pytanie="Etykieta przestanie być ważna, a paczki nie da się już nadać z tym numerem. Potem możesz utworzyć nową przesyłkę."
                tak="Tak, anuluj przesyłkę"
                nie="Nie, zostaw"
              >
                Anuluj przesyłkę
              </PrzyciskPotwierdz>
            </form>
          )}
        </div>
      )}

      {/* odmowa „do potwierdzenia” nie jest błędem: pokazuje ją krok „Sprawdź przed nadaniem” */}
      {wynik?.blad && !wynik.doPotwierdzenia?.length && (
        <Baner ton="blad" rola="alert">
          {wynik.blad}
          {poleWyniku && (
            <div className="kz-odstep-gora">
              <PrzyciskPoprawPola orderId={orderId} pole={poleWyniku} />
            </div>
          )}
        </Baner>
      )}
      {wynik?.info && (
        <Baner ton="info" rola="status">
          {wynik.info}
          {wynik.druk ? ` Etykieta wysłana do druku: ${wynik.druk.stanowisko}.` : ''}
        </Baner>
      )}
    </div>
  )
}
