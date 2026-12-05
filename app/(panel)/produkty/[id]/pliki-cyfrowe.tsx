'use client'
// Karta produktu bez stanu → „Pliki dla klienta”: lista plików i linków, które klient dostaje po opłaceniu zamówienia,
// wgranie pliku (trasa /api/wgraj/produkt-plik-cyfrowy, bo e-book jest większy niż limit akcji serwera), dodanie
// linku i „Usuń” (archiwum). Komunikat po akcji jest stanem akcji (useActionState), jak w zakładce „Zdjęcia”.
// Jawnego linku do pobrania dla klienta ani adresu w magazynie plików ekran nie pokazuje.
// Przy włączonym znaku wodnym (ustawienie firmy, lib/cyfrowe/znak-wodny.ts) jedna linia informacji, a przy PDF-ie ponad
// limit bajtów uwaga, że pójdzie bez znaku. Limitu obiektów karta nie sprawdza (wymagałby czytania pliku).
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useActionState } from 'react'
import { wyslijDoTrasy } from '@/lib/files/wgrywanie-klient'
import { akcjaPlikow, type StanPlikow } from './pliki-akcje'

const START: StanPlikow = { ok: false, komunikat: null }

export interface ZasobKarty {
  id: string
  rodzaj: 'PLIK' | 'LINK'
  nazwa: string
  /** typ pliku z wgrania; null dla linku */
  mime: string | null
  /** bajty pliku; null dla linku */
  rozmiar: number | null
  /** data dodania, ISO */
  dodano: string
}

const DATA = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric' })
const mb = (b: number) => `${(b / 1024 / 1024).toLocaleString('pl-PL', { maximumFractionDigits: 1, minimumFractionDigits: b < 1024 * 1024 ? 2 : 1 })} MB`

/** PDF po typie z wgrania albo po rozszerzeniu nazwy (nazwa dostaje rozszerzenie z treści pliku przy wgraniu). */
export const czyPdfNaKarcie = (z: Pick<ZasobKarty, 'rodzaj' | 'nazwa' | 'mime'>) => z.rodzaj === 'PLIK' && (z.mime === 'application/pdf' || /\.pdf$/i.test(z.nazwa))

function Komunikat({ state }: { state: StanPlikow }) {
  if (!state.komunikat) return null
  return (
    <div className={state.ok ? 'banner leaf-soft' : 'banner red'} role={state.ok ? 'status' : 'alert'}>
      <div>{state.komunikat}</div>
    </div>
  )
}

