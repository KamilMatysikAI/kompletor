'use client'
// „Popraw adres i punkt odbioru”: przed nadaniem, dla osób z `klienci.dane`. Otwarcie formularza pobiera
// obecne wartości (wpis w dzienniku podglądów), zapis idzie jako poprawka człowieka (automat z kanału jej nie nadpisze).
// Po utworzeniu przesyłki formularza nie ma: adres zmienia się wtedy w panelu przewoźnika.
// zapis przez `onSubmit`, nie `<form action={fn}>`: React 19 po akcji funkcyjnej sam czyści formularz
// (pola wracały do wartości z otwarcia, choć zapis się udał, a po błędzie ginęły wpisane dane). Po udanym zapisie pola
// startują od zapisanych wartości, a blok nadania obok dostaje sygnał, żeby odświeżyć stan (stary powód blokady znika).
import { useEffect, useRef, useState, useTransition } from 'react'
import { WyszukiwarkaPunktow } from './wyszukiwarka-punktow'
import type { PoprawkaDostawy } from '@/lib/klienci/poprawka'
import { PUNKT_Z_ALLEGRO } from '@/lib/wysylka/siec-punktow'
import { idFormularzaPoprawki, naOtwarciePoprawki, naPoprawkeAdresu, ogloszPoprawkeAdresu } from '../../_komponenty/poprawka-adresu-zdarzenie'
import { daneDoPoprawkiAkcja, poprawAdresAkcja, type WynikPrzyciskuPrzesylki } from './akcje-przesylka'

export const POLA: { nazwa: string; klucz: keyof PoprawkaDostawy; etykieta: string; autocomplete?: string }[] = [
  { nazwa: 'imie', klucz: 'imieNazwisko', etykieta: 'Imię i nazwisko', autocomplete: 'name' },
  { nazwa: 'firma', klucz: 'firma', etykieta: 'Firma', autocomplete: 'organization' },
  { nazwa: 'ulica', klucz: 'ulica', etykieta: 'Ulica', autocomplete: 'address-line1' },
  { nazwa: 'dom', klucz: 'numerDomu', etykieta: 'Numer domu' },
  { nazwa: 'lokal', klucz: 'numerLokalu', etykieta: 'Numer lokalu' },
  { nazwa: 'kod', klucz: 'kodPocztowy', etykieta: 'Kod pocztowy (NN-NNN)', autocomplete: 'postal-code' },
  { nazwa: 'miasto', klucz: 'miasto', etykieta: 'Miasto', autocomplete: 'address-level2' },
  { nazwa: 'telefon', klucz: 'telefon', etykieta: 'Telefon', autocomplete: 'tel' },
  { nazwa: 'punkt', klucz: 'punkt', etykieta: 'Punkt odbioru (np. kod paczkomatu)' },
]

