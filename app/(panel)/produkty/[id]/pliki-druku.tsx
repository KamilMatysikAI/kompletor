'use client'
// Karta produktu → „Pliki do druku”: jeden wiersz na każdy aktywny rodzaj pliku firmy (kolejność z ustawień).
// Plik jest: podgląd (nowa karta, GET /api/produkty/pliki-druku/<id>), rozmiar, strony, wymiar strony, data wgrania,
// ostrzeżenie o innym wymiarze niż w rodzaju, „Podmień plik”, „Usuń” (archiwum) i druk na stanowisku (sztuki + stanowisko,
// POST /api/wydruki/pliki-produktow). Pliku nie ma: „Brak pliku” + „Wgraj PDF”. Wgranie idzie trasą
// /api/wgraj/produkt-plik-druku (limit plików do druku), usuwanie akcją serwera. Wgrywanie i usuwanie tylko
// z `produkty.dodawanie`, druk tylko z `pakowanie.stanowisko`. Klucz druku żyje do potwierdzonej odpowiedzi serwera:
// po zerwanym połączeniu ponowne „Drukuj” z tymi samymi sztukami i stanowiskiem idzie z tym samym kluczem (serwer
// zwraca istniejące zlecenie zamiast drukować drugi raz); inne sztuki albo stanowisko = nowe zlecenie z uwagą.
// Rodzaj „z szablonu”: plik wygenerowany pokazuje datę na etykiecie (i partię) z ostrzeżeniem, gdy data minęła albo
// jest bliżej niż 30 dni; formularz „Wygeneruj z szablonu” (data, partia, „Podgląd” = GET
// /api/produkty/pliki-druku/podglad-szablonu w nowej karcie, „Wygeneruj i przypnij” = akcja co=generuj). Produkt bez
// składu na etykietę dostaje zamiast formularza odnośnik do pola na karcie. Własny PDF można dalej wgrać.
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useActionState, useRef, useState, type CSSProperties } from 'react'
import { useToast } from '@/app/ui'
import { wyslijDoTrasy } from '@/lib/files/wgrywanie-klient'
import { ostrzezenieWymiaru, sztukZPola, wymiarMm } from '@/lib/produkty/pliki-druku-karta'
import { wyslijPaczkeDo, wyslijPaczki } from '@/lib/produkty/pliki-druku-lista'
import { losowyKlucz, opisStanowiskaDoWyboru, useSledzenieZlecenia, useStanowiskaDruku, useWybraneStanowisko, type StanowiskoDruku } from '../../_komponenty/druk'
import { akcjaPlikowDruku, type StanPlikowDruku } from './pliki-druku-akcje'

const START: StanPlikowDruku = { ok: false, komunikat: null }

export interface RodzajKarty {
  id: string
  nazwa: string
  domyslnieSztuk: number
  szerMm: number | null
  wysMm: number | null
  /** etykieta generowana z danych produktu z datą */
  zSzablonu: boolean
  /** szablon pokazuje numer partii */
  partia: boolean
  /** data na etykiecie jako miesiąc i rok (mm.rrrr): pole miesiąca zamiast pola daty */
  dataMiesiac?: boolean
}

export interface PlikKarty {
  id: string
  rodzajId: string
  nazwa: string
  rozmiar: number
  stron: number | null
  szerMm: number | null
  wysMm: number | null
  /** data wgrania, ISO */
  dodano: string
  /** plik wygenerowany z szablonu: data na etykiecie (dd.mm.rrrr) i partia */
  zSzablonu: boolean
  dataNaEtykiecie: string | null
  partia: string | null
  /** stan daty na etykiecie względem dziś (lib/produkty/pliki-druku-karta.ts) */
  stanDaty: 'minela' | 'blisko' | null
  /** etykieta z szablonu: skład albo szablon zmienił się po wygenerowaniu (stanEtykietProduktu) */
  nieaktualna?: boolean
}