export function PlikiCyfrowe({
  produkt,
  zasoby,
  canEdit,
  modul,
  maxMb,
  znak = null,
}: {
  produkt: string
  zasoby: ZasobKarty[]
  canEdit: boolean
  /** ustawienia modułu firmy (Ustawienia → Komunikacja i poczta → Produkty cyfrowe); `ustawienia` = czy osoba może je zmienić */
  modul: { wlaczone: boolean; waznoscDni: number; limitPobran: number; ustawienia: boolean }
  maxMb: number
  /** znak wodny włączony w ustawieniach firmy (z limitem bajtów, powyżej którego PDF idzie bez znaku); null = wyłączony */
  znak?: { maxBajtow: number } | null
}) {
  const router = useRouter()
  const [state, akcja, pending] = useActionState(async (prev: StanPlikow, form: FormData): Promise<StanPlikow> => {
    if (form.get('co') !== 'wgraj') return akcjaPlikow(prev, form)
    const o = await wyslijDoTrasy<StanPlikow>('produkt-plik-cyfrowy', form)
    if ('blad' in o) return { ok: false, komunikat: o.blad }
    if ('przekierowanie' in o) {
      router.push(o.przekierowanie)
      return prev
    }
    router.refresh()
    return o.stan
  }, START)
  return (
    <>
      <p className="small" style={{ marginTop: 0 }}>
        Po opłaceniu zamówienia klient dostaje mail z linkiem do pobrania tych plików. Link działa {modul.waznoscDni} dni i pozwala na {modul.limitPobran} pobrań (jeden plik = jedno pobranie).
      </p>
      {znak && (
        <p className="small muted" data-znak-wodny="">
          Pliki PDF dostają przy pobraniu stopkę z danymi kupującego. Zmienisz to w{' '}
          {modul.ustawienia ? <Link className="w-zdaniu" href="/ustawienia/produkty-cyfrowe">ustawieniach produktów cyfrowych</Link> : 'ustawieniach produktów cyfrowych'}.
        </p>
      )}
      {!modul.wlaczone && (
        <div className="banner amber" role="status">
          <div>
            Wysyłka plików jest wyłączona w ustawieniach firmy: pliki możesz dodać już teraz, ale klienci dostaną je dopiero po włączeniu w{' '}
            {modul.ustawienia ? <Link href="/ustawienia/produkty-cyfrowe">Ustawienia → Komunikacja i poczta → Produkty cyfrowe</Link> : 'Ustawienia → Komunikacja i poczta → Produkty cyfrowe (poproś osobę z dostępem do ustawień)'}.
          </div>
        </div>
      )}
      <Komunikat state={state} />
      {zasoby.length === 0 ? (
        <p className="muted small">Brak plików: klient nie dostanie nic do pobrania, zamówienie przejdzie jak dotąd (sama faktura).</p>
      ) : (
        <ul className="plain">
          {zasoby.map((z) => (
            <li key={z.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <b>{z.nazwa}</b>
                <span className="muted small">
                  {' '}
                  · {z.rodzaj === 'PLIK' ? `plik${z.rozmiar !== null ? `, ${mb(z.rozmiar)}` : ''}` : 'link'} · dodany {DATA.format(new Date(z.dodano))}
                </span>
                {znak && czyPdfNaKarcie(z) && z.rozmiar !== null && z.rozmiar > znak.maxBajtow && (
                  <span className="small" style={{ display: 'block', color: 'var(--amber-ink)' }}>
                    Ponad {Math.round(znak.maxBajtow / 1024 / 1024)} MB: klient dostanie ten plik bez znaku wodnego.
                  </span>
                )}
              </span>
              {canEdit && (
                <form action={akcja}>
                  <input type="hidden" name="produkt" value={produkt} />
                  <input type="hidden" name="zasob" value={z.id} />
                  <button
                    className="btn ghost small"
                    type="submit"
                    name="co"
                    value="usun"
                    disabled={pending}
                    aria-label={`Usuń: ${z.nazwa}`}
                    onClick={(e) => {
                      if (!window.confirm(`Usunąć „${z.nazwa}”? Klienci przestaną go dostawać, także w linkach już wysłanych. Kopia zostaje w archiwum.`)) e.preventDefault()
                    }}
                  >
                    Usuń
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <>
          <form action={akcja} className="np-sku pr-mt" aria-label="Dodaj plik dla klienta">
            <input type="hidden" name="produkt" value={produkt} />
            <input type="hidden" name="co" value="wgraj" />
            <div className="field">
              <label htmlFor="k-plik-cyfrowy">Dodaj plik (PDF, EPUB, MOBI albo ZIP, do {maxMb} MB)</label>
              <input className="input" id="k-plik-cyfrowy" name="plik" type="file" accept=".pdf,.epub,.mobi,.azw3,.zip,application/pdf,application/epub+zip,application/zip" required />
            </div>
            <button className="btn primary" type="submit" disabled={pending}>
              {pending ? 'Zapisuję…' : 'Dodaj plik'}
            </button>
          </form>
          <form action={akcja} className="np-sku pr-mt" aria-label="Dodaj link dla klienta">
            <input type="hidden" name="produkt" value={produkt} />
            <input type="hidden" name="co" value="link" />
            <div className="field">
              <label htmlFor="k-link-nazwa">Nazwa dla klienta</label>
              <input className="input" id="k-link-nazwa" name="nazwa" required maxLength={200} placeholder="np. Nagranie warsztatu" />
            </div>
            <div className="field">
              <label htmlFor="k-link-adres">Adres (tylko https://)</label>
              <input className="input" id="k-link-adres" name="adres" type="url" inputMode="url" required maxLength={2000} placeholder="https://" pattern="https://.*" />
            </div>
            <button className="btn" type="submit" disabled={pending}>
              Dodaj link
            </button>
          </form>
          <p className="muted small pr-mt">Link (np. do nagrania) klient otwiera z tej samej strony pobierania co pliki; sam adres widzi dopiero po kliknięciu, a każde otwarcie liczy się jak pobranie.</p>
        </>
      )}
    </>
  )
}
