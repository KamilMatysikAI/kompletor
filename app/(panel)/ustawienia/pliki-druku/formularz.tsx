'use client'
// Ustawienia → Pliki do druku: lista rodzajów plików (nazwa, domyślna liczba sztuk, drukarka, wymiar strony) z jednym
// PasekZapisu, wzór ekranu Strefy magazynu. Usunięcie zapisanego rodzaju pyta o potwierdzenie: rodzaj idzie do
// archiwum, pliki przy produktach zostają, ale przestają się drukować. Rola drukarki spoza dzisiejszych raportów
// stanowisk zostaje na liście z dopiskiem „(niedostępna)”, więc zapis jej nie gubi.
// Rodzaj „Z szablonu (z datą)” rozwija pod wierszem pola etykiety (stopka, podpis daty, numer partii) i wymaga wymiaru
// strony; pola szablonu idą w każdym wierszu (przy gotowym pliku jako ukryte), więc przełączenie tam i z powrotem ich nie gubi.
// Wygląd „kolorowy” dokłada napis nad tytułem, kolory i wolne miejsce (ukryte przy prostym, żeby się nie gubiły) oraz logo
// i tło: te zapisują się od razu osobną drogą (wyglad-kolorowy.tsx), bez resetu niezapisanych pól formularza.
import Link from 'next/link'
import { Fragment, useActionState, useEffect, useRef, useState } from 'react'
import { Karta, PasekZapisu, Potwierdzenie, Przycisk, PustyStan, ToastPoAkcji } from '@/app/ui'
import type { DrukarkaRodzaju, RodzajUstawienia } from '@/lib/produkty/pliki-druku-ustawienia'
import { zapiszRodzajeAkcja, type StanRodzajow } from './akcje'
import { opisRoli } from '@/lib/druk/role'
import { KolorPole, ObrazRodzaju, type StanObrazu } from './wyglad-kolorowy'

const MAX_NAZWA = 100
const MAX_KOPII = 500
const MAX_WYMIAR = 2000
const MAX_STOPKA = 500
const MAX_PODPIS = 60
// domyślne podpisy daty wg formatu, jak domyslnyPodpisDaty w lib/produkty/pliki-druku.ts (moduł serwerowy)
const PODPIS_DZIEN = 'Najlepiej spożyć przed'
const PODPIS_MIESIAC = 'Najlepiej spożyć przed końcem'
const podpisDomyslny = (f: 'DZIEN' | 'MIESIAC') => (f === 'MIESIAC' ? PODPIS_MIESIAC : PODPIS_DZIEN)
const czyDomyslny = (p: string) => [PODPIS_DZIEN, PODPIS_MIESIAC].includes(p.replace(/\s+/g, ' ').trim().replace(/\s*:+$/, ''))
const MIN_SZABLON = '20 × 15 mm'
const MAX_NAPIS = 60
const KROKI = 4
type Zrodlo = 'PLIK' | 'SZABLON'
type Wyglad = 'PROSTY' | 'KOLOROWY'
type Ktory = 'logo' | 'tlo'

interface W {
  klucz: string // React key
  id: string
  name: string
  kopie: string
  rola: string
  szer: string
  wys: string
  zrodlo: Zrodlo
  stopka: string
  podpis: string
  partia: boolean
  /** data na etykiecie: DZIEN = dd.mm.rrrr, MIESIAC = mm.rrrr */
  formatDaty: 'DZIEN' | 'MIESIAC'
  wyglad: Wyglad
  napis: string
  akcent: string
  tlo: string
  wolne: string
  /** zawsze KROKI pozycji, puste = odcień akcentu */
  kroki: string[]
  pliki: number
}