const DATA = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric' })
const rozmiar = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toLocaleString('pl-PL', { maximumFractionDigits: 1 })} MB`)
const strony = (n: number) => (n === 1 ? '1 strona' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? `${n} strony` : `${n} stron`)
// pole pliku zasłonięte etykietą-przyciskiem (wybór pliku od razu wysyła formularz)
const UKRYTE: CSSProperties = { position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' }

export function PlikiDruku({
  produkt,
  rodzaje,
  pliki,
  canEdit,
  canPrint,
  canSettings,
  maxMb,
  maSklad,
  zestawBezSkladu = null,
}: {
  produkt: string
  rodzaje: RodzajKarty[]
  pliki: PlikKarty[]
  canEdit: boolean
  canPrint: boolean
  /** może otworzyć Ustawienia → Wysyłka i druk → Pliki do druku */
  canSettings: boolean
  maxMb: number
  /** produkt ma skład / opis na etykietę albo jest zestawem, którego wszystkie składniki mają skład */
  maSklad: boolean
  /** zestaw bez własnego składu: SKU składników bez składu (null = nie zestaw albo ma własny skład) */
  zestawBezSkladu?: string[] | null
}) {
  const router = useRouter()
  const [state, akcja, pending] = useActionState(async (prev: StanPlikowDruku, form: FormData): Promise<StanPlikowDruku> => {
    if (form.get('co') !== 'wgraj') return akcjaPlikowDruku(prev, form)
    const o = await wyslijDoTrasy<StanPlikowDruku>('produkt-plik-druku', form)
    if ('blad' in o) return { ok: false, komunikat: o.blad }
    if ('przekierowanie' in o) {
      router.push(o.przekierowanie)
      return prev
    }
    router.refresh()
    return o.stan
  }, START)

  if (!rodzaje.length)
    return (
      <p className="small muted" style={{ margin: 0 }} data-bez-rodzajow="">
        Firma nie ma jeszcze rodzajów plików do druku (np. etykieta, instrukcja).{' '}
        {canSettings ? (
          <>
            Dodasz je w <Link className="w-zdaniu" href="/ustawienia/pliki-druku">Ustawienia → Wysyłka i druk → Pliki do druku</Link>.
          </>
        ) : (
          'Poproś właściciela konta o dodanie rodzajów plików w Ustawieniach.'
        )}
      </p>
    )

  const poRodzaju = new Map(pliki.map((p) => [p.rodzajId, p]))
  return (
    <>
      {canEdit && (
        <p className="small" style={{ marginTop: 0 }}>
          Jeden plik PDF (do {maxMb} MB) na każdy rodzaj. Nowy plik tego samego rodzaju zastępuje poprzedni, a poprzedni trafia do archiwum.{' '}
            <Link className="w-zdaniu" href="/produkty/pliki-druku" data-wgraj-wiele="">
              Wgraj wiele plików
          </Link>{' '}
          (nazwa pliku = SKU produktu).
        </p>
      )}
      {state.komunikat && (
        <div className={state.ok ? 'banner leaf-soft' : 'banner red'} role={state.ok ? 'status' : 'alert'}>
          <div>{state.komunikat}</div>
        </div>
      )}
      <ul className="plain" data-pliki-druku="">
        {rodzaje.map((r) => (
          <WierszRodzaju key={r.id} produkt={produkt} rodzaj={r} plik={poRodzaju.get(r.id) ?? null} canEdit={canEdit} canPrint={canPrint} akcja={akcja} pending={pending} maSklad={maSklad} zestawBezSkladu={zestawBezSkladu} />
        ))}
      </ul>
    </>
  )
}

function WierszRodzaju({
  produkt,
  rodzaj,
  plik,
  canEdit,
  canPrint,
  akcja,
  pending,
  maSklad,
  zestawBezSkladu,
}: {
  produkt: string
  rodzaj: RodzajKarty
  plik: PlikKarty | null
  canEdit: boolean
  canPrint: boolean
  akcja: (f: FormData) => void
  pending: boolean
  maSklad: boolean
  zestawBezSkladu: string[] | null
}) {
  const oczekiwany = wymiarMm(rodzaj.szerMm, rodzaj.wysMm)
  const wymiarPliku = plik ? wymiarMm(plik.szerMm, plik.wysMm) : null
  const ostrzezenie = plik ? ostrzezenieWymiaru(rodzaj, plik) : null
  const idPola = `pd-${rodzaj.id}`
  return (
    <li data-rodzaj={rodzaj.id} style={{ display: 'grid', gap: 6, minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8 }}>
        <b>{rodzaj.nazwa}</b>
        {oczekiwany && <span className="muted small">strona {oczekiwany}</span>}
        {rodzaj.zSzablonu && <span className="muted small">z szablonu (z datą)</span>}
      </div>
      {plik ? (
        <div className="small" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <a className="w-zdaniu" href={`/api/produkty/pliki-druku/${plik.id}`} target="_blank" rel="noopener" title="Podgląd w nowej karcie">
            {plik.nazwa}
          </a>{' '}
          <span className="muted">
            (podgląd) · {rozmiar(plik.rozmiar)}
            {plik.stron != null && <> · {strony(plik.stron)}</>}
            {wymiarPliku && <> · {wymiarPliku}</>} · {plik.zSzablonu ? 'wygenerowany' : 'wgrany'} {DATA.format(new Date(plik.dodano))}
          </span>
          {plik.zSzablonu && (
            <div data-z-szablonu="">
              z szablonu{plik.dataNaEtykiecie && <> · data na etykiecie <b>{plik.dataNaEtykiecie}</b></>}
              {plik.partia && <> · partia {plik.partia}</>}
            </div>
          )}
        </div>
      ) : (
        <div className="small muted">Brak pliku</div>
      )}
      {plik?.stanDaty === 'minela' && (
        <div className="small" role="alert" style={{ color: 'var(--red-ink)', fontWeight: 600 }} data-data-minela="">
          Data na etykiecie minęła. {rodzaj.zSzablonu ? 'Wygeneruj etykietę z nową datą.' : 'Wgraj nowy plik.'}
        </div>
      )}
      {plik?.nieaktualna && (
        <div className="small" role="note" style={{ color: 'var(--amber-ink)' }} data-nieaktualna="">
          Skład albo szablon zmienił się po wygenerowaniu etykiety. {rodzaj.zSzablonu && canEdit ? 'Wygeneruj ją ponownie.' : 'Drukuje się poprzednia treść.'}
        </div>
      )}
      {plik?.stanDaty === 'blisko' && (
        <div className="small" role="note" style={{ color: 'var(--amber-ink)' }} data-data-blisko="">
          Do daty na etykiecie zostało mniej niż 30 dni.
        </div>
      )}
      {ostrzezenie && (
        <div className="small" role="note" style={{ color: 'var(--amber-ink)' }} data-ostrzezenie-wymiaru="">
          {ostrzezenie}
        </div>
      )}
      {canEdit && rodzaj.zSzablonu &&
        (maSklad ? (
          <GenerujZSzablonu produkt={produkt} rodzaj={rodzaj} akcja={akcja} pending={pending} />
        ) : zestawBezSkladu ? (
          <div className="small" role="note" data-brak-skladu="">
            {zestawBezSkladu.length
              ? `Etykieta zestawu bierze skład ze składników, a bez składu są: ${zestawBezSkladu.join(', ')}. Uzupełnij „Skład / opis na etykietę” na ich kartach albo `
              : 'Zestaw nie ma składników. Dodaj je w sekcji „Skład zestawu” albo '}
            <a className="w-zdaniu" href="#k-etykieta-sklad">
              wpisz własny skład zestawu
            </a>{' '}
            i zapisz zmiany.
          </div>
        ) : (
          <div className="small" role="note" data-brak-skladu="">
            Etykieta z szablonu potrzebuje składu produktu.{' '}
            <a className="w-zdaniu" href="#k-etykieta-sklad">
              Uzupełnij skład na etykietę
            </a>{' '}
            w danych produktu i zapisz zmiany.
          </div>
        ))}
      {(canEdit || (canPrint && plik)) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {canEdit && (
            <form action={akcja} style={{ position: 'relative' }} aria-label={`${plik ? 'Podmień' : 'Wgraj'} plik: ${rodzaj.nazwa}`}>
              <input type="hidden" name="produkt" value={produkt} />
              <input type="hidden" name="rodzaj" value={rodzaj.id} />
              <input type="hidden" name="co" value="wgraj" />
              <label className={rodzaj.zSzablonu ? 'btn ghost small' : plik ? 'btn small' : 'btn primary small'} htmlFor={idPola} aria-disabled={pending || undefined}>
                {pending ? 'Zapisuję…' : rodzaj.zSzablonu ? 'albo wgraj własny plik' : plik ? 'Podmień plik' : 'Wgraj PDF'}
              </label>
              <input
                id={idPola}
                name="plik"
                type="file"
                accept=".pdf,application/pdf"
                style={UKRYTE}
                disabled={pending}
                onChange={(e) => {
                  if (e.currentTarget.files?.length) e.currentTarget.form?.requestSubmit()
                }}
              />
            </form>
          )}
          {canEdit && plik && (
            <form action={akcja}>
              <input type="hidden" name="produkt" value={produkt} />
              <input type="hidden" name="plik-id" value={plik.id} />
              <button
                className="btn ghost small"
                type="submit"
                name="co"
                value="usun"
                disabled={pending}
                aria-label={`Usuń: ${plik.nazwa}`}
                onClick={(e) => {
                  if (!window.confirm(`Usunąć „${plik.nazwa}” (${rodzaj.nazwa})? Plik przestanie się drukować. Kopia zostaje w archiwum.`)) e.preventDefault()
                }}
              >
                Usuń
              </button>
            </form>
          )}
          {canPrint && plik && <DrukPliku produkt={produkt} rodzaj={rodzaj} />}
        </div>
      )}
    </li>
  )
}

/** „Wygeneruj z szablonu”: data przydatności (i partia), „Podgląd” w nowej karcie, „Wygeneruj i przypnij” (co=generuj). */
function GenerujZSzablonu({ produkt, rodzaj, akcja, pending }: { produkt: string; rodzaj: RodzajKarty; akcja: (f: FormData) => void; pending: boolean }) {
  const [data, setData] = useState('')
  const [partia, setPartia] = useState('')
  const [brakDaty, setBrakDaty] = useState(false)
  const idData = `pd-data-${rodzaj.id}`
  const idPartia = `pd-partia-${rodzaj.id}`
  const podglad = () => {
    if (!data) {
      setBrakDaty(true)
      return
    }
    setBrakDaty(false)
    const q = new URLSearchParams({ kindId: rodzaj.id, productId: produkt, data })
    if (rodzaj.partia && partia.trim()) q.set('partia', partia.trim())
    window.open(`/api/produkty/pliki-druku/podglad-szablonu?${q}`, '_blank', 'noopener')
  }
  return (
    <form
      action={akcja}
      className="pd-generuj"
      aria-label={`Wygeneruj z szablonu: ${rodzaj.nazwa}`}
      onSubmit={(e) => {
        if (!data) {
          e.preventDefault()
          setBrakDaty(true)
        }
      }}
      data-generuj=""
    >
      <input type="hidden" name="produkt" value={produkt} />
      <input type="hidden" name="rodzaj" value={rodzaj.id} />
      <input type="hidden" name="co" value="generuj" />
      <div className="field">
        <label htmlFor={idData}>{rodzaj.dataMiesiac ? 'Data na etykiecie (miesiąc i rok)' : 'Data na etykiecie'}</label>
        <input
          className="input"
          id={idData}
          name="data"
          type={rodzaj.dataMiesiac ? 'month' : 'date'}
          placeholder={rodzaj.dataMiesiac ? 'rrrr-mm' : undefined}
          value={data}
          onChange={(e) => {
            setData(e.target.value)
            setBrakDaty(false)
          }}
          aria-invalid={brakDaty || undefined}
          aria-describedby={brakDaty ? `${idData}-blad` : undefined}
        />
      </div>
      {rodzaj.partia && (
        <div className="field">
          <label htmlFor={idPartia}>Partia (opcjonalnie)</label>
          <input className="input" id={idPartia} name="partia" value={partia} maxLength={40} onChange={(e) => setPartia(e.target.value)} />
        </div>
      )}
      <p className="small muted" style={{ margin: 0, flexBasis: '100%' }}>
        Etykieta powstaje z zapisanych danych produktu: po zmianie składu najpierw kliknij „Zapisz zmiany”.
      </p>
      <div className="pd-generuj-przyciski">
        <button className="btn small" type="button" onClick={podglad} title="Próbna etykieta w nowej karcie, bez zapisu">
          Podgląd
        </button>
        <button className="btn primary small" type="submit" disabled={pending}>
          {pending ? 'Generuję…' : 'Wygeneruj i przypnij'}
        </button>
      </div>
      {brakDaty && (
        <p className="ui-blad" id={`${idData}-blad`} role="alert">
          {rodzaj.dataMiesiac ? 'Wybierz miesiąc i rok na etykiecie.' : 'Wybierz datę na etykiecie.'}
        </p>
      )}
    </form>
  )
}

/** „Sztuk” + wybór stanowiska + „Drukuj”. Firma bez stanowisk druku dostaje jedną linię informacji. */
function DrukPliku({ produkt, rodzaj }: { produkt: string; rodzaj: RodzajKarty }) {
  const stanowiska = useStanowiskaDruku()
  if (stanowiska === null) return null
  if (!stanowiska.length) return <span className="muted small">Druk: brak stanowiska druku w firmie.</span>
  return <DrukNaStanowisku produkt={produkt} rodzaj={rodzaj} stanowiska={stanowiska} />
}

function DrukNaStanowisku({ produkt, rodzaj, stanowiska }: { produkt: string; rodzaj: RodzajKarty; stanowiska: StanowiskoDruku[] }) {
  const [wybrane, wybierz] = useWybraneStanowisko(stanowiska)
  const sledz = useSledzenieZlecenia()
  const toast = useToast()
  const [sztuk, setSztuk] = useState(String(rodzaj.domyslnieSztuk))
  const [trwa, setTrwa] = useState(false)
  const wTrakcie = useRef(false)
  // klucz zlecenia bez potwierdzonej odpowiedzi (zerwane połączenie): ta sama liczba sztuk i stanowisko = ten sam klucz
  const [niepewne, setNiepewne] = useState<{ klucz: string; podpis: string } | null>(null)
  const st = stanowiska.find((s) => s.id === wybrane) ?? stanowiska[0]!
  const kopieTeraz = sztukZPola(sztuk)
  const zmienioneOdNiepewnego = !!niepewne && niepewne.podpis !== `${st.id}|${kopieTeraz}`

  const drukuj = async () => {
    if (wTrakcie.current) return
    const kopie = sztukZPola(sztuk)
    if (kopie === null) {
      toast.blad('Podaj liczbę sztuk od 1 do 500.')
      return
    }
    const podpis = `${st.id}|${kopie}`
    const klucz = niepewne && niepewne.podpis === podpis ? niepewne.klucz : losowyKlucz()
    wTrakcie.current = true
    setTrwa(true)
    try {
      const w = await wyslijPaczki([{ klucz, pozycje: [{ productId: produkt, kindId: rodzaj.id, kopie }] }], wyslijPaczkeDo(st.id), losowyKlucz)
      if (w.niepotwierdzone.length) {
        setNiepewne({ klucz, podpis })
        toast.blad(`„${rodzaj.nazwa}”: brak potwierdzenia z serwera (połączenie przerwane). Kliknij „Drukuj” jeszcze raz: powtórka nie wydrukuje drugi raz.`)
        return
      }
      setNiepewne(null)
      const z = w.zlecone[0]
      if (z) {
        toast.info(`„${rodzaj.nazwa}”, ${kopie} szt.: wysłano na stanowisko ${st.name}.`)
        if (z.jobId) sledz(z.jobId, `„${rodzaj.nazwa}” (${kopie} szt.)`)
      } else toast.blad(`„${rodzaj.nazwa}”: ${w.bledy[0]?.powod ?? 'nie udało się zlecić druku.'}`)
    } finally {
      wTrakcie.current = false
      setTrwa(false)
    }
  }

  const idSztuk = `pd-szt-${rodzaj.id}`
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
      <label className="small" htmlFor={idSztuk}>
        Sztuk
      </label>
      <input
        className="input"
        id={idSztuk}
        type="number"
        inputMode="numeric"
        min={1}
        max={500}
        step={1}
        value={sztuk}
        onChange={(e) => setSztuk(e.target.value)}
        style={{ width: 80, minHeight: 36 }}
      />
      {stanowiska.length > 1 && (
        <select className="input" style={{ width: 'auto', maxWidth: '100%', minHeight: 36 }} aria-label="Stanowisko druku" value={st.id} onChange={(e) => wybierz(e.target.value)}>
          {stanowiska.map((s) => (
            <option key={s.id} value={s.id}>
              {opisStanowiskaDoWyboru(s)}
            </option>
          ))}
        </select>
      )}
      <button className="btn primary small" type="button" onClick={() => void drukuj()} disabled={trwa} title={`Druk na stanowisku ${st.name}`}>
        {trwa ? 'Wysyłanie…' : 'Drukuj'}
      </button>
      {zmienioneOdNiepewnego && (
        <span className="small" role="note" style={{ color: 'var(--amber-ink)', flexBasis: '100%' }} data-uwaga-niepewne="">
          Poprzednie zlecenie (bez potwierdzenia) mogło dojść do drukarki. Inne sztuki albo stanowisko = nowe zlecenie.
        </span>
      )}
    </span>
  )
}
