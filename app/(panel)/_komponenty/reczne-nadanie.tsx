'use client'

import { useState } from 'react'
import { PoleTekstowe, Przycisk, Wybor } from '@/app/ui'
import { poprawnaRecznaPaczka, type RecznaPaczka } from '@/lib/wysylka/profil-paczki'
import type { uslugiNadaniaAkcja } from '../zamowienia/[id]/akcje-przesylka'

const BOKI = [
  ['dlugosc', 'Długość'],
  ['szerokosc', 'Szerokość'],
  ['wysokosc', 'Wysokość'],
] as const

export type UslugiNadania = NonNullable<Awaited<ReturnType<typeof uslugiNadaniaAkcja>>>

export function paczkaZFormularza(form: FormData): RecznaPaczka | null {
  const kg = String(form.get('waga') ?? '').trim().replace(',', '.')
  if (!/^\d+(?:\.\d{1,3})?$/.test(kg)) return null
  const paczka = {
    weightG: Math.round(Number(kg) * 1000),
    lengthCm: Number(form.get('dlugosc')),
    widthCm: Number(form.get('szerokosc')),
    heightCm: Number(form.get('wysokosc')),
  }
  return poprawnaRecznaPaczka(paczka) ? paczka : null
}

export function ReczneNadanie({ orderId, uslugi, modul, dostepna, pending, blokada, zmien, nadaj, wroc }: {
  orderId: string
  uslugi: UslugiNadania
  modul: string | null
  dostepna: boolean
  pending: boolean
  blokada: string | null
  zmien: (klucz: string) => void
  nadaj: (paczka: RecznaPaczka) => void
  wroc: () => void
}) {
  const [wybor, setWybor] = useState(uslugi.obecna ?? '')
  const [blad, setBlad] = useState(false)
  const opcje = uslugi.opcje.map(o => ({ wartosc: o.klucz, etykieta: o.etykieta }))
  if (!opcje.some(o => o.wartosc === uslugi.obecna)) opcje.unshift({ wartosc: uslugi.obecna ?? '', etykieta: modul ?? 'Usługa z zamówienia' })
  const zmiana = wybor !== (uslugi.obecna ?? '')
  return (
    <form className="stack" onSubmit={e => {
      e.preventDefault()
      if (pending || blokada || zmiana || !dostepna) return
      const paczka = paczkaZFormularza(new FormData(e.currentTarget))
      setBlad(!paczka)
      if (paczka) nadaj(paczka)
    }}>
      <Wybor id={`usluga-${orderId}`} etykieta="Przewoźnik i usługa" opcje={opcje} value={wybor} disabled={pending} onChange={e => setWybor(e.target.value)} />
      {uslugi.metoda && <p className="small muted">Wybór kupującego: {uslugi.metoda}</p>}
      {wybor.endsWith(':WYSYLAM_Z_ALLEGRO') && <p className="small">Allegro użyje usługi i danych dostawy z zakupu w Allegro.</p>}
      {zmiana ? (
        <>
          <p className="small">Zapis zmieni usługę w zamówieniu. Opłata klienta pozostanie bez zmian. Wysyłkę poza Allegro rozliczasz z przewoźnikiem.</p>
          <Przycisk ladowanie={pending} onClick={() => zmien(wybor)}>Zapisz usługę w zamówieniu</Przycisk>
        </>
      ) : dostepna ? (
        <>
          <div className="grid g2">
            <PoleTekstowe id={`waga-${orderId}`} etykieta="Waga (kg)" name="waga" inputMode="decimal" placeholder="np. 1,25" required disabled={pending} />
            {BOKI.map(([name, etykieta]) => (
              <PoleTekstowe key={name} id={`${name}-${orderId}`} etykieta={`${etykieta} (cm)`} name={name} type="number" inputMode="numeric" min={1} max={300} step={1} required disabled={pending} />
            ))}
          </div>
          {uslugi.pobranie && <p className="small">Pobranie zgodnie z zamówieniem.</p>}
          {blad && <p role="alert">Podaj wagę od 0,001 do 100 kg i pełne centymetry od 1 do 300.</p>}
          <Przycisk type="submit" wariant="glowny" ladowanie={pending} powodWylaczenia={blokada}>Nadaj paczkę</Przycisk>
        </>
      ) : <p>Ta usługa korzysta z gotowych gabarytów. Wybierz inną usługę lub wróć do szybkiego nadania.</p>}
      <Przycisk disabled={pending} onClick={wroc}>Wróć do szybkiego nadania</Przycisk>
    </form>
  )
}
