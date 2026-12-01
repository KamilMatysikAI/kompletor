'use client'
// Pytanie przed wydrukiem kart, gdy część zaznaczonych zamówień ma już wydrukowaną kartę. Ponowny wydruk unieważnia
// kod karty, która może już leżeć przy zebranym towarze, a rano magazyn drukuje całą listę jednym kliknięciem.
// Bez wydrukowanych kart nie ma okna ani dodatkowego kliknięcia (jedno szybkie zapytanie i druk). Serwer i tak odmawia
// druku bez decyzji (lib/stanowisko/karty.ts), więc błąd zapytania = druk bez decyzji, a odmowę pokazuje wydruk.
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Modal, Przycisk } from '@/app/ui'
import { pytanieKart, type OdpowiedzSprawdzenia, type PytanieKart } from '@/lib/stanowisko/pytanie-kart'

export type DecyzjaKart = 'nowe' | 'wszystkie'

interface OpcjePytania {
  /** karty z listy zamówień (wydruk informacyjny zamiast pominięcia), tak jak przy samym wydruku */
  informacyjne?: boolean
  /** wydruk z karty zamówienia: samo potwierdzenie */
  jedno?: boolean
}

/** `zapytaj` sprawdza zaznaczone zamówienia i woła `dalej` od razu (bez kart) albo po wyborze w oknie (`okno`). */
export function usePytanieOKarty() {
  const [pytanie, setPytanie] = useState<PytanieKart | null>(null)
  const [sprawdzanie, setSprawdzanie] = useState(false)
  const dalejRef = useRef<((d: DecyzjaKart) => void) | null>(null)

  const zapytaj = useCallback(async (ids: string[], opcje: OpcjePytania, dalej: (d?: DecyzjaKart) => void) => {
    setSprawdzanie(true)
    let odp: OdpowiedzSprawdzenia | null = null
    try {
      const r = await fetch('/api/wydruki/karty/sprawdz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ z: ids, ...(opcje.informacyjne ? { informacyjne: true } : {}) }),
        cache: 'no-store',
      })
      if (r.ok) odp = (await r.json()) as OdpowiedzSprawdzenia
    } catch {
      // brak sieci: druk bez decyzji, serwer odmówi, jeśli któreś zamówienie ma już kartę
    } finally {
      setSprawdzanie(false)
    }
    const p = odp ? pytanieKart(odp, { jedno: opcje.jedno }) : null
    if (!p) return dalej()
    dalejRef.current = dalej
    setPytanie(p)
  }, [])

  const zamknij = () => {
    dalejRef.current = null
    setPytanie(null)
  }
  const wybierz = (d: DecyzjaKart) => {
    const dalej = dalejRef.current
    zamknij()
    dalej?.(d)
  }

  const okno = (
    <Modal
      otwarty={!!pytanie}
      onZamknij={zamknij}
      tytul={pytanie?.tytul ?? ''}
      stopka={
        pytanie && (
          <>
            {/* bezpieczne wyjście domyślne: „tylko nowe”, a bez niego „Anuluj” (Enter niczego nie unieważni) */}
            <Przycisk onClick={zamknij} data-fokus={pytanie.tylkoNowe ? undefined : ''}>
              Anuluj
            </Przycisk>
            <Przycisk wariant={pytanie.tylkoNowe ? undefined : 'glowny'} onClick={() => wybierz('wszystkie')}>
              {pytanie.wszystkie}
            </Przycisk>
            {pytanie.tylkoNowe && (
              <Przycisk wariant="glowny" onClick={() => wybierz('nowe')} data-fokus="">
                {pytanie.tylkoNowe}
              </Przycisk>
            )}
          </>
        )
      }
    >
      {pytanie && (
        <>
          <p style={{ marginTop: 0 }}>{pytanie.wstep}</p>
          {pytanie.lista.length > 0 && (
            <ul className="small" style={{ margin: '0 0 8px', paddingLeft: 18 }}>
              {pytanie.lista.map((l) => (
                <li key={l}>{l}</li>
              ))}
              {pytanie.reszta && <li className="muted">{pytanie.reszta}</li>}
            </ul>
          )}
          <p className="muted small" style={{ marginBottom: 0 }}>
            {pytanie.ostrzezenie}
          </p>
        </>
      )}
    </Modal>
  )

  return { zapytaj, sprawdzanie, okno }
}

/**
 * „Pobierz PDF kart” (POST /api/wydruki/karty w nowej karcie) z pytaniem przed ponownym wydrukiem. POST, nie link:
 * każdy wydruk nadaje nowy numer kart, więc F5 w karcie z PDF-em nie może drukować ponownie.
 */
export function FormularzKartPdf({
  ids,
  informacyjne = false,
  jedno = false,
  children,
  className = 'inline',
  przyciskKlasa = 'btn',
  zostawMenu = false,
}: {
  ids: string[]
  informacyjne?: boolean
  jedno?: boolean
  children: ReactNode
  className?: string
  przyciskKlasa?: string
  /** przycisk w MenuAkcji: menu zostaje otwarte, bo okno pytania otwiera się dopiero po sprawdzeniu */
  zostawMenu?: boolean
}) {
  const form = useRef<HTMLFormElement>(null)
  const ponowne = useRef<HTMLInputElement>(null)
  const { zapytaj, sprawdzanie, okno } = usePytanieOKarty()
  return (
    <>
      <form
        ref={form}
        className={className}
        method="post"
        action="/api/wydruki/karty"
        target="_blank"
        onSubmit={(e) => {
          e.preventDefault()
          void zapytaj(ids, { informacyjne, jedno }, (d) => {
            if (!form.current || !ponowne.current) return
            ponowne.current.value = d ?? ''
            form.current.submit() // submit() nie woła onSubmit, więc bez pętli
          })
        }}
      >
        <input type="hidden" name="z" value={ids.join(',')} />
        {informacyjne && <input type="hidden" name="informacyjne" value="1" />}
        <input ref={ponowne} type="hidden" name="ponowne" defaultValue="" />
        <button className={przyciskKlasa} type="submit" data-zostaw-menu={zostawMenu ? '' : undefined} disabled={sprawdzanie} aria-busy={sprawdzanie || undefined}>
          {children}
        </button>
      </form>
      {okno}
    </>
  )
}
