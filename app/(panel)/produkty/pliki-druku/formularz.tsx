'use client'
// Produkty → Wgraj pliki do druku: wybór rodzaju i wielu PDF-ów, podział na paczki (liczba plików i bajty w granicach
// trasy wgrywania), wysyłka paczek PO KOLEI na /api/wgraj/produkty-pliki-druku, postęp i raport do skopiowania.
// Przerwanie w połowie niczego nie psuje: wgrane paczki zostają, ponowne wgranie tych samych plików je podmienia.
import { useId, useState } from 'react'
import { useToast } from '@/app/ui'
import { wyslijDoTrasy } from '@/lib/files/wgrywanie-klient'
import { kluczNazwy, raportTekstowy, type WynikPlikuImportu } from '@/lib/produkty/pliki-druku-import'
import type { StanImportuPlikowDruku } from './akcje'

const ETYKIETA: Record<Exclude<WynikPlikuImportu['stan'], 'przypiety'>, string> = {
  'nie-znaleziono': 'nie znaleziono produktu',
  niejednoznaczne: 'niejednoznaczne',
  blad: 'błąd',
}

/** Paczki po kolei: najwyżej `maxPlikow` plików i `maxBajtow` bajtów (pojedynczy duży plik idzie sam). */
function naPaczki(pliki: File[], maxPlikow: number, maxBajtow: number): File[][] {
  const paczki: File[][] = []
  let biezaca: File[] = []
  let bajty = 0
  for (const f of pliki) {
    if (biezaca.length && (biezaca.length >= maxPlikow || bajty + f.size > maxBajtow)) {
      paczki.push(biezaca)
      biezaca = []
      bajty = 0
    }
    biezaca.push(f)
    bajty += f.size
  }
  if (biezaca.length) paczki.push(biezaca)
  return paczki
}