let licznik = 0
const wymiar = (v: number | null) => (v === null ? '' : String(v).replace('.', ','))
const doW = (r: RodzajUstawienia): W => ({
  klucz: r.id,
  id: r.id,
  name: r.name,
  kopie: String(r.defaultCopies),
  rola: r.role ?? '',
  szer: wymiar(r.widthMm),
  wys: wymiar(r.heightMm),
  zrodlo: r.source,
  stopka: r.templateFooter ?? '',
  podpis: r.templateDateLabel ?? podpisDomyslny(r.templateDateFormat),
  partia: r.templateShowBatch,
  formatDaty: r.templateDateFormat,
  wyglad: r.templateLook,
  napis: r.templateOverline ?? '',
  akcent: r.templateAccentColor ?? '',
  tlo: r.templateBackgroundColor ?? '',
  wolne: wymiar(r.templateRightFreeMm),
  kroki: Array.from({ length: KROKI }, (_, j) => r.templateStepColors[j] ?? ''),
  pliki: r.pliki,
})
/** Logo i tło po rodzaju (poza W: wgranie i odpięcie zapisują się od razu, to nie są niezapisane zmiany). */
const obrazyZ = (rodzaje: RodzajUstawienia[], braki: Record<string, Ktory[]>) =>
  Object.fromEntries(
    rodzaje.map((r) => [
      r.id,
      {
        logo: { ma: r.maLogo, wersja: '', brak: !!braki[r.id]?.includes('logo') },
        tlo: { ma: r.maTlo, wersja: '', brak: !!braki[r.id]?.includes('tlo') },
      },
    ]),
  ) as Record<string, Record<Ktory, StanObrazu>>
const bez = (x: W[]) => JSON.stringify(x.map(({ klucz: _k, ...r }) => r))

function przenies<T>(lista: T[], i: number, o: number): T[] {
  const n = [...lista]
  const [x] = n.splice(i, 1)
  n.splice(i + o, 0, x!)
  return n
}

