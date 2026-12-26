'use client'
// Ustawienia → Pliki do druku, rodzaj z szablonu, wygląd „Kolorowy”: pole koloru (próbnik + wpis #RRGGBB, puste
// dozwolone) i wgranie/odpięcie logo albo tła z miniaturą. Plik idzie trasą /api/wgraj/rodzaj-obraz (fetch),
// „Odepnij” akcją serwera wołaną wprost; żadne z nich nie jest akcją formularza ekranu, więc React nie resetuje
// formularza i niezapisane zmiany w innych polach zostają. Pole wyboru pliku nie ma `name`: plik nie wchodzi do
// zapisu całej listy rodzajów (mały limit treści akcji serwera) ani do porównania „niezapisanych zmian”.
import { useId, useRef, useState } from 'react'
import { Przycisk } from '@/app/ui'
import { wyslijDoTrasy } from '@/lib/files/wgrywanie-klient'
import type { KtoryObraz } from '@/lib/produkty/pliki-druku-obrazy'
import { akcjaObrazuRodzaju, type StanObrazuRodzaju } from './obrazy-akcje'

const WZOR = /^#[0-9a-f]{6}$/i

/** Kolor do etykiety: próbnik i pole tekstowe z nazwą formularza (pusty = domyślny). Także na karcie produktu („Kolor na etykiecie”). */
export function KolorPole({
  id,
  name,
  etykieta,
  wartosc,
  onZmiana,
  domyslnie,
  aria,
  bladId,
  readOnly,
}: {
  id: string
  name?: string
  etykieta: string
  wartosc: string
  onZmiana: (v: string) => void
  /** co znaczy puste pole („puste = białe”), pokazane obok pustego pola; puste = bez podpowiedzi */
  domyslnie: string
  aria?: Record<string, unknown>
  bladId?: string
  readOnly?: boolean
}) {
  const poprawny = WZOR.test(wartosc.trim())
  return (
    <div className="field">
      <label htmlFor={id}>{etykieta}</label>
      <span className="pd-kolor">
        <input
          type="color"
          className="pd-kolor-probka"
          value={poprawny ? wartosc.trim().toLowerCase() : '#ffffff'}
          onChange={(e) => onZmiana(e.target.value.toUpperCase())}
          aria-label={`${etykieta}: wybierz z palety`}
          data-pusty={poprawny ? undefined : ''}
          disabled={readOnly}
        />
        <input
          className="input"
          id={id}
          name={name}
          value={wartosc}
          maxLength={7}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onZmiana(e.target.value)}
          placeholder="#RRGGBB"
          readOnly={readOnly}
          aria-describedby={bladId}
          {...aria}
        />
        {wartosc && !readOnly ? (
          <Przycisk rozmiar="sm" wariant="cichy" onClick={() => onZmiana('')} aria-label={`${etykieta}: wyczyść`}>
            Wyczyść
          </Przycisk>
        ) : null}
        {!wartosc && domyslnie ? <span className="ui-pomoc pd-kolor-pusty">{domyslnie}</span> : null}
      </span>
    </div>
  )
}

export interface StanObrazu {
  ma: boolean
  /** zmienia adres miniatury po wgraniu */
  wersja: string
  /** plik przypięty, ale zniknął z magazynu albo zmienił bajty */
  brak: boolean
}

const NAZWA: Record<KtoryObraz, string> = { logo: 'Logo', tlo: 'Tło' }
const OPIS: Record<KtoryObraz, string> = {
  logo: 'PNG albo JPG do 2 MB, w nagłówku po lewej. Bez logo nagłówek zaczyna się od lewej krawędzi.',
  tlo: 'PNG albo JPG do 2 MB na całą etykietę, w proporcjach strony. Bez tła: kolor tła albo białe.',
}

