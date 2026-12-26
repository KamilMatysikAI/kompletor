'use client'
// „Gabaryty paczek”: karty przewoźników z wierszem na każdy przycisk gabarytu (nazwa, wymiary skrytki, limit wagi,
// włączony) i karta „Formaty dla metody dostawy” (ten sam przycisk inaczej dla metody, np. automaty Allegro One Box).
// Pola kontrolowane, wysyłane jednym JSON-em (`wiersze`) przez `onSubmit`, jak w Kontach przewoźników: `<form action>`
// w React 19 resetuje formularz po akcji. Po zapisie przychodzą nowe wpisy z serwera, a wiersze montują się od nich
// od nowa (klucz = odcisk wpisów); po błędzie wpisane wartości zostają. Puste pole = wartość domyślna.
// PasekZapisu porównuje FormData formularza, a pola wierszy nie mają `name`: stan idzie ukrytym polem `wiersze`
// (JSON do wysłania), każda zmiana stanu (także „Dodaj”/„Usuń”) zgłasza `change`, a „Anuluj” (reset formularza)
// cofa stan Reacta do wierszy startowych — jak na ekranach statusów i stref.
import { startTransition, useActionState, useEffect, useRef, useState } from 'react'
import { Karta, PasekZapisu, PoleTekstowe, Przelacznik, Przycisk, PrzyciskPotwierdz, ToastPoAkcji, Wybor } from '@/app/ui'
import type { Gabaryt } from '@/lib/stanowisko/gabaryty'
import type { WpisGabarytu, WierszFormularzaGabarytu } from '@/lib/wysylka/gabaryty-firmy'
import { przywrocDomyslneGabaryty, zapiszGabaryty, type StanGabarytow } from './akcje'

export interface OpisGabarytu {
  gabaryt: Gabaryt
  /** nazwa domyślna (z kodu) */
  nazwa: string
  /** wymiary domyślne skrytki w cm; null = wymiary z konta przewoźnika (pól wymiarów nie ma) */
  wymiary: [number, number, number] | null
  limitPrzewoznikaKg: number | null
}

export interface GrupaGabarytow {
  tytul: string
  opis: string
  gabaryty: OpisGabarytu[]
}

type Wiersz = Required<Omit<WierszFormularzaGabarytu, 'metoda' | 'zMetoda'>> & { metoda: string; klucz: string }

const tekstLiczby = (n: number | undefined) => (n === undefined ? '' : String(n).replace('.', ','))
const kgTekst = (n: number) => `${String(n).replace('.', ',')} kg`

function wierszZ(w: WpisGabarytu | undefined, g: Gabaryt, klucz: string): Wiersz {
  return {
    klucz,
    gabaryt: g,
    metoda: w?.metoda ?? '',
    nazwa: w?.nazwa ?? '',
    wymiary: w?.wymiaryCm ? [String(w.wymiaryCm[0]), String(w.wymiaryCm[1]), String(w.wymiaryCm[2])] : ['', '', ''],
    waga: tekstLiczby(w?.wagaMaxKg),
    wylaczony: w?.wylaczony ?? false,
  }
}

/** Wiersze startowe: jeden ogólny na każdy gabaryt ekranu, potem wpisy metod w kolejności z ustawień. */
export function wierszeStartowe(grupy: GrupaGabarytow[], wpisy: WpisGabarytu[]): { ogolne: Wiersz[]; metody: Wiersz[] } {
  const ogolne = grupy.flatMap((gr) => gr.gabaryty.map((o) => wierszZ(wpisy.find((w) => w.gabaryt === o.gabaryt && !w.metoda), o.gabaryt, `o-${o.gabaryt}`)))
  const metody = wpisy.filter((w) => w.metoda).map((w, i) => wierszZ(w, w.gabaryt, `m-${i}`))
  return { ogolne, metody }
}

/** Do wysłania: bez klucza wiersza; wiersz metody niesie metodę. */
export function doWyslania(ogolne: Wiersz[], metody: Wiersz[]): WierszFormularzaGabarytu[] {
  const bez = ({ klucz: _k, ...w }: Wiersz): WierszFormularzaGabarytu => w
  return [...ogolne.map((w) => ({ ...bez(w), metoda: '' })), ...metody.map((w) => ({ ...bez(w), zMetoda: true }))]
}

