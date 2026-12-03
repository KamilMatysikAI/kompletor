'use client'
// Kolumna „Decyzja o braku” pozycji karty zamówienia z oknem „Zamień produkt” (wzór: BL „Operacje na
// produktach → zamień”). Lista decyzji jak dotąd (pole `decyzja_<id>` formularza pozycji); przy „Zamień produkt”
// zamiast pola na SKU jest okno z wyszukiwarką produktów (SKU, nazwa, EAN, stan dostępny). Wybrany produkt trafia do
// ukrytego pola `sku_<id>` i jest zapisywany razem z resztą sekcji jednym „Zapisz” (PasekZapisu). „Anuluj” paska
// przywraca też wybrany zamiennik. Produkty, które nie nadają się na zamiennik (inna jednostka, za mało na stanie),
// są na liście z powodem i bez przycisku wyboru; ostatnie słowo i tak ma rdzeń przy zapisie.
// Przy „Dośle później” (jeszcze niewykonanym) obok listy jest „Sposób wysyłki…”: okno z wyborem przewoźnika dosyłki
// (domyślnie jak w zamówieniu, sposob-nowej-paczki.tsx); pola okna należą do formularza pozycji (<dialog> w jego DOM).
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { Modal, Odznaka, Przycisk } from '@/app/ui'
import type { ProduktZamiennika } from '@/lib/karta/szukaj-produktu'
import { qty } from '@/lib/panel/format'
import type { StanSposobuNowejPaczki } from '@/lib/wysylka/zmiana-sposobu'
import { szukajZamiennikaKarta } from './akcje-szukaj'
import { SposobNowejPaczki } from './sposob-nowej-paczki'

/** Komunikat przy liście decyzji, gdy wybrano „Zamień produkt” bez zamiennika (formularz się wtedy nie wysyła). */
export const KOMUNIKAT_BEZ_ZAMIENNIKA = 'Wybierz zamiennik z listy'

export interface OpcjaDecyzji {
  akcja: string
  etykieta: string
  opis: string
}