/** Logo albo tło rodzaju: miniatura, wgranie, „Odepnij”. Tylko przy zapisanym rodzaju z szablonu. */
export function ObrazRodzaju({
  rodzajId,
  zapisany,
  ktory,
  stan,
  onZmiana,
}: {
  rodzajId: string
  /** rodzaj jest zapisany jako „Z szablonu” (inaczej serwer odmówi) */
  zapisany: boolean
  ktory: KtoryObraz
  stan: StanObrazu
  onZmiana: (s: StanObrazu) => void
}) {
  const id = useId()
  const plikRef = useRef<HTMLInputElement>(null)
  const [trwa, setTrwa] = useState(false)
  const [wynik, setWynik] = useState<StanObrazuRodzaju | null>(null)
  const nazwa = NAZWA[ktory]

  const po = (r: StanObrazuRodzaju) => {
    setWynik(r)
    if (r.ok && r.ma !== undefined) onZmiana({ ma: r.ma, wersja: r.wersja ?? '', brak: false })
  }
  async function wgraj() {
    const plik = plikRef.current?.files?.[0]
    if (!plik) {
      setWynik({ ok: false, komunikat: `${nazwa}: wybierz plik PNG albo JPG.` })
      return
    }
    const f = new FormData()
    f.set('rodzaj', rodzajId)
    f.set('ktory', ktory)
    f.set('plik', plik)
    setTrwa(true)
    try {
      const o = await wyslijDoTrasy<StanObrazuRodzaju>('rodzaj-obraz', f)
      if ('blad' in o) setWynik({ ok: false, komunikat: `${nazwa}: ${o.blad}` })
      else if ('stan' in o) {
        po(o.stan)
        if (o.stan.ok && plikRef.current) plikRef.current.value = ''
      }
    } finally {
      setTrwa(false)
    }
  }
  async function odepnij() {
    const f = new FormData()
    f.set('co', 'odepnij')
    f.set('rodzaj', rodzajId)
    f.set('ktory', ktory)
    setTrwa(true)
    try {
      po(await akcjaObrazuRodzaju({ ok: false, komunikat: null }, f))
    } catch {
      setWynik({ ok: false, komunikat: 'Nie udało się odpiąć, spróbuj ponownie.' })
    } finally {
      setTrwa(false)
    }
  }

  return (
    <div className="field pd-obraz" data-obraz={ktory}>
      <label htmlFor={id}>{nazwa}</label>
      {!rodzajId || !zapisany ? (
        <p className="ui-pomoc" data-najpierw-zapisz="">
          Najpierw zapisz rodzaj jako „Z szablonu (z datą)” („Zapisz zmiany” na dole), potem dodasz {ktory === 'logo' ? 'logo' : 'tło'}.
        </p>
      ) : (
        <>
          {stan.ma && !stan.brak ? (
            // eslint-disable-next-line @next/next/no-img-element -- obraz z własnej trasy z sesją, bez optymalizacji Next
            <img
              className="pd-obraz-miniatura"
              src={`/api/produkty/pliki-druku/rodzaj-obraz?rodzaj=${encodeURIComponent(rodzajId)}&k=${ktory}&v=${encodeURIComponent(stan.wersja)}`}
              alt={`${nazwa} rodzaju`}
            />
          ) : null}
          {stan.ma && stan.brak ? (
            <p className="ui-blad" role="alert" data-brak-pliku="">
              Plik {ktory === 'logo' ? 'logo' : 'tła'} zniknął albo się zmienił: wgraj go ponownie. Do tego czasu etykiety tego rodzaju się nie wygenerują.
            </p>
          ) : null}
          {!stan.ma ? <p className="ui-pomoc">{ktory === 'logo' ? 'Bez logo.' : 'Bez obrazu tła.'}</p> : null}
          <span className="pd-obraz-akcje">
            <input ref={plikRef} className="input" id={id} type="file" accept="image/png,image/jpeg" aria-describedby={`${id}-pomoc`} disabled={trwa} />
            <Przycisk rozmiar="sm" onClick={wgraj} disabled={trwa}>
              {trwa ? 'Zapisuję…' : stan.ma ? `Podmień ${ktory === 'logo' ? 'logo' : 'tło'}` : `Wgraj ${ktory === 'logo' ? 'logo' : 'tło'}`}
            </Przycisk>
            {stan.ma ? (
              <Przycisk rozmiar="sm" wariant="cichy" onClick={odepnij} disabled={trwa}>
                Odepnij
              </Przycisk>
            ) : null}
          </span>
        </>
      )}
      <p className="ui-pomoc" id={`${id}-pomoc`}>
        {OPIS[ktory]}
      </p>
      <p className={wynik?.ok === false ? 'ui-blad' : 'ui-pomoc'} role="status" aria-live="polite">
        {wynik?.komunikat ?? ''}
      </p>
    </div>
  )
}