function PolaWiersza({ w, o, zmien, id }: { w: Wiersz; o: OpisGabarytu; zmien: (z: Partial<Wiersz>) => void; id: string }) {
  return (
    <div className="row" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
      <PoleTekstowe id={`${id}-nazwa`} etykieta="Nazwa na przycisku" value={w.nazwa} placeholder={o.nazwa} maxLength={40} onChange={(e) => zmien({ nazwa: e.target.value })} style={{ minWidth: 0 }} className="gab-nazwa" />
      {o.wymiary ? (
        <fieldset className="gab-wymiary" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <legend className="small">Wymiary skrytki (cm)</legend>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            {[0, 1, 2].map((i) => (
              <span key={i} className="row" style={{ gap: 6, alignItems: 'center' }}>
                {i > 0 && <span aria-hidden="true">×</span>}
                <input
                  className="input"
                  inputMode="numeric"
                  aria-label={`${o.nazwa}: bok ${i + 1} w cm`}
                  value={w.wymiary[i]}
                  placeholder={String(o.wymiary![i])}
                  onChange={(e) => {
                    const n = [...w.wymiary] as [string, string, string]
                    n[i] = e.target.value
                    zmien({ wymiary: n })
                  }}
                  style={{ width: '4.5em' }}
                />
              </span>
            ))}
          </div>
        </fieldset>
      ) : null}
      <PoleTekstowe
        id={`${id}-waga`}
        etykieta="Waga maks. (kg)"
        inputMode="decimal"
        value={w.waga}
        placeholder={o.limitPrzewoznikaKg !== null ? String(o.limitPrzewoznikaKg).replace('.', ',') : 'bez limitu'}
        onChange={(e) => zmien({ waga: e.target.value })}
        className="gab-waga"
      />
      <Przelacznik id={`${id}-wl`} etykieta="Włączony" checked={!w.wylaczony} onChange={(e) => zmien({ wylaczony: !e.target.checked })} />
    </div>
  )
}

