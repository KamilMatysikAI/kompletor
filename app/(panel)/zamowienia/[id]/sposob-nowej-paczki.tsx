'use client'
// Sposób wysyłki NOWEJ paczki: dosyłki („Dośle później”) i paczki z „Podziel zamówienie”. Domyślnie jak w zamówieniu;
// inny wybór to ta sama zmiana co „Zmień sposób wysyłki” na karcie, zapisana na nowej paczce zaraz po jej utworzeniu
// (lib/wysylka/zmiana-sposobu.ts: `sprawdzSposobNowejPaczki` przed utworzeniem, `ustawSposobNowejPaczki` po).
// Pola mają przedrostek (`dosylka_<pozycja>_`, `paczka_`), bo jeden formularz pozycji niesie wybór dla wielu pozycji;
// nazwy po przedrostku jak w „Zmień sposób wysyłki”. Dane odbiorcy wczytywane dopiero po wyborze usługi, która ich
// potrzebuje (otwarcie = wpis w dzienniku podglądów, jak w poprawce adresu). Bramki sprawdza serwer.
import { useEffect, useRef, useState, useTransition } from 'react'
import type { PoprawkaDostawy } from '@/lib/klienci/poprawka'
import type { RodzajDostawy, StanSposobuNowejPaczki } from '@/lib/wysylka/zmiana-sposobu'
import { daneDoPoprawkiAkcja, szukajPunktowNowejPaczkiAkcja } from './akcje-przesylka'
import { POLA } from './popraw-adres'
import { WyszukiwarkaPunktow } from './wyszukiwarka-punktow'

const PODPOWIEDZ: Partial<Record<RodzajDostawy, string>> = {
  PUNKT: 'Ta usługa dowozi do punktu odbioru: podaj punkt tego przewoźnika.',
  ADRES: 'Kurier jedzie pod adres: ulica, kod pocztowy i miasto są wymagane. Punkt odbioru nie przechodzi na paczkę.',
  ADRES_LUB_PUNKT: 'Adres odbiorcy jest wymagany zawsze. Dostawa do punktu tego przewoźnika: dopisz jego kod; puste pole = kurier pod adres.',
  ODBIOR: 'Klient odbierze paczkę osobiście: dane odbiorcy zostają jak w zamówieniu.',
}