export function WgrajPlikiDruku({
  rodzaje,
  maxBajtowPliku,
  maxPlikowPaczki,
  maxBajtowPaczki,
}: {
  rodzaje: { id: string; nazwa: string }[]
  maxBajtowPliku: number
  maxPlikowPaczki: number
  maxBajtowPaczki: number
}) {
  const id = useId()
  const toast = useToast()
  const [w, setW] = useState(false)
  const [postep, setPostep] = useState<{ wgrane: number; wszystkie: number } | null>(null)
  const [wyniki, setWyniki] = useState<WynikPlikuImportu[] | null>(null)
  const [przerwano, setPrzerwano] = useState<string | null>(null)
  const maxMb = Math.round(maxBajtowPliku / 1024 / 1024)

  async function wyslij(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const rodzaj = String(form.get('rodzaj') ?? '')
    // bez wyboru przeglądarka wysyła pusty wpis bez nazwy; pusty plik z nazwą idzie do raportu jako błąd
    const wybrane = form.getAll('pliki').filter((v): v is File => v instanceof File && (v.size > 0 || v.name !== ''))
    if (!wybrane.length) {
      setPrzerwano('Wybierz pliki PDF do wgrania.')
      return
    }
    // przed wysyłką: puste i za duże pliki oraz powtórzone nazwy (ten sam produkt dwa razy) od razu do raportu
    const ileNazw = new Map<string, number>()
    for (const f of wybrane) {
      const k = kluczNazwy(f.name).toLocaleLowerCase('pl')
      ileNazw.set(k, (ileNazw.get(k) ?? 0) + 1)
    }
    const lokalne: WynikPlikuImportu[] = []
    const doWyslania: File[] = []
    for (const f of wybrane) {
      if (f.size === 0) lokalne.push({ nazwa: f.name, stan: 'blad', powod: 'Plik jest pusty.' })
      else if (f.size > maxBajtowPliku) lokalne.push({ nazwa: f.name, stan: 'blad', powod: `Plik jest za duży (najwyżej ${maxMb} MB).` })
      else if ((ileNazw.get(kluczNazwy(f.name).toLocaleLowerCase('pl')) ?? 0) > 1)
        lokalne.push({ nazwa: f.name, stan: 'niejednoznaczne', powod: 'Kilka wybranych plików ma tę samą nazwę. Zostaw jeden.' })
      else doWyslania.push(f)
    }
    setW(true)
    setPrzerwano(null)
    const zebrane: WynikPlikuImportu[] = [...lokalne]
    setWyniki(null)
    let gotowe = lokalne.length
    setPostep({ wgrane: gotowe, wszystkie: wybrane.length })
    const paczki = naPaczki(doWyslania, maxPlikowPaczki, maxBajtowPaczki)
    for (const [i, paczka] of paczki.entries()) {
      const f = new FormData()
      f.set('rodzaj', rodzaj)
      for (const p of paczka) f.append('pliki', p)
      const o = await wyslijDoTrasy<StanImportuPlikowDruku>('produkty-pliki-druku', f)
      const blad = 'blad' in o ? o.blad : 'przekierowanie' in o ? 'Sesja wygasła. Zaloguj się ponownie i wgraj pliki jeszcze raz.' : o.stan.blad
      if (blad || !('stan' in o) || !o.stan.wyniki) {
        // paczka odrzucona w całości (sesja, limit, połączenie): przerywamy, wgrane paczki zostają
        // przy zerwanym połączeniu serwer mógł zapisać bieżącą paczkę; ponowne wgranie jest bezpieczne (podmiana)
        const niewiadomo = 'blad' in o
        for (const p of paczka) zebrane.push({ nazwa: p.name, stan: 'blad', powod: niewiadomo ? 'Nie wiadomo, czy wgrano: wgraj ponownie.' : 'Nie wgrano: wgrywanie przerwane.' })
        for (const p of paczki.slice(i + 1).flat()) zebrane.push({ nazwa: p.name, stan: 'blad', powod: 'Nie wgrano: wgrywanie przerwane.' })
        setPrzerwano(`${blad ?? 'Nie udało się wgrać plików.'} Wgrane wcześniej pliki zostały zapisane; resztę wgraj ponownie.`)
        break
      }
      zebrane.push(...o.stan.wyniki)
      gotowe += paczka.length
      setPostep({ wgrane: gotowe, wszystkie: wybrane.length })
    }
    setWyniki(zebrane)
    setW(false)
  }

  const przypiete = wyniki?.filter((x) => x.stan === 'przypiety') ?? []
  const zastapione = przypiete.filter((x) => x.stan === 'przypiety' && x.zastapiono).length
  const problemy = wyniki?.filter((x) => x.stan !== 'przypiety') ?? []
  const raport = wyniki ? raportTekstowy(wyniki) : ''

  const kopiuj = async () => {
    try {
      await navigator.clipboard.writeText(raport)
      toast.sukces('Skopiowano raport.')
    } catch {
      toast.blad('Przeglądarka nie pozwoliła skopiować. Zaznacz tekst raportu i skopiuj go ręcznie.')
    }
  }

  return (
    <>
      <form onSubmit={wyslij} className="np-sku" aria-label="Wgraj pliki do druku">
        <div className="field">
          <label htmlFor={`${id}-rodzaj`}>Rodzaj pliku</label>
          <select className="input" id={`${id}-rodzaj`} name="rodzaj" required defaultValue={rodzaje[0]?.id}>
            {rodzaje.map((r) => (
              <option key={r.id} value={r.id}>
                {r.nazwa}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-pliki`}>Pliki PDF (do {maxMb} MB każdy, dowolnie wiele)</label>
          <input className="input" id={`${id}-pliki`} name="pliki" type="file" accept=".pdf,application/pdf" multiple required disabled={w} />
        </div>
        <button className="btn primary" type="submit" disabled={w}>
          {w ? 'Wgrywam…' : 'Wgraj'}
        </button>
      </form>

      <div role="status" aria-live="polite" className="pr-mt" data-postep="">
        {postep && (w || wyniki) && (
          <p className="small" style={{ margin: 0 }}>
            Sprawdzono {postep.wgrane} z {postep.wszystkie}
            {w ? '…' : '.'}
          </p>
        )}
      </div>

      {przerwano && (
        <div className="banner red pr-mt" role="alert">
          <div>{przerwano}</div>
        </div>
      )}

      {wyniki && (
        <div className="pr-mt" data-raport="">
          <div className={problemy.length ? 'banner amber' : 'banner leaf-soft'}>
            <div>
              Przypięte: <b>{przypiete.length}</b> (w tym zastąpione: <b>{zastapione}</b>) · nie znaleziono produktu: <b>{problemy.filter((x) => x.stan === 'nie-znaleziono').length}</b> ·
              niejednoznaczne: <b>{problemy.filter((x) => x.stan === 'niejednoznaczne').length}</b> · błędy: <b>{problemy.filter((x) => x.stan === 'blad').length}</b>
            </div>
          </div>
          {problemy.length > 0 && (
            <table className="tbl cards pr-mt">
              <thead>
                <tr>
                  <th scope="col">Plik</th>
                  <th scope="col">Co</th>
                </tr>
              </thead>
              <tbody>
                {problemy.slice(0, 500).map((x, i) => (
                  <tr key={i}>
                    <td data-label="Plik" className="mono" style={{ overflowWrap: 'anywhere' }}>
                      {x.nazwa}
                    </td>
                    <td data-label="Co">
                      <span className={x.stan === 'nie-znaleziono' ? 'chip' : 'chip red'}>{ETYKIETA[x.stan as keyof typeof ETYKIETA]}</span> {'powod' in x ? x.powod : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="field pr-mt">
            <label htmlFor={`${id}-raport`}>Raport do skopiowania</label>
            <textarea className="input mono" id={`${id}-raport`} readOnly rows={Math.min(12, raport.split('\n').length + 1)} value={raport} />
          </div>
          <button className="btn" type="button" onClick={kopiuj}>
            Kopiuj raport
          </button>
        </div>
      )}
    </>
  )
}
