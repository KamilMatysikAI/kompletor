'use client'
// Ustawienia → Przewoźnicy → karta „Po utworzeniu etykiety”: procedura firmy (trzy opcje, jeden zapis)
// i lista kontrolna zamówień z etykietą, ale bez domkniętego pakowania, z przyciskiem „Domknij” przy każdym.
// Sekcja istniejącego ekranu, bez nowej pozycji w menu.
import Link from 'next/link'
import { useActionState } from 'react'
import { Karta, PasekZapisu, PrzyciskPotwierdz, ToastPoAkcji, WyborJednej } from '@/app/ui'
import type { ProceduraPoEtykiecie } from '@/lib/wysylka/po-etykiecie'
import { domknijZamowienie, zapiszProcedure, type StanDomkniecia, type StanPoEtykiecie } from './akcje-po-etykiecie'

export interface ZamowienieDoDomkniecia {
  id: string
  numer: string
  status: string
  przesylkaOd: string
}

export function FormularzPoEtykiecie({
  procedura,
  opisy,
  doDomkniecia,
  razem,
  mozeDomknac,
}: {
  procedura: ProceduraPoEtykiecie
  opisy: Record<ProceduraPoEtykiecie, { nazwa: string; opis: string }>
  doDomkniecia: ZamowienieDoDomkniecia[]
  razem: number
  /** „Domknij” pakuje: wymaga uprawnienia „Spakuj” z karty zamówienia (`zamowienia.przejscia`). */
  mozeDomknac: boolean
}) {
  const [stan, akcja, trwa] = useActionState<StanPoEtykiecie, FormData>(zapiszProcedure, {})
  const p = stan.procedura ?? procedura
  const opcje = (Object.keys(opisy) as ProceduraPoEtykiecie[]).map((k) => ({ wartosc: k, etykieta: opisy[k].nazwa, opis: opisy[k].opis }))
  return (
    <Karta
      tytul="Po utworzeniu etykiety"
      opis="Co oznacza w Twojej firmie utworzenie etykiety. Pakowanie idzie tą samą drogą co przycisk „Spakuj”: faktura według ustawień dokumentów i zdjęcie towaru ze stanu. Gdy coś stoi na przeszkodzie (brak towaru, „Do wyjaśnienia”, błąd faktury), etykieta zostaje, a zamówienie dostaje powód w historii i trafia na listę niżej."
      className="przew-po-etykiecie"
    >
      <form action={akcja} aria-label="Po utworzeniu etykiety">
        <ToastPoAkcji stan={stan} />
        <WyborJednej key={p} legenda="Utworzenie etykiety" name="poEtykiecie" opcje={opcje} domyslna={stan.potwierdz?.procedura ?? p} />
        {stan.potwierdz ? (
          <div className="alert warn" role="alert" style={{ margin: '12px 0' }}>
            <p style={{ margin: '0 0 8px' }}>
              Po zapisie automat w ciągu kilku minut domknie do <strong>{stan.potwierdz.liczba}</strong> zam. z listy niżej (etykieta z ostatnich 3 dni): wystawi fakturę według ustawień dokumentów i zdejmie towar ze stanu. Starsze zostają do ręcznego „Domknij”.
            </p>
            <label className="row" style={{ gap: 8, alignItems: 'center', minHeight: 44 }}>
              <input type="checkbox" name="potwierdzonaLiczba" value={String(stan.potwierdz.liczba)} style={{ width: 20, height: 20 }} />
              Rozumiem, domknij {stan.potwierdz.liczba} zam. od razu
            </label>
          </div>
        ) : null}
        <PasekZapisu oczekuje={trwa} />
      </form>
      <h3 style={{ margin: '16px 0 8px', fontSize: 'inherit' }}>Etykieta jest, pakowanie niedomknięte{razem ? ` (${razem})` : ''}</h3>
      {doDomkniecia.length === 0 ? (
        <p className="muted small">Nie ma takich zamówień.</p>
      ) : (
        <>
          <p className="muted small">
            Zamówienia z utworzoną przesyłką, które są jeszcze przed „Spakowane”. Przy ustawieniu innym niż „Nic nie zmieniaj” automat próbuje je domknąć sam co kilka minut; zostają tu te, przy których coś stoi (powód jest w historii na karcie zamówienia). „Domknij” przeprowadza je według ustawienia powyżej (przy „Nic nie zmieniaj”: do „Spakowane”).
            {mozeDomknac ? '' : ' Domknąć może osoba z uprawnieniem do zmiany statusu na karcie zamówienia.'}
            {razem > doDomkniecia.length ? ` Pokazuję ${doDomkniecia.length} najstarszych.` : ''}
          </p>
          <table className="tbl cards">
            <thead>
              <tr>
                <th>Zamówienie</th>
                <th>Status</th>
                <th>Przesyłka od</th>
                <th className="right">Akcja</th>
              </tr>
            </thead>
            <tbody>
              {doDomkniecia.map((z) => (
                <WierszDomkniecia key={z.id} z={z} procedura={p} mozeDomknac={mozeDomknac} />
              ))}
            </tbody>
          </table>
        </>
      )}
    </Karta>
  )
}

function WierszDomkniecia({ z, procedura, mozeDomknac }: { z: ZamowienieDoDomkniecia; procedura: ProceduraPoEtykiecie; mozeDomknac: boolean }) {
  const dalej = procedura === 'DO_WYSLANIA' ? ', potem status „Do wysłania” (odbiór osobisty: „Do odbioru”), gdy faktura jest gotowa' : ''
  const [stan, akcja, trwa] = useActionState<StanDomkniecia, FormData>(domknijZamowienie, {})
  return (
    <tr>
      <td data-label="Zamówienie">
        <Link href={`/zamowienia/${z.id}`}>{z.numer}</Link>
      </td>
      <td data-label="Status">{z.status}</td>
      <td data-label="Przesyłka od">{z.przesylkaOd}</td>
      <td data-label="Akcja" className="right">
        {mozeDomknac ? (
          <form action={akcja}>
            <ToastPoAkcji stan={stan} />
            <input type="hidden" name="orderId" value={z.id} />
            <PrzyciskPotwierdz
              rozmiar="sm"
              ladowanie={trwa}
              tytul={`Domknąć ${z.numer}?`}
              tak="Tak, domknij"
              pytanie={`Kompletor spakuje zamówienie ${z.numer} tak samo jak przycisk „Spakuj”: wystawi fakturę według ustawień dokumentów, zdejmie towar ze stanu i ustawi status „Spakowane”${dalej}. Tego nie cofa się jednym kliknięciem.`}
            >
              Domknij
            </PrzyciskPotwierdz>
          </form>
        ) : (
          <span className="muted small">Bez uprawnienia</span>
        )}
      </td>
    </tr>
  )
}