export function SposobNowejPaczki({
  orderId,
  przedrostek,
  stan,
  czego,
  onZmiana,
}: {
  /** Zamówienie, z którego paczka wychodzi (dane odbiorcy na start, wyszukiwarka punktów). */
  orderId: string
  przedrostek: string
  stan: StanSposobuNowejPaczki
  /** „dosyłki” albo „nowej paczki” (etykieta pola). */
  czego: string
  /** Etykieta wybranego sposobu (null = jak w zamówieniu), np. do podpisu przy przycisku okna. */
  onZmiana?: (etykieta: string | null) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [klucz, setKlucz] = useState('')
  const [dane, setDane] = useState<PoprawkaDostawy | null | undefined>(undefined)
  const [punkt, setPunkt] = useState('')
  const [zWyszukiwarki, setZWyszukiwarki] = useState(false)
  const [wczytuje, start] = useTransition()
  const wybrana = stan.opcje.find((o) => o.klucz === klucz) ?? null
  const pola = !!wybrana && (wybrana.rodzaj === 'PUNKT' || wybrana.rodzaj === 'ADRES' || wybrana.rodzaj === 'ADRES_LUB_PUNKT')
  const bezPobrania = !!wybrana && stan.pobranie && !wybrana.pobranie

  // „Anuluj” paska zapisu (form.reset) przywraca pola same, stan komponentu trzeba przywrócić ręcznie
  useEffect(() => {
    const f = ref.current?.closest('form')
    if (!f) return
    const onReset = () => {
      setKlucz('')
      setPunkt('')
      setZWyszukiwarki(false)
      onZmiana?.(null)
    }
    f.addEventListener('reset', onReset)
    return () => f.removeEventListener('reset', onReset)
  }, [onZmiana])

  const wybierz = (k: string) => {
    setKlucz(k)
    setZWyszukiwarki(false)
    const op = stan.opcje.find((o) => o.klucz === k) ?? null
    onZmiana?.(op?.etykieta ?? null)
    const potrzebne = !!op && (op.rodzaj === 'PUNKT' || op.rodzaj === 'ADRES' || op.rodzaj === 'ADRES_LUB_PUNKT')
    // punkt zamówienia zostaje tylko przy tym samym przewoźniku; inny przewoźnik = punkt jego sieci od nowa
    const tenSam = !!op && op.carrier === stan.obecna?.split(':')[0]
    if (potrzebne && dane === undefined)
      start(async () => {
        const d = await daneDoPoprawkiAkcja(orderId)
        setDane(d)
        setPunkt(tenSam ? (d?.punkt ?? '') : '')
      })
    else setPunkt(tenSam ? (dane?.punkt ?? '') : '')
  }

  const id = (p: string) => `${przedrostek}${p}-pole`
  return (
    <div ref={ref} className="stack">
      <div className="field">
        <label htmlFor={id('sposob')}>Sposób wysyłki {czego}</label>
        <select id={id('sposob')} name={`${przedrostek}sposob`} className="input" value={klucz} onChange={(e) => wybierz(e.target.value)}>
          <option value="">{`Jak w zamówieniu: ${stan.obecnaEtykieta}`}</option>
          {stan.opcje.map((o) => (
            <option key={o.klucz} value={o.klucz}>
              {`${o.etykieta}${stan.pobranie && !o.pobranie ? ' (bez pobrania)' : ''}`}
            </option>
          ))}
        </select>
        {!wybrana && stan.domyslnaBezNadania && (
          <p className="small kz-zamiennik-brak">
            Zamówienie idzie przez Wysyłam z Allegro, a ta usługa nadaje tylko zamówienie główne: {czego === 'dosyłki' ? 'dosyłkę' : 'nową paczkę'} wyślij przewoźnikiem z umowy firmy (wybierz go z listy).
          </p>
        )}
        {wybrana && PODPOWIEDZ[wybrana.rodzaj] && <p className="small muted">{PODPOWIEDZ[wybrana.rodzaj]}</p>}
      </div>
      {pola && (dane === undefined || wczytuje) && <p className="small muted">Wczytuję dane odbiorcy…</p>}
      {pola && dane !== undefined && !wczytuje && (
        <>
          <div className="grid g2">
            {POLA.filter((p) => p.nazwa !== 'punkt' || wybrana.rodzaj !== 'ADRES').map((p) => (
              <div key={`${klucz}-${p.nazwa}`} className="field">
                <label htmlFor={id(p.nazwa)}>{p.nazwa === 'punkt' ? `Punkt odbioru ${wybrana.rodzaj === 'PUNKT' ? '(wymagany)' : '(puste = kurier pod adres)'}` : p.etykieta}</label>
                {p.nazwa === 'punkt' ? (
                  <input
                    id={id(p.nazwa)}
                    name={`${przedrostek}punkt`}
                    className="input"
                    value={punkt}
                    autoComplete="off"
                    onChange={(e) => {
                      setPunkt(e.target.value)
                      setZWyszukiwarki(false)
                    }}
                  />
                ) : (
                  <input id={id(p.nazwa)} name={`${przedrostek}${p.nazwa}`} className="input" defaultValue={dane?.[p.klucz] ?? ''} autoComplete={p.autocomplete ?? 'off'} />
                )}
              </div>
            ))}
          </div>
          {wybrana.carrier === 'PACZKOMATY' && (
            <WyszukiwarkaPunktow
              orderId={orderId}
              zapis={czego === 'dosyłki' ? 'zapisz decyzję pod tabelą' : 'kliknij „Podziel”'}
              akcja={szukajPunktowNowejPaczkiAkcja}
              onWybierz={(nazwa) => {
                setPunkt(nazwa)
                setZWyszukiwarki(true)
              }}
            />
          )}
          {zWyszukiwarki && <input type="hidden" name={`${przedrostek}punkt_z_wyszukiwarki`} value="tak" />}
        </>
      )}
      {bezPobrania && (
        <div className="banner red" role="alert">
          „{wybrana.etykieta}” nie obsługuje pobrania, a zamówienie jest za pobraniem: wybierz usługę z pobraniem.
        </div>
      )}
      {wybrana && (
        <p className="small muted kz-bez-marginesu">
          Inny przewoźnik nie zmienia kwot zamówienia ani faktury: {czego === 'dosyłki' ? 'dosyłka' : 'nowa paczka'} ma kwotę zamówienia 0 zł (przy pobraniu pobiera wartość swoich pozycji), a koszt przesyłki rozliczasz z przewoźnikiem. Zmiana trafia do historii nowej paczki.
        </p>
      )}
    </div>
  )
}
