'use client'

import { useEffect, useRef, useState } from 'react'
import { Przelacznik, Przycisk, Tabela } from '@/app/ui'
import { odczytajRegulyAllegro, WALUTY_REGUL_ALLEGRO, type RegulaAllegro } from '@/lib/wysylka/reguly-allegro'

const kolumny = [
  { klucz: 'metoda', etykieta: 'ID lub pełna nazwa metody' },
  { klucz: 'waluta', etykieta: 'Waluta' },
  { klucz: 'limit', etykieta: 'Limit bezpłatnej ochrony' },
  { klucz: 'przedplata', etykieta: 'Przedpłata' },
  { klucz: 'pobranie', etykieta: 'Pobranie (COD)' },
  { klucz: 'waga', etykieta: 'Waga paczki' },
  { klucz: 'akcje', etykieta: 'Akcje' },
]

type Wiersz = { klucz: number; regula?: RegulaAllegro }

export function RegulyAllegro({ id, wartosc, blad }: { id: string; wartosc: string; blad?: string }) {
  const [zapisane] = useState<Wiersz[]>(() => odczytajRegulyAllegro(wartosc).map((regula, klucz) => ({ klucz, regula })))
  const [wiersze, setWiersze] = useState(zapisane)
  const kolejnyKlucz = useRef(wiersze.length)
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    const form = ref.current?.closest('form')
    const anuluj = (e: Event) => {
      // Formularz wysyła też sztuczny reset do paska zapisu po udanej akcji.
      if (e.isTrusted) setWiersze(zapisane)
    }
    form?.addEventListener('reset', anuluj)
    return () => form?.removeEventListener('reset', anuluj)
  }, [zapisane])

  useEffect(() => {
    // Dodanie i usunięcie wiersza zmienia FormData bez zdarzenia z kontrolki.
    ref.current?.dispatchEvent(new Event('change', { bubbles: true }))
  }, [wiersze])

  return (
    <section ref={ref} className="stack" aria-labelledby={`${id}-tytul`} aria-describedby={`${id}-pomoc${blad ? ` ${id}-blad` : ''}`}>
      <h3 id={`${id}-tytul`}>Reguły usług Allegro</h3>
      <p className="small" id={`${id}-pomoc`}>
        Wpisz dokładne ID metody lub pełną nazwę z Allegro, razem z przecinkami. Reguła z ID ma pierwszeństwo przed nazwą.
        Podaj potwierdzony limit bezpłatnej ochrony w walucie zamówienia. Przełączniki dotyczą ochrony opcjonalnej.
        Aby ustawić samą wagę, wpisz 0 i wyłącz oba przełączniki.
        Packeta i WEDO wymagają ochrony i bez potwierdzonego limitu nadanie jest zablokowane. Packeta wymaga rzeczywistej wagi paczki.
      </p>
      {blad && <p className="ui-blad" id={`${id}-blad`} role="alert">{blad}</p>}
      <input type="hidden" name={id} value={wartosc ? 'tak' : ''} />
      <Tabela
        id={id}
        etykieta="Reguły usług Allegro"
        kolumny={kolumny}
        pustyStan={<p className="small">Brak reguł usług.</p>}
        wiersze={wiersze.map(({ klucz, regula }, index) => {
          const prefix = `${id}-${klucz}`
          const nr = index + 1
          return {
            id: String(klucz),
            komorki: {
              metoda: <>
                <input type="hidden" name={`${id}-wiersz`} value={klucz} />
                <input className="input" name={`${prefix}-metoda`} defaultValue={regula?.metoda} required aria-label={`ID lub nazwa metody, reguła ${nr}`} />
              </>,
              waluta: <select className="input" name={`${prefix}-waluta`} defaultValue={regula?.waluta ?? 'PLN'} aria-label={`Waluta, reguła ${nr}`}>
                {WALUTY_REGUL_ALLEGRO.map((w) => <option key={w} value={w}>{w}</option>)}
              </select>,
              limit: <input className="input" name={`${prefix}-limit`} defaultValue={regula?.limit} inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" required aria-label={`Limit bezpłatnej ochrony, reguła ${nr}`} />,
              przedplata: <Przelacznik id={`${prefix}-przedplata`} name={`${prefix}-przedplata`} value="tak" defaultChecked={regula?.przedplata} etykieta={<span className="sr">Przedpłata, reguła {nr}</span>} />,
              pobranie: <Przelacznik id={`${prefix}-pobranie`} name={`${prefix}-pobranie`} value="tak" defaultChecked={regula?.pobranie} etykieta={<span className="sr">Pobranie (COD), reguła {nr}</span>} />,
              waga: <select className="input" name={`${prefix}-waga`} defaultValue={regula?.waga ?? 'profil'} aria-label={`Waga paczki, reguła ${nr}`}>
                <option value="profil">Z profilu</option>
                <option value="rzeczywista">Rzeczywista</option>
              </select>,
              akcje: <Przycisk type="button" wariant="cichy" rozmiar="sm" aria-label={`Usuń regułę ${nr}`} onClick={() => setWiersze((lista) => lista.filter((w) => w.klucz !== klucz))}>Usuń</Przycisk>,
            },
          }
        })}
      />
      <div>
        <Przycisk type="button" rozmiar="sm" onClick={() => {
          const klucz = kolejnyKlucz.current++
          setWiersze((lista) => [...lista, { klucz }])
        }}>Dodaj regułę</Przycisk>
      </div>
    </section>
  )
}