export function DecyzjaBraku({
  lineId,
  tytul,
  opcje,
  zapisana,
  zamiennik,
  pokazZamiane,
  naSucho,
  orderId,
  sposob = null,
  powod = null,
}: {
  lineId: string
  tytul: string
  opcje: OpcjaDecyzji[]
  /** Zapisana decyzja (akcja) albo null = domyślnie „wyślij resztę”. */
  zapisana: string | null
  zamiennik: { sku: string; nazwa: string } | null
  /** Po spakowaniu (także „Do wyjaśnienia” ze spakowanego) albo bez otwartego braku: bez zamiany i bez pola SKU. */
  pokazZamiane: boolean
  naSucho: boolean
  /** Zamówienie karty (wyszukiwarka punktów i dane odbiorcy okna sposobu wysyłki dosyłki). */
  orderId?: string
  /** Wybór sposobu wysyłki dosyłki; null = bez wyboru (brak uprawnień, konto w podglądzie): dosyłka jak zamówienie. */
  sposob?: StanSposobuNowejPaczki | null
  /** Dlaczego część decyzji jest niedostępna (lib/stanowisko/decyzje-karta.ts); null = wszystkie dostępne. */
  powod?: string | null
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const select = useRef<HTMLSelectElement>(null)
  const ukryte = useRef<HTMLInputElement>(null)
  const [akcja, setAkcja] = useState(zapisana ?? '')
  const [wybrany, setWybrany] = useState(zamiennik)
  const [okno, setOkno] = useState(false)
  const [oknoSposobu, setOknoSposobu] = useState(false)
  const [sposobEtykieta, setSposobEtykieta] = useState<string | null>(null)
  const naSposob = useCallback((e: string | null) => setSposobEtykieta(e), [])

  // „Anuluj” paska zapisu (form.reset) przywraca listę sama, ukryte pole i nasz stan trzeba przywrócić ręcznie, zanim
  // pasek zrobi nowy zrzut formularza (requestAnimationFrame po resecie)
  useEffect(() => {
    const f = ref.current?.closest('form')
    if (!f) return
    const onReset = () => {
      if (ukryte.current) ukryte.current.value = zamiennik?.sku ?? ''
      setWybrany(zamiennik)
      setAkcja(zapisana ?? '')
    }
    f.addEventListener('reset', onReset)
    return () => f.removeEventListener('reset', onReset)
  }, [zamiennik, zapisana])

  const wybierz = (p: ProduktZamiennika) => {
    if (ukryte.current) ukryte.current.value = p.sku
    if (select.current) {
      select.current.value = 'ZAMIEN'
      // zdarzenie dla paska zapisu (porównuje formularz po każdym input/change)
      select.current.dispatchEvent(new Event('change', { bubbles: true }))
    }
    setAkcja('ZAMIEN')
    setWybrany({ sku: p.sku, nazwa: p.nazwa })
    setOkno(false)
  }

  const zamiana = pokazZamiane && akcja === 'ZAMIEN'
  const bezZamiennika = zamiana && !wybrany
  // „Zamień produkt” bez wybranego zamiennika: przeglądarka nie wyśle formularza (walidacja pola, także przy
  // requestSubmit) i pokaże komunikat przy liście; błąd rdzenia „Podaj SKU zamiennika” zostaje jako bezpiecznik
  useEffect(() => {
    select.current?.setCustomValidity(bezZamiennika ? KOMUNIKAT_BEZ_ZAMIENNIKA : '')
  }, [bezZamiennika])
  // wybór przewoźnika tylko przy tworzeniu dosyłki; wykonana dosyłka zmienia sposób na swojej karcie
  const wyborSposobu = !!sposob && !!orderId && akcja === 'DOSLIJ' && zapisana !== 'DOSLIJ'
  return (
    <span ref={ref} className="kz-decyzja">
      <select
        ref={select}
        className="input"
        name={`decyzja_${lineId}`}
        defaultValue={zapisana ?? ''}
        aria-label={`Decyzja o braku: ${tytul}`}
        onChange={(e) => {
          setAkcja(e.target.value)
          // „Zamień produkt” bez wybranego zamiennika: od razu okno wyszukiwarki
          if (e.target.value === 'ZAMIEN' && pokazZamiane && !ukryte.current?.value) setOkno(true)
        }}
      >
        {!zapisana && <option value="">Wyślij resztę (domyślnie)</option>}
        {opcje.map((x) => (
          <option key={x.akcja} value={x.akcja} title={x.opis}>
            {x.etykieta}
          </option>
        ))}
      </select>
      {/* pole sterowane stanem `wybrany`: przy `defaultValue` React przy każdym renderze wpisywał z powrotem wartość
          domyślną (dla type=hidden `.value` to atrybut), więc wybrany zamiennik znikał z formularza przed zapisem */}
      {pokazZamiane && <input ref={ukryte} type="hidden" name={`sku_${lineId}`} value={wybrany?.sku ?? ''} />}
      {zamiana && (
        <span className="kz-zamiennik-wybor">
          {wybrany ? (
            <span className="small">
              zamiennik: <b>{wybrany.nazwa}</b> <span className="mono">SKU {wybrany.sku}</span>
            </span>
          ) : (
            <span className="small kz-zamiennik-brak" role="alert">
              {KOMUNIKAT_BEZ_ZAMIENNIKA}
            </span>
          )}
          <Przycisk rozmiar="sm" onClick={() => setOkno(true)}>
            {wybrany ? 'Zmień zamiennik…' : 'Wybierz zamiennik…'}
          </Przycisk>
        </span>
      )}
      {!zamiana && wybrany && akcja === 'ZAMIEN' && <span className="sub">zamiennik: {wybrany.nazwa}</span>}
      {wyborSposobu && (
        <span className="kz-zamiennik-wybor">
          <span className="small">
            wysyłka dosyłki: <b>{sposobEtykieta ?? `jak w zamówieniu (${sposob.obecnaEtykieta})`}</b>
          </span>
          <Przycisk rozmiar="sm" onClick={() => setOknoSposobu(true)}>
            Sposób wysyłki…
          </Przycisk>
          <Modal
            otwarty={oknoSposobu}
            onZamknij={() => setOknoSposobu(false)}
            tytul="Sposób wysyłki dosyłki"
            szeroki
            stopka={
              <Przycisk wariant="glowny" onClick={() => setOknoSposobu(false)}>
                Gotowe
              </Przycisk>
            }
          >
            <div className="stack">
              <p className="small kz-bez-marginesu">
                Dosyłka „{tytul}” pójdzie osobną paczką. Wybór zapisze się razem z decyzją („Zapisz decyzje” albo „Zapisz pozycje” pod tabelą); błędny adres albo punkt odrzuci decyzję bez tworzenia dosyłki.
              </p>
              <SposobNowejPaczki orderId={orderId} przedrostek={`dosylka_${lineId}_`} stan={sposob} czego="dosyłki" onZmiana={naSposob} />
            </div>
          </Modal>
        </span>
      )}
      {powod && <span className="sub">{powod}</span>}
      {naSucho && <span className="sub">zapisane próbnie (konto „Tylko podgląd”)</span>}
      {pokazZamiane && <OknoZamiany otwarte={okno} lineId={lineId} tytul={tytul} onZamknij={() => setOkno(false)} onWybierz={wybierz} />}
    </span>
  )
}

function OknoZamiany({ otwarte, lineId, tytul, onZamknij, onWybierz }: { otwarte: boolean; lineId: string; tytul: string; onZamknij: () => void; onWybierz: (p: ProduktZamiennika) => void }) {
  const [fraza, setFraza] = useState('')
  const [wyniki, setWyniki] = useState<ProduktZamiennika[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [szuka, start] = useTransition()
  const szukaj = () =>
    start(async () => {
      const r = await szukajZamiennikaKarta(lineId, fraza)
      setBlad(r.blad)
      setWyniki(r.blad ? null : r.produkty)
    })
  const idPola = `zp-fraza-${lineId}`
  return (
    <Modal otwarty={otwarte} onZamknij={onZamknij} tytul="Zamień produkt" szeroki stopka={<Przycisk onClick={onZamknij}>Zamknij</Przycisk>}>
      <p className="small kz-bez-marginesu">
        Zamiast brakującego „{tytul}” do paczki pójdzie wybrany produkt, po tej samej cenie. Zamiana zapisze się dopiero po „Zapisz decyzje” albo „Zapisz pozycje” pod tabelą.
      </p>
      <div className="kz-szukaj">
        <div className="field">
          <label htmlFor={idPola}>Szukaj produktu (SKU, nazwa albo EAN)</label>
          {/* bez `name`: pole nie wchodzi do formularza pozycji; Enter szuka zamiast wysyłać formularz */}
          <input
            id={idPola}
            className="input"
            value={fraza}
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            data-fokus=""
            onChange={(e) => setFraza(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                szukaj()
              }
            }}
          />
        </div>
        <Przycisk wariant="glowny" onClick={szukaj} ladowanie={szuka}>
          Szukaj
        </Przycisk>
      </div>
      {blad && <p className="small kz-zamiennik-brak">{blad}</p>}
      {wyniki && !wyniki.length && <p className="small muted">Nic nie pasuje. Szukamy wśród aktywnych produktów magazynowych (bez zestawów).</p>}
      {wyniki && wyniki.length > 0 && (
        <ul className="kz-wyniki" aria-label="Wyniki wyszukiwania">
          {wyniki.map((p) => (
            <li key={p.sku} className="kz-wynik">
              <span className="kz-wynik-opis">
                <b>{p.nazwa}</b>
                <span className="sub mono">
                  SKU {p.sku}
                  {p.ean ? ` · EAN ${p.ean}` : ''}
                </span>
              </span>
              <span className="kz-wynik-stan">
                <Odznaka ton={p.dostepne && p.dostepne > 0 ? 'sukces' : 'neutralny'} rozmiar="sm">
                  dostępne {qty(p.dostepne ?? 0, p.jednostka)}
                </Odznaka>
              </span>
              {p.powod ? (
                <span className="small muted kz-wynik-akcja">{p.powod}</span>
              ) : (
                <span className="kz-wynik-akcja">
                  <Przycisk rozmiar="sm" wariant="glowny" onClick={() => onWybierz(p)}>
                    Wybierz
                  </Przycisk>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