export function FormularzRodzajow({
  rodzaje,
  drukarki: drukarkiStart,
  braki = {},
  nieSprawdzone = [],
}: {
  rodzaje: RodzajUstawienia[]
  drukarki: DrukarkaRodzaju[]
  /** pliki logo/tła, które zniknęły z magazynu albo zmieniły bajty (lib/produkty/pliki-druku-obrazy.ts) */
  braki?: Record<string, Ktory[]>
  /** rodzaje, których logo i tła nie dało się sprawdzić (awaria magazynu plików); ekran działa dalej */
  nieSprawdzone?: string[]
}) {
  const [stan, akcja, trwa] = useActionState<StanRodzajow, FormData>(zapiszRodzajeAkcja, {})
  const zap = useRef(rodzaje.map(doW))
  const [w, setW] = useState(zap.current)
  const [drukarki, setDrukarki] = useState(drukarkiStart)
  const [obrazy, setObrazy] = useState(() => obrazyZ(rodzaje, braki))
  // źródło ZAPISANE w bazie: logo i tło przyjmie tylko rodzaj zapisany jako „Z szablonu”
  const zapisaneZrodla = new Map(zap.current.map((r) => [r.id, r.zrodlo]))
  const [doUsuniecia, setDoUsuniecia] = useState<number | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  // React po każdej akcji formularza robi reset formularza (form.reset()); bez tej flagi błąd walidacji kasowałby
  // niezapisane wiersze i cofał w DOM pola sterowane (wybór źródła, pole wyboru), więc ten jeden reset anulujemy
  const poAkcji = useRef(false)
  const pierwszy = useRef(true)
  useEffect(() => {
    if (pierwszy.current) {
      pierwszy.current = false
      return
    }
    formRef.current?.dispatchEvent(new Event('change', { bubbles: true }))
  }, [w])
  useEffect(() => {
    if (stan.ok && stan.rodzaje) {
      zap.current = stan.rodzaje.map(doW)
      setW(zap.current)
      if (stan.drukarki) setDrukarki(stan.drukarki)
      // nowe rodzaje dostają wpis; stan plików istniejących zostaje (zapis listy nie rusza logo ani tła)
      setObrazy((o) => ({ ...obrazyZ(stan.rodzaje!, {}), ...o }))
      requestAnimationFrame(() => formRef.current?.dispatchEvent(new Event('reset')))
    }
  }, [stan])
  const blad = (pole: string) => (stan.ok === false && stan.pole === pole ? stan.komunikat : undefined)
  const aria = (pole: string) => (blad(pole) ? { 'aria-invalid': true as const, 'aria-describedby': `${pole}-blad` } : {})
  const pomoc = (pole: string) =>
    blad(pole) ? (
      <p className="ui-blad" id={`${pole}-blad`} role="alert">
        {blad(pole)}
      </p>
    ) : null
  const zmien = (i: number, p: Partial<W>) => setW((l) => l.map((x, j) => (j === i ? { ...x, ...p } : x)))
  const usun = (i: number) => setW((l) => l.filter((_, j) => j !== i))
  const zmiany = bez(w) !== bez(zap.current)
  const usuwany = doUsuniecia === null ? null : w[doUsuniecia]

  return (
    <form
      ref={formRef}
      action={akcja}
      onSubmit={() => {
        poAkcji.current = true
      }}
      onReset={(e) => {
        if (poAkcji.current) {
          poAkcji.current = false
          e.preventDefault()
          return
        }
        setW(zap.current)
      }}
      aria-label="Rodzaje plików do druku"
      // błędy pokazuje serwer przy polu (ten sam tekst co przy innych polach), nie dymek przeglądarki
      noValidate
      className="stack"
    >
      <ToastPoAkcji stan={stan} bledy={!stan.pole} />
      <input type="hidden" name="zmiany" value={zmiany ? 'tak' : 'nie'} />
      {nieSprawdzone.length ? (
        <p className="ui-blad" role="alert" data-nie-sprawdzono-plikow="">
          Nie udało się sprawdzić plików logo i tła ({rodzaje.filter((r) => nieSprawdzone.includes(r.id)).map((r) => `„${r.name}”`).join(', ') || 'rodzaje z szablonu'}): magazyn plików nie odpowiada. Pozostałe ustawienia możesz zmieniać; odśwież stronę za chwilę.
        </p>
      ) : null}
      <Karta tytul="Jak to działa">
        <ol className="small druk-kroki">
          <li>
            Tutaj nazwij rodzaje plików, które drukujesz przy produktach, np. „Etykieta przednia”, „Etykieta tylna”, „Instrukcja”, „Karta gwarancyjna”.
          </li>
          <li>Plik PDF każdego rodzaju wgrywasz na karcie produktu (sekcja „Pliki do druku”).</li>
          <li>Rodzaj „Z szablonu (z datą)” nie wymaga wgrywania: etykietę z nazwą, składem i datą przydatności system tworzy sam z danych produktu.</li>
          <li>Drukujesz z karty produktu albo z listy produktów (zaznacz produkty i wybierz „Drukuj pliki”), w wybranej liczbie sztuk.</li>
        </ol>
      </Karta>
      <Karta
        tytul="Rodzaje plików"
        opis="Kolejność na liście = kolejność na karcie produktu i w oknie druku. Drukarka „wg ustawień stanowiska” to ta, którą wybrano dla plików produktów w Ustawienia → Wysyłka i druk → Druk."
      >
        {w.length === 0 ? (
          <PustyStan tytul="Brak rodzajów plików">Dodaj pierwszy rodzaj, np. „Etykieta przednia”. Potem wgrasz plik PDF tego rodzaju na karcie produktu.</PustyStan>
        ) : (
          <table className="tbl cards przew-tbl pliki-druku-tbl">
            <thead>
              <tr>
                <th scope="col">Nr</th>
                <th scope="col">Nazwa</th>
                <th scope="col">Sztuk</th>
                <th scope="col">Drukarka</th>
                <th scope="col">Wymiar strony (mm)</th>
                <th scope="col">
                  <span className="sr">Kolejność i usuwanie</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {w.map((x, i) => {
                const lista = x.rola && !drukarki.some((d) => d.rola === x.rola) ? [...drukarki, { rola: x.rola, etykieta: `${opisRoli(x.rola)} (niedostępna)`, niedostepna: true }] : drukarki
                const szablon = x.zrodlo === 'SZABLON'
                const opcjaWymiaru = szablon ? 'wymagane' : 'opcjonalnie'
                return (
                  <Fragment key={x.klucz}>
                  <tr className={szablon ? 'pd-ma-szablon' : undefined}>
                    <td data-label="Nr" className="num">
                      {i + 1}
                      <input type="hidden" name="rodzaj-id" value={x.id} />
                      {!szablon && (
                        <>
                          <input type="hidden" name="rodzaj-stopka" value={x.stopka} />
                          <input type="hidden" name="rodzaj-podpis-daty" value={x.podpis} />
                          <input type="hidden" name="rodzaj-partia" value={x.partia ? 'tak' : 'nie'} />
                          <input type="hidden" name="rodzaj-format-daty" value={x.formatDaty} />
                          <input type="hidden" name="rodzaj-wyglad" value={x.wyglad} />
                        </>
                      )}
                      {(!szablon || x.wyglad !== 'KOLOROWY') && (
                        <>
                          <input type="hidden" name="rodzaj-napis" value={x.napis} />
                          <input type="hidden" name="rodzaj-kolor-akcentu" value={x.akcent} />
                          <input type="hidden" name="rodzaj-kolor-tla" value={x.tlo} />
                          <input type="hidden" name="rodzaj-wolne-z-prawej" value={x.wolne} />
                        </>
                      )}
                      <input type="hidden" name="rodzaj-kolory-krokow" value={x.kroki.map((k) => k.trim()).join(',').replace(/,+$/, '')} />
                    </td>
                    <td data-label="Nazwa">
                      <input
                        className="input"
                        name="rodzaj-nazwa"
                        id={`rodzaj-${i}-nazwa`}
                        value={x.name}
                        maxLength={MAX_NAZWA}
                        onChange={(e) => zmien(i, { name: e.target.value })}
                        aria-label={`Rodzaj ${i + 1}: nazwa`}
                        placeholder="np. Etykieta przednia"
                        {...aria(`rodzaj-${i}-nazwa`)}
                      />
                      {pomoc(`rodzaj-${i}-nazwa`)}
                      <select
                        className="input pd-zrodlo"
                        name="rodzaj-zrodlo"
                        id={`rodzaj-${i}-zrodlo`}
                        value={x.zrodlo}
                        onChange={(e) => zmien(i, { zrodlo: e.target.value as Zrodlo })}
                        aria-label={`Rodzaj ${i + 1}: skąd plik`}
                        {...aria(`rodzaj-${i}-zrodlo`)}
                      >
                        <option value="PLIK">Gotowy plik PDF</option>
                        <option value="SZABLON">Z szablonu (z datą)</option>
                      </select>
                      {pomoc(`rodzaj-${i}-zrodlo`)}
                      {x.pliki > 0 && <p className="ui-pomoc">Plików przy produktach: {x.pliki}</p>}
                    </td>
                    <td data-label="Sztuk">
                      <input
                        className="input pliki-druku-liczba"
                        name="rodzaj-kopie"
                        id={`rodzaj-${i}-kopie`}
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={MAX_KOPII}
                        step={1}
                        value={x.kopie}
                        onChange={(e) => zmien(i, { kopie: e.target.value })}
                        aria-label={`Rodzaj ${i + 1}: domyślna liczba sztuk (1–${MAX_KOPII})`}
                        {...aria(`rodzaj-${i}-kopie`)}
                      />
                      {pomoc(`rodzaj-${i}-kopie`)}
                    </td>
                    <td data-label="Drukarka">
                      <select className="input" name="rodzaj-rola" id={`rodzaj-${i}-rola`} value={x.rola} onChange={(e) => zmien(i, { rola: e.target.value })} aria-label={`Rodzaj ${i + 1}: drukarka`} {...aria(`rodzaj-${i}-rola`)}>
                        <option value="">Wg ustawień stanowiska (domyślnie)</option>
                        {lista.map((d) => (
                          <option key={d.rola} value={d.rola}>
                            {d.etykieta}
                          </option>
                        ))}
                      </select>
                      {pomoc(`rodzaj-${i}-rola`)}
                    </td>
                    <td data-label="Wymiar strony (mm)">
                      <span className="pliki-druku-wymiar">
                        <input
                          className="input"
                          name="rodzaj-szerokosc"
                          id={`rodzaj-${i}-szerokosc`}
                          inputMode="decimal"
                          value={x.szer}
                          maxLength={7}
                          onChange={(e) => zmien(i, { szer: e.target.value })}
                          aria-label={`Rodzaj ${i + 1}: szerokość strony w mm (${opcjaWymiaru})`}
                          aria-required={szablon || undefined}
                          placeholder="szer."
                          {...aria(`rodzaj-${i}-szerokosc`)}
                        />
                        <span aria-hidden="true">×</span>
                        <input
                          className="input"
                          name="rodzaj-wysokosc"
                          id={`rodzaj-${i}-wysokosc`}
                          inputMode="decimal"
                          value={x.wys}
                          maxLength={7}
                          onChange={(e) => zmien(i, { wys: e.target.value })}
                          aria-label={`Rodzaj ${i + 1}: wysokość strony w mm (${opcjaWymiaru})`}
                          aria-required={szablon || undefined}
                          placeholder="wys."
                          {...aria(`rodzaj-${i}-wysokosc`)}
                        />
                      </span>
                      {szablon && <p className="ui-pomoc" data-wymiar-wymagany="">Wymagany, co najmniej {MIN_SZABLON}</p>}
                      {pomoc(`rodzaj-${i}-szerokosc`)}
                      {pomoc(`rodzaj-${i}-wysokosc`)}
                    </td>
                    <td data-label="Kolejność" className="nowrap">
                      <Przycisk rozmiar="sm" wariant="cichy" disabled={i === 0} onClick={() => setW((l) => przenies(l, i, -1))} aria-label={`Rodzaj ${i + 1} w górę`}>
                        ↑
                      </Przycisk>
                      <Przycisk rozmiar="sm" wariant="cichy" disabled={i === w.length - 1} onClick={() => setW((l) => przenies(l, i, 1))} aria-label={`Rodzaj ${i + 1} w dół`}>
                        ↓
                      </Przycisk>
                      <Przycisk rozmiar="sm" wariant="cichy" onClick={() => (x.id ? setDoUsuniecia(i) : usun(i))} aria-label={`Usuń rodzaj ${i + 1}`}>
                        Usuń
                      </Przycisk>
                    </td>
                  </tr>
                  {szablon ? (
                    <tr className="pd-szablon" data-szablon={i}>
                      <td colSpan={6} className="nolabel">
                        <div className="pd-szablon-pola">
                          <div className="field">
                            <label htmlFor={`rodzaj-${i}-stopka`}>Stały tekst na dole etykiety</label>
                            <textarea
                              className="input"
                              name="rodzaj-stopka"
                              id={`rodzaj-${i}-stopka`}
                              rows={3}
                              maxLength={MAX_STOPKA}
                              value={x.stopka}
                              onChange={(e) => zmien(i, { stopka: e.target.value })}
                              placeholder="np. producent i warunki przechowywania"
                              {...aria(`rodzaj-${i}-stopka`)}
                            />
                            <p className="ui-pomoc">
                              Ten sam na każdej etykiecie tego rodzaju, np. producent i warunki przechowywania. {x.stopka.length}/{MAX_STOPKA} znaków.
                            </p>
                            {pomoc(`rodzaj-${i}-stopka`)}
                          </div>
                          <div className="pd-szablon-boczne">
                            <div className="field">
                              <label htmlFor={`rodzaj-${i}-podpis-daty`}>Podpis daty</label>
                              <input
                                className="input"
                                name="rodzaj-podpis-daty"
                                id={`rodzaj-${i}-podpis-daty`}
                                maxLength={MAX_PODPIS}
                                value={x.podpis}
                                onChange={(e) => zmien(i, { podpis: e.target.value })}
                                placeholder={podpisDomyslny(x.formatDaty)}
                                {...aria(`rodzaj-${i}-podpis-daty`)}
                              />
                              {pomoc(`rodzaj-${i}-podpis-daty`)}
                            </div>
                            <div className="field">
                              <label htmlFor={`rodzaj-${i}-format-daty`}>Data na etykiecie</label>
                              <select
                                className="input"
                                name="rodzaj-format-daty"
                                id={`rodzaj-${i}-format-daty`}
                                value={x.formatDaty}
                                onChange={(e) => {
                                  const formatDaty = e.target.value === 'MIESIAC' ? 'MIESIAC' : 'DZIEN'
                                  // podpis domyślny idzie za formatem („…przed końcem” przy samym miesiącu); własny zostaje
                                  zmien(i, czyDomyslny(x.podpis) || !x.podpis.trim() ? { formatDaty, podpis: podpisDomyslny(formatDaty) } : { formatDaty })
                                }}
                                {...aria(`rodzaj-${i}-format-daty`)}
                              >
                                <option value="DZIEN">dzień, miesiąc i rok (31.12.2027)</option>
                                <option value="MIESIAC">miesiąc i rok (12.2027)</option>
                              </select>
                              {pomoc(`rodzaj-${i}-format-daty`)}
                            </div>
                            <label className="pd-szablon-check">
                              <input type="checkbox" checked={x.partia} onChange={(e) => zmien(i, { partia: e.target.checked })} {...aria(`rodzaj-${i}-partia`)} /> Numer partii na etykiecie
                            </label>
                            <input type="hidden" name="rodzaj-partia" value={x.partia ? 'tak' : 'nie'} />
                            {pomoc(`rodzaj-${i}-partia`)}
                          </div>
                        </div>
                        <div className="pd-wyglad" data-wyglad={x.wyglad}>
                          <div className="field pd-wyglad-wybor">
                            <label htmlFor={`rodzaj-${i}-wyglad`}>Wygląd</label>
                            <select
                              className="input"
                              name="rodzaj-wyglad"
                              id={`rodzaj-${i}-wyglad`}
                              value={x.wyglad}
                              onChange={(e) => zmien(i, { wyglad: e.target.value === 'KOLOROWY' ? 'KOLOROWY' : 'PROSTY' })}
                              aria-describedby={`rodzaj-${i}-wyglad-pomoc`}
                              {...aria(`rodzaj-${i}-wyglad`)}
                            >
                              <option value="PROSTY">prosty (czarny tekst)</option>
                              <option value="KOLOROWY">kolorowy (logo, kolory, kroki)</option>
                            </select>
                            <p className="ui-pomoc" id={`rodzaj-${i}-wyglad-pomoc`}>
                              {x.wyglad === 'KOLOROWY'
                                ? 'Nagłówek z logo i napisem nad tytułem, pozycje z kolorową kropką i temperaturą, kroki przygotowania w ramce. Kolor kropki ustawiasz na karcie produktu („Kolor na etykiecie”).'
                                : 'Tytuł, skład, sposób przygotowania, masa, data i stopka zwykłym tekstem.'}
                            </p>
                            {pomoc(`rodzaj-${i}-wyglad`)}
                          </div>
                          {x.wyglad === 'KOLOROWY' ? (
                            <>
                              <div className="pd-szablon-pola">
                                <div className="pd-szablon-boczne">
                                  <div className="field">
                                    <label htmlFor={`rodzaj-${i}-napis`}>Napis nad tytułem</label>
                                    <input
                                      className="input"
                                      name="rodzaj-napis"
                                      id={`rodzaj-${i}-napis`}
                                      maxLength={MAX_NAPIS}
                                      value={x.napis}
                                      onChange={(e) => zmien(i, { napis: e.target.value })}
                                      placeholder="np. W tym pudełku (puste = bez napisu)"
                                      {...aria(`rodzaj-${i}-napis`)}
                                    />
                                    {pomoc(`rodzaj-${i}-napis`)}
                                  </div>
                                  <KolorPole
                                    id={`rodzaj-${i}-kolor-akcentu`}
                                    name="rodzaj-kolor-akcentu"
                                    etykieta="Kolor akcentu"
                                    wartosc={x.akcent}
                                    onZmiana={(v) => zmien(i, { akcent: v })}
                                    domyslnie="puste = szary"
                                    aria={aria(`rodzaj-${i}-kolor-akcentu`)}
                                  />
                                  {pomoc(`rodzaj-${i}-kolor-akcentu`)}
                                  <KolorPole
                                    id={`rodzaj-${i}-kolor-tla`}
                                    name="rodzaj-kolor-tla"
                                    etykieta="Kolor tła"
                                    wartosc={x.tlo}
                                    onZmiana={(v) => zmien(i, { tlo: v })}
                                    domyslnie="puste = białe"
                                    aria={aria(`rodzaj-${i}-kolor-tla`)}
                                  />
                                  <p className="ui-pomoc">Pod obrazem tła niewidoczny; bez obrazu tła wypełnia całą etykietę.</p>
                                  {pomoc(`rodzaj-${i}-kolor-tla`)}
                                  <div className="field">
                                    <label htmlFor={`rodzaj-${i}-wolne-z-prawej`}>Wolne miejsce z prawej (mm)</label>
                                    <input
                                      className="input pliki-druku-liczba"
                                      name="rodzaj-wolne-z-prawej"
                                      id={`rodzaj-${i}-wolne-z-prawej`}
                                      inputMode="decimal"
                                      maxLength={6}
                                      value={x.wolne}
                                      onChange={(e) => zmien(i, { wolne: e.target.value })}
                                      aria-describedby={`rodzaj-${i}-wolne-pomoc`}
                                      {...aria(`rodzaj-${i}-wolne-z-prawej`)}
                                    />
                                    <p className="ui-pomoc" id={`rodzaj-${i}-wolne-pomoc`}>
                                      Pas przy prawej krawędzi, w który nie wchodzi nagłówek (np. na znak z obrazu tła), najwyżej połowa szerokości etykiety, puste = brak.
                                    </p>
                                    {pomoc(`rodzaj-${i}-wolne-z-prawej`)}
                                  </div>
                                </div>
                                <div className="pd-szablon-boczne">
                                  <ObrazRodzaju
                                    rodzajId={x.id}
                                    zapisany={zapisaneZrodla.get(x.id) === 'SZABLON'}
                                    ktory="logo"
                                    stan={obrazy[x.id]?.logo ?? { ma: false, wersja: '', brak: false }}
                                    onZmiana={(s) => setObrazy((o) => ({ ...o, [x.id]: { ...(o[x.id] ?? { tlo: { ma: false, wersja: '', brak: false } }), logo: s } as Record<Ktory, StanObrazu> }))}
                                  />
                                  <ObrazRodzaju
                                    rodzajId={x.id}
                                    zapisany={zapisaneZrodla.get(x.id) === 'SZABLON'}
                                    ktory="tlo"
                                    stan={obrazy[x.id]?.tlo ?? { ma: false, wersja: '', brak: false }}
                                    onZmiana={(s) => setObrazy((o) => ({ ...o, [x.id]: { ...(o[x.id] ?? { logo: { ma: false, wersja: '', brak: false } }), tlo: s } as Record<Ktory, StanObrazu> }))}
                                  />
                                </div>
                              </div>
                              <fieldset className="pd-kroki" aria-describedby={`rodzaj-${i}-kolory-krokow-pomoc`}>
                                <legend>Kolory kółek kroków przygotowania</legend>
                                <div className="pd-kroki-pola">
                                  {x.kroki.map((k, j) => (
                                    <KolorPole
                                      key={j}
                                      id={j === 0 ? `rodzaj-${i}-kolory-krokow` : `rodzaj-${i}-kolory-krokow-${j + 1}`}
                                      etykieta={`Krok ${j + 1}`}
                                      wartosc={k}
                                      onZmiana={(v) => zmien(i, { kroki: x.kroki.map((y, n) => (n === j ? v : y)) })}
                                      domyslnie=""
                                      aria={aria(`rodzaj-${i}-kolory-krokow`)}
                                    />
                                  ))}
                                </div>
                                <p className="ui-pomoc" id={`rodzaj-${i}-kolory-krokow-pomoc`}>
                                  Puste = odcienie koloru akcentu. Kroki to linie „1. …” w polu „Sposób przygotowania” produktu (do {KROKI}).
                                </p>
                                {pomoc(`rodzaj-${i}-kolory-krokow`)}
                              </fieldset>
                            </>
                          ) : null}
                        </div>
                        <p className="ui-pomoc">
                          Etykiety z szablonu generujesz w{' '}
                          <Link className="w-zdaniu" href="/produkty/pliki-druku/z-szablonu">
                            Produkty → Etykiety z szablonu
                          </Link>
                          : podajesz datę, a system tworzy pliki PDF i przypina je do produktów. Na etykiecie: tytuł (z karty produktu, domyślnie nazwa), skład, sposób przygotowania, masa netto, data{x.partia ? ', partia' : ''} i ten tekst.
                        </p>
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        )}
        <p className="ui-pomoc">
          Wymiar strony przy gotowym pliku jest opcjonalny: służy do ostrzeżenia, gdy wgrany plik ma inny rozmiar strony. Przy rodzaju z szablonu jest wymagany (co najmniej {MIN_SZABLON}): w tym rozmiarze powstaje etykieta. Liczbę sztuk można zmienić przy każdym druku. Rodzaj z własną drukarką drukuje się tylko na stanowisku, które ma tę drukarkę.
        </p>
        <p>
          <Przycisk rozmiar="sm" onClick={() => setW((l) => [...l, { klucz: `n${++licznik}`, id: '', name: '', kopie: '1', rola: '', szer: '', wys: '', zrodlo: 'PLIK', stopka: '', podpis: PODPIS_DZIEN, partia: false, formatDaty: 'DZIEN', wyglad: 'PROSTY', napis: '', akcent: '', tlo: '', wolne: '', kroki: Array(KROKI).fill(''), pliki: 0 }])}>
            Dodaj rodzaj
          </Przycisk>
        </p>
      </Karta>
      <PasekZapisu oczekuje={trwa} />
      <Potwierdzenie
        otwarte={usuwany !== null}
        tytul={`Usunąć rodzaj „${usuwany?.name || 'bez nazwy'}”?`}
        tak="Usuń rodzaj"
        wariant="niebezpieczny"
        onNie={() => setDoUsuniecia(null)}
        onTak={() => {
          if (doUsuniecia !== null) usun(doUsuniecia)
          setDoUsuniecia(null)
        }}
      >
        <p>
          {usuwany?.pliki
            ? `Pliki tego rodzaju przy produktach (${usuwany.pliki}) zostają, ale nie będzie się ich dało drukować.`
            : 'Pliki tego rodzaju przy produktach zostają, ale nie będzie się ich dało drukować.'}{' '}
          Zmiana zacznie działać po kliknięciu „Zapisz zmiany”.
        </p>
      </Potwierdzenie>
    </form>
  )
}
