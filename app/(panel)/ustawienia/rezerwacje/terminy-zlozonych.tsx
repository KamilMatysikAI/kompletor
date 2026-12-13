'use client'
// Zasady rezerwacji → „Nieopłacone już złożone”: podgląd zamówień, którym bieżące zasady skrócą terminy,
// odznaczanie pojedynczych i skrócenie zaznaczonych. Otwiera się sam po zapisie krótszych zasad (`otworz` rośnie)
// albo przyciskiem. Zamówienia, których klient dostał już przypomnienie z datą anulowania, i te bez towaru (0 szt.)
// są domyślnie odznaczone (`domyslnieOdznaczone`). Styl jak sąsiednie karty: karta z nagłówkiem, tabela `tbl cards` jak bufor bezpieczeństwa.
import { useEffect, useState, useTransition } from 'react'
import type { StanSkrocenia } from '@/lib/panel/skrocenie-terminow-opis'
import { zamowien } from '@/lib/panel/skrocenie-terminow-opis'
import { pokazTerminyZlozonych, zastosujTerminyZlozonych } from './akcje'

/** Zamówienia odznaczone na start podglądu. */
const domyslnieOdznaczone = (s: StanSkrocenia): ReadonlySet<string> =>
  new Set(s.etap === 'podglad' ? s.podglad.pozycje.filter((p) => p.domyslnieOdznaczone).map((p) => p.id) : [])