// `punktZKanalu`: Wysyłam z Allegro bierze punkt z propozycji dostawy Allegro, więc pole punktu jest tylko do odczytu
// (wartość idzie w formularzu bez zmian, serwer i tak odmawia zmiany), a wyszukiwarki punktów nie ma
export function PoprawAdres({ orderId, punktZKanalu = false }: { orderId: string; punktZKanalu?: boolean }) {
  const [dane, setDane] = useState<PoprawkaDostawy | null | undefined>(undefined)
  // klucz formularza: po udanym zapisie pola startują od zapisanych wartości (defaultValue liczy się tylko przy montażu)
  const [wersja, setWersja] = useState(0)
  const [wynik, setWynik] = useState<WynikPrzyciskuPrzesylki | null>(null)
  const [pending, start] = useTransition()
  const [zWyszukiwarki, setZWyszukiwarki] = useState(false)
  const punkt = useRef<HTMLInputElement>(null)
  const szczegoly = useRef<HTMLDetailsElement>(null)
  // adres zapisany gdzie indziej na karcie („Zatwierdź” podziału przez asystenta AI): formularz otwarty
  // wczytuje świeże wartości, zamknięty wczyta je przy otwarciu. Własny zapis też ogłasza zdarzenie, ale wtedy pola mają
  // już zapisane wartości, więc go pomijamy (bez drugiego wpisu w dzienniku podglądów).
  const wlasnyZapis = useRef(false)
  useEffect(
    () =>
      naPoprawkeAdresu(orderId, () => {
        if (wlasnyZapis.current) {
          wlasnyZapis.current = false
          return
        }
        setWynik(null)
        if (szczegoly.current?.open) start(async () => {
          setDane(await daneDoPoprawkiAkcja(orderId))
          setWersja((v) => v + 1)
        })
        else setDane(undefined)
      }),
    [orderId],
  )
  // przycisk przy odmowie przewoźnika albo ostrzeżeniu podglądu („pole Firma jest za długie”) otwiera
  // formularz i stawia kursor w tym polu, gdy pola są już wczytane (inaczej po wczytaniu, efekt niżej)
  const [polePoFokusie, setPolePoFokusie] = useState<string | null>(null)
  useEffect(
    () =>
      naOtwarciePoprawki(orderId, (pole) => {
        if (!POLA.some((p) => p.nazwa === pole)) return
        const d = szczegoly.current
        if (!d) return
        d.open = true
        d.scrollIntoView({ block: 'start', behavior: 'smooth' })
        setPolePoFokusie(pole)
      }),
    [orderId],
  )
  useEffect(() => {
    if (!polePoFokusie || dane === undefined) return
    const el = document.getElementById(`pa-${polePoFokusie}`)
    if (el instanceof HTMLInputElement) {
      el.focus()
      el.select()
    }
    setPolePoFokusie(null)
  }, [polePoFokusie, dane, wersja])
  const otworz = (e: React.SyntheticEvent<HTMLDetailsElement>) => {
    if (e.currentTarget.open && dane === undefined) start(async () => setDane(await daneDoPoprawkiAkcja(orderId)))
  }
  const zapisz = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setWynik(null)
    start(async () => {
      const w = await poprawAdresAkcja(orderId, form)
      setWynik(w)
      if (!w.blad && w.zapisane) {
        setDane(w.zapisane)
        setZWyszukiwarki(false)
        setWersja((v) => v + 1)
        wlasnyZapis.current = true
        ogloszPoprawkeAdresu(orderId)
      }
    })
  }
  const bladPola = wynik?.blad && wynik.pole && POLA.some((p) => p.nazwa === wynik.pole) ? wynik.pole : null
  return (
    <details ref={szczegoly} onToggle={otworz} id={idFormularzaPoprawki(orderId)}>
      <summary className="btn ghost">Popraw adres albo punkt odbioru przed nadaniem</summary>
      {dane === undefined ? (
        <p className="small muted">Wczytuję…</p>
      ) : (
        <form key={wersja} onSubmit={zapisz} className="stack">
          <div className="grid g2">
            {POLA.map((p) => (
              <div key={p.nazwa} className="field">
                <label htmlFor={`pa-${p.nazwa}`}>{p.etykieta}</label>
                <input
                  id={`pa-${p.nazwa}`}
                  name={p.nazwa}
                  className="input"
                  defaultValue={dane?.[p.klucz] ?? ''}
                  autoComplete={p.autocomplete ?? 'off'}
                  ref={p.nazwa === 'punkt' ? punkt : undefined}
                  onInput={p.nazwa === 'punkt' ? () => setZWyszukiwarki(false) : undefined}
                  {...(p.nazwa === 'punkt' && punktZKanalu ? { readOnly: true, 'aria-describedby': 'pa-punkt-allegro' } : {})}
                  {...(bladPola === p.nazwa ? { 'aria-invalid': true as const, 'aria-describedby': `pa-${p.nazwa}-blad` } : {})}
                />
                {p.nazwa === 'punkt' && punktZKanalu && (
                  <p className="small muted" id="pa-punkt-allegro">
                    {PUNKT_Z_ALLEGRO}
                  </p>
                )}
                {bladPola === p.nazwa && (
                  <p className="ui-blad" id={`pa-${p.nazwa}-blad`} role="alert">
                    {wynik!.blad}
                  </p>
                )}
              </div>
            ))}
          </div>
          {!punktZKanalu && (
            <WyszukiwarkaPunktow
              orderId={orderId}
              onWybierz={(nazwa) => {
                if (punkt.current) punkt.current.value = nazwa
                setZWyszukiwarki(true)
              }}
            />
          )}
          {zWyszukiwarki && <input type="hidden" name="punkt_z_wyszukiwarki" value="tak" />}
          <p className="small muted">Zmiana zapisuje się w dzienniku podglądów danych klientów (Ustawienia → Zespół i dostęp → Dane klientów). Dane do faktury i e-mail zostają bez zmian.</p>
          <div className="actions">
            <button type="submit" className="btn" disabled={pending}>
              {pending ? 'Zapisuję…' : 'Zapisz poprawkę'}
            </button>
          </div>
          {wynik?.blad && !bladPola && (
            <div className="banner red" role="alert">
              {wynik.blad}
            </div>
          )}
          {wynik?.info && (
            <div className="banner blue" role="status">
              {wynik.info}
            </div>
          )}
        </form>
      )}
    </details>
  )
}