function Wiersze({ grupy, wpisy, akcja, trwa }: { grupy: GrupaGabarytow[]; wpisy: WpisGabarytu[]; akcja: (f: FormData) => void; trwa: boolean }) {
  const start = useRef(wierszeStartowe(grupy, wpisy)).current
  const [ogolne, setOgolne] = useState(start.ogolne)
  const [metody, setMetody] = useState(start.metody)
  const [nr, setNr] = useState(start.metody.length)
  const formRef = useRef<HTMLFormElement>(null)
  const pierwszy = useRef(true)
  useEffect(() => {
    if (pierwszy.current) {
      pierwszy.current = false
      return
    }
    formRef.current?.dispatchEvent(new Event('change', { bubbles: true }))
  }, [ogolne, metody])
  const json = JSON.stringify(doWyslania(ogolne, metody))
  const opisy = new Map(grupy.flatMap((g) => g.gabaryty).map((o) => [o.gabaryt, o]))
  // nowy format domyślnie dla Allegro A (automaty One Box), a gdy ekran go nie ma: pierwszy gabaryt z listy
  const domyslny = opisy.get('ALLEGRO_A') ?? [...opisy.values()][0]!
  const zmienOgolny = (klucz: string) => (z: Partial<Wiersz>) => setOgolne((l) => l.map((w) => (w.klucz === klucz ? { ...w, ...z } : w)))
  const zmienMetode = (klucz: string) => (z: Partial<Wiersz>) => setMetody((l) => l.map((w) => (w.klucz === klucz ? { ...w, ...z } : w)))
  const zapisz = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData()
    f.set('wiersze', json)
    startTransition(() => akcja(f))
  }
  const dodaj = () => {
    setMetody((l) => [...l, wierszZ(undefined, domyslny.gabaryt, `m-${nr}`)])
    setNr((n) => n + 1)
  }
  return (
    <form
      ref={formRef}
      onSubmit={zapisz}
      onReset={() => {
        setOgolne(start.ogolne)
        setMetody(start.metody)
      }}
      aria-label="Gabaryty paczek"
      className="stack"
    >
      <input type="hidden" name="wiersze" value={json} />
      {grupy.map((gr) => (
        <Karta key={gr.tytul} tytul={gr.tytul} opis={gr.opis}>
          <div className="stack">
            {gr.gabaryty.map((o) => {
              const w = ogolne.find((x) => x.gabaryt === o.gabaryt)!
              return (
                <section key={o.gabaryt} aria-label={o.nazwa}>
                  <h3 style={{ margin: '0 0 4px', fontSize: 'inherit' }}>
                    {o.nazwa}
                    {o.limitPrzewoznikaKg !== null ? <span className="muted small"> · przewoźnik do {kgTekst(o.limitPrzewoznikaKg)}</span> : null}
                  </h3>
                  <PolaWiersza w={w} o={o} id={`o-${o.gabaryt}`} zmien={zmienOgolny(w.klucz)} />
                </section>
              )
            })}
          </div>
        </Karta>
      ))}
      <Karta
        tytul="Formaty dla metody dostawy"
        opis="Ten sam przycisk inaczej dla wybranej metody dostawy zamówienia, np. Allegro A dla automatów Allegro One Box ma inne wymiary niż dla DPD Pickup. Metoda to fragment nazwy metody dostawy z zamówienia (wielkość liter bez znaczenia). Pola puste biorą wartość z wiersza ogólnego wyżej; „Włączony” wyłącza albo włącza przycisk tylko dla tej metody."
      >
        <div className="stack">
          {metody.length === 0 ? <p className="muted small">Brak formatów dla metod dostawy: wszystkie metody używają ustawień ogólnych wyżej.</p> : null}
          {metody.map((w, i) => {
            const o = opisy.get(w.gabaryt as Gabaryt) ?? domyslny
            return (
              <section key={w.klucz} aria-label={`Format ${i + 1}`} style={{ borderTop: i ? '1px solid var(--border, #e5e7eb)' : undefined, paddingTop: i ? 12 : 0 }}>
                <div className="row" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
                  <Wybor
                    id={`${w.klucz}-gabaryt`}
                    etykieta="Przycisk"
                    value={w.gabaryt}
                    opcje={[...opisy.values()].map((x) => ({ wartosc: x.gabaryt, etykieta: x.nazwa }))}
                    onChange={(e) => zmienMetode(w.klucz)({ gabaryt: e.target.value, wymiary: opisy.get(e.target.value as Gabaryt)?.wymiary ? w.wymiary : ['', '', ''] })}
                  />
                  <PoleTekstowe
                    id={`${w.klucz}-metoda`}
                    etykieta="Metoda dostawy (fragment nazwy)"
                    value={w.metoda}
                    placeholder="np. One Box"
                    maxLength={80}
                    onChange={(e) => zmienMetode(w.klucz)({ metoda: e.target.value })}
                  />
                  <Przycisk type="button" wariant="cichy" onClick={() => setMetody((l) => l.filter((x) => x.klucz !== w.klucz))}>
                    Usuń
                  </Przycisk>
                </div>
                <PolaWiersza w={w} o={o} id={w.klucz} zmien={zmienMetode(w.klucz)} />
              </section>
            )
          })}
          <div>
            <Przycisk type="button" wariant="drugorzedny" onClick={dodaj}>
              Dodaj format dla metody dostawy
            </Przycisk>
          </div>
        </div>
      </Karta>
      <PasekZapisu oczekuje={trwa} />
    </form>
  )
}

export function FormularzGabarytow({ grupy, wpisy }: { grupy: GrupaGabarytow[]; wpisy: WpisGabarytu[] }) {
  const [stan, akcja, trwa] = useActionState<StanGabarytow, FormData>(zapiszGabaryty, {})
  const [stanDomyslnych, przywroc, trwaPrzywracanie] = useActionState<StanGabarytow, FormData>(przywrocDomyslneGabaryty, {})
  // po udanym zapisie (albo przywróceniu) wiersze montują się od nowa z wpisów z serwera
  const odcisk = JSON.stringify(wpisy)
  return (
    <div className="stack">
      <ToastPoAkcji stan={stan} />
      <ToastPoAkcji stan={stanDomyslnych} />
      <Wiersze key={odcisk} grupy={grupy} wpisy={wpisy} akcja={akcja} trwa={trwa} />
      <Karta tytul="Przywróć domyślne" opis="Usuwa wszystkie zmiany z tego ekranu: nazwy, wymiary i limity wracają do wartości domyślnych, wszystkie przyciski są włączone, formaty dla metod dostawy znikają.">
        <form action={przywroc}>
          <PrzyciskPotwierdz
            wariant="niebezpieczny"
            disabled={trwaPrzywracanie || wpisy.length === 0}
            pytanie="Przywrócić domyślne gabaryty paczek? Twoje nazwy, wymiary, limity i formaty dla metod dostawy znikną."
            tak="Przywróć domyślne"
          >
            Przywróć domyślne
          </PrzyciskPotwierdz>
        </form>
      </Karta>
    </div>
  )
}