export function TerminyZlozonych({ otworz = 0, poczatek = { etap: 'zamkniety' } }: { otworz?: number; poczatek?: StanSkrocenia }) {
  const [stan, setStan] = useState<StanSkrocenia>(poczatek)
  const [odznaczone, setOdznaczone] = useState<ReadonlySet<string>>(() => domyslnieOdznaczone(poczatek))
  const [trwa, start] = useTransition()

  const pokaz = () =>
    start(async () => {
      const nowy = await pokazTerminyZlozonych()
      setOdznaczone(domyslnieOdznaczone(nowy))
      setStan(nowy)
    })
  useEffect(() => {
    if (otworz > 0) pokaz()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tylko po kolejnym zapisie krótszych zasad
  }, [otworz])

  const zastosuj = (fd: FormData) =>
    start(async () => {
      setStan(await zastosujTerminyZlozonych(stan, fd))
    })

  const pozycje = stan.etap === 'podglad' ? stan.podglad.pozycje : []
  const zaznaczone = pozycje.filter((p) => !odznaczone.has(p.id))
  const poTerminie = zaznaczone.filter((p) => p.poTerminie).length
  const wszystkie = zaznaczone.length === pozycje.length
  const zTerminemNaPismie = pozycje.some((p) => p.klientDostalTermin)
  const bezTowaru = pozycje.some((p) => p.sztuk === 0)
  const przelacz = (id: string) =>
    setOdznaczone((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const zamknij = () => setStan({ etap: 'zamkniety' })
  const ponownie = (
    <button type="button" className="btn small" onClick={pokaz} disabled={trwa}>
      {trwa ? 'Sprawdzam…' : 'Sprawdź jeszcze raz'}
    </button>
  )

  return (
    <section className="card" aria-labelledby="h-zlozone" style={{ marginTop: 16 }} aria-busy={trwa || undefined}>
      <div className="card-head">
        <h2 id="h-zlozone">Nieopłacone już złożone</h2>
        <span className="muted small">Krótsze zasady dla zamówień przyjętych przed zmianą, żeby ich towar szybciej wrócił do sprzedaży</span>
      </div>

      {stan.etap === 'zamkniety' && (
        <>
          <p className="small" style={{ marginTop: 0 }}>
            Zmiana zasad dotyczy zamówień przyjmowanych od zapisu. Tu możesz skrócić terminy także nieopłaconym zamówieniom w „Nowe”, które już
            czekają. Najpierw zobaczysz listę, nic się nie zmieni bez potwierdzenia.
          </p>
          <button type="button" className="btn small" onClick={pokaz} disabled={trwa}>
            {trwa ? 'Sprawdzam…' : 'Sprawdź, które skrócą terminy'}
          </button>
        </>
      )}

      {stan.etap === 'blad' && (
        <>
          <p className="ui-blad" role="alert" style={{ marginTop: 0 }}>
            {stan.komunikat}
          </p>
          {ponownie}
        </>
      )}

      {stan.etap === 'wynik' && (
        <>
          <p className={stan.ok ? 'small pol-ok' : 'small pol-pending'} role="status" style={{ marginTop: 0 }}>
            {stan.komunikat}
          </p>
          <div className="pol-actions">{ponownie}</div>
        </>
      )}

      {stan.etap === 'podglad' && pozycje.length === 0 && (
        <>
          <p className="small" style={{ marginTop: 0 }} role="status">
            Żadne nieopłacone zamówienie nie dostanie krótszego terminu według obecnych zasad.
          </p>
          {stan.podglad.pominiete && <p className="muted small">{stan.podglad.pominiete}</p>}
          <button type="button" className="btn ghost small" onClick={zamknij}>
            Zamknij
          </button>
        </>
      )}

      {stan.etap === 'podglad' && pozycje.length > 0 && (
        <form action={zastosuj} aria-label="Skrócenie terminów nieopłaconych już złożonych">
          <input type="hidden" name="wersja" value={stan.podglad.wersja} />
          <p className="small" style={{ marginTop: 0 }}>
            Nowe terminy według obecnych zasad, liczone od złożenia zamówienia. Termin nigdy się nie wydłuża, a zamówienie zawsze ma co najmniej
            jeden dzień roboczy od teraz, żeby przelew w drodze zdążył. Wysłane przypomnienie o płatności zostaje. Odznacz zamówienia, które mają
            zachować stary termin.
          </p>
          {zTerminemNaPismie && (
            <p className="small">
              Zamówienia z oznaczeniem „klient dostał termin” są odznaczone: klient ma w mailu z przypomnieniem starą datę anulowania, a po
              skróceniu zamówienie anulowałoby się wcześniej, bez nowej wiadomości do niego. Zaznacz je tylko świadomie.
            </p>
          )}
          {bezTowaru && (
            <p className="small">Zamówienia, które nie trzymają towaru (0 szt.), też są odznaczone: skrócenie nic nie zwolni, a klient straci czas na dopłatę.</p>
          )}
          {poTerminie > 0 && (
            <p className="small pol-pending" role="status">
              Po terminie według nowych zasad: {zamowien(poTerminie)}. Bez wpłaty anulują się po dniu roboczym zapasu, także w sklepie.
            </p>
          )}
          <table className="tbl cards pol-zl">
            <thead>
              <tr>
                <th scope="col" className="pol-zl-chk">
                  <input
                    type="checkbox"
                    aria-label="Zaznacz wszystkie"
                    checked={wszystkie}
                    onChange={() => setOdznaczone(wszystkie ? new Set(pozycje.map((p) => p.id)) : new Set())}
                  />
                </th>
                <th scope="col">Zamówienie</th>
                <th scope="col">Złożone</th>
                <th scope="col">Stary termin</th>
                <th scope="col">Nowy termin</th>
                <th scope="col" className="right">
                  Trzyma
                </th>
              </tr>
            </thead>
            <tbody>
              {pozycje.map((p) => (
                <tr key={p.id}>
                  <td data-label="Skrócić" className="pol-zl-chk">
                    <input
                      type="checkbox"
                      name="zamowienie"
                      value={p.id}
                      checked={!odznaczone.has(p.id)}
                      onChange={() => przelacz(p.id)}
                      aria-label={`Skróć termin zamówienia ${p.numer}`}
                    />
                  </td>
                  <td data-label="Zamówienie">
                    <a href={`/zamowienia/${p.id}`}>
                      <b>{p.numer}</b>
                    </a>
                  </td>
                  <td data-label="Złożone" className="mono small">
                    {p.zlozone}
                  </td>
                  <td data-label="Stary termin" className="mono small">
                    {p.staryTermin}
                  </td>
                  <td data-label="Nowy termin">
                    <span className="mono small">{p.nowyTermin}</span>
                    {p.poTerminie && (
                      <>
                        {' '}
                        <span className="chip amber">po terminie</span>
                      </>
                    )}
                    {p.klientDostalTermin && (
                      <>
                        {' '}
                        <span className="chip blue">klient dostał termin {p.klientDostalTermin}</span>
                      </>
                    )}
                  </td>
                  <td data-label="Trzyma" className="right">
                    {p.sztuk} szt.
                    {p.sztuk === 0 && <span className="muted small"> (nie trzyma towaru)</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {stan.podglad.pominiete && <p className="muted small">{stan.podglad.pominiete}</p>}
          <div className="pol-actions">
            <button type="submit" className="btn primary" disabled={trwa || zaznaczone.length === 0}>
              {trwa ? 'Skracam…' : `Skróć terminy (${zaznaczone.length})`}
            </button>
            <button type="button" className="btn ghost" onClick={zamknij} disabled={trwa}>
              Anuluj
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
