// sekcja „Podpowiedzi” na ekranie Raporty (pod wykresem i kanałami, nad tabelą produktów): zwarta lista
// 3 najważniejszych podpowiedzi rok do roku w jednej linii każda, szczegóły (liczby, pewność, „Nie pokazuj”) po
// rozwinięciu, reszta, zastrzeżenia i ukryte („Przywróć”) pod przyciskami. Liczy
// podpowiedziApi (lib/api/podpowiedzi.ts), to samo co API v1 i MCP. Niezależna od zakresu wybranego w filtrach:
// zawsze 28 dni do wczoraj, wszystkie kanały. Ładuje się osobno (Suspense), więc nie wstrzymuje raportu, a błąd
// liczenia podpowiedzi nie psuje ekranu. Reguły: docs/podpowiedzi.md.
import Link from 'next/link'
import { Suspense } from 'react'
import { Odznaka, Przycisk, Szkielet } from '@/app/ui'
import { podpowiedziApi, zapytaniePodpowiedzi, type PodpowiedzApi } from '@/lib/api/podpowiedzi'
import { opisZakresu } from '@/lib/api/raporty-porownanie'
import { int, money, qty } from '@/lib/panel/format'
import { requirePermission } from '@/lib/panel/kontekst'
import type { Ton } from '@/lib/panel/statusy'
import type { ZnacznikPewnosci } from '@/lib/podpowiedzi/silnik'
import { przywrocPodpowiedz, ukryjPodpowiedz } from './podpowiedzi-akcje'

export const NA_EKRANIE = 3

const RODZAJ: Record<PodpowiedzApi['rodzaj'], { t: string; ton: Ton }> = {
  spadek: { t: 'Spadek', ton: 'blad' },
  szczyt: { t: 'Nadchodzi szczyt', ton: 'akcent' },
  wzrost: { t: 'Wzrost ponad zapas', ton: 'sukces' },
  brak_towaru: { t: 'Brak towaru', ton: 'ostrzezenie' },
}
const POZIOM: Record<PodpowiedzApi['pewnosc']['poziom'], string> = { wysoka: 'pewność wysoka', srednia: 'pewność średnia', niska: 'pewność niska' }
export const ZNACZNIK: Record<ZnacznikPewnosci, string> = {
  niepelne_dane_rok_temu: 'część kanałów ma dane od późniejszego dnia',
  kalendarz_przyblizony: 'święta w oknie nie pasują do okna sprzed roku',
  malo_dni_z_towarem: 'stan zerowy przez ponad 7 z ostatnich 28 dni',
  historia_stanow_niepelna: 'stan magazynu znany z mniej niż 21 z 28 dni',
  stan_nieznany_dni: 'część dni sprzed prowadzenia stanów w Kompletorze',
  kanal_odtworzony_z_faktur: 'część sprzedaży rok temu ma kanał odtworzony z faktur',
  stan_wspolny: 'stan dzielony z zestawami albo innymi kanałami',
}

/** Zapas w dniach w liczbach i wierszu: „brak towaru” (0), „mniej niż dzień”, „1 dzień”, „5 dni” (w dół). */
function zapasKrotko(zapas: number): string {
  if (zapas <= 0) return 'brak towaru'
  if (zapas < 1) return 'mniej niż dzień'
  const n = Math.floor(zapas)
  return `${int(n)} ${n === 1 ? 'dzień' : 'dni'}`
}

function nazwa(p: PodpowiedzApi): string {
  return p.obiekt.typ === 'produkt' ? p.obiekt.nazwa : `Kategoria „${p.obiekt.nazwa}”`
}

/** Liczby pod zdaniem: produkt w sztukach albo gramach, kategoria w złotych. */
function Liczby({ p }: { p: PodpowiedzApi }) {
  const l = p.liczby
  const jedn = p.obiekt.typ === 'produkt' ? p.obiekt.jednostka : null
  const ile = (s: { ilosc: number; brutto: number }) => (jedn ? qty(s.ilosc, jedn) : money(s.brutto))
  const pola: { t: string; v: string; ton?: 'down' }[] =
    p.rodzaj === 'szczyt' && l.szczytRokTemu
      ? [
          { t: `Rok temu ${opisZakresu(p.okresRokTemu.od, p.okresRokTemu.do, p.okres.do.slice(0, 4))}`, v: ile(l.szczytRokTemu) },
          { t: 'Teraz, 28 dni', v: ile(l.teraz) },
          { t: 'Dostępne', v: l.dostepny === null || !jedn ? '—' : qty(l.dostepny, jedn) },
          { t: 'Brakuje', v: l.brakuje === null || l.brakuje === undefined || !jedn ? '—' : qty(l.brakuje, jedn), ton: l.brakuje ? 'down' : undefined },
        ]
      : [
          { t: 'Rok temu, 28 dni', v: ile(l.rokTemu) },
          { t: 'Teraz, 28 dni', v: ile(l.teraz), ton: (l.zmianaProcent ?? 0) < 0 ? 'down' : undefined },
          { t: 'Dostępne', v: l.dostepny === null || !jedn ? '—' : qty(l.dostepny, jedn) },
          p.rodzaj === 'wzrost' && l.zapasDni !== undefined && l.zapasDni !== null
            ? { t: 'Starczy na', v: zapasKrotko(l.zapasDni), ton: 'down' }
            : { t: 'Dni bez towaru', v: p.obiekt.typ === 'produkt' && l.dostepny !== null ? `${int(l.dniBezTowaru)} z ${int(l.dniOkna)}` : '—' },
        ]
  return (
    <dl className="rap-pp-liczby">
      {pola.map((x) => (
        <div key={x.t}>
          <dt>{x.t}</dt>
          <dd className={x.ton === 'down' ? 'num rap-pp-down' : 'num'}>{x.v}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Najważniejsza liczba pozycji do zwiniętego wiersza: widoczna, zanim zdanie utnie wielokropek. */
export function liczbaWWierszu(p: PodpowiedzApi): string | null {
  const l = p.liczby
  const jedn = p.obiekt.typ === 'produkt' ? p.obiekt.jednostka : null
  switch (p.rodzaj) {
    case 'spadek':
      return l.zmianaProcent === null ? null : `${l.zmianaProcent.toLocaleString('pl-PL')}%`
    case 'wzrost':
      return l.zapasDni === undefined || l.zapasDni === null ? null : l.zapasDni <= 0 ? 'brak towaru' : `na ${zapasKrotko(l.zapasDni)}`
    case 'szczyt':
      if (!jedn || l.prognoza === undefined) return null
      if (l.brakuje === null || l.brakuje === undefined) return `ok. ${qty(l.prognoza, jedn)}`
      return l.brakuje > 0 ? `brakuje ${qty(l.brakuje, jedn)}` : 'stan pokrywa'
    case 'brak_towaru':
      return `${int(l.dniBezTowaru)} z ${int(l.dniOkna)} dni bez towaru`
  }
}

/**
 * Pozycja zwarta: jedna linia z rodzajem, najważniejszą liczbą, znacznikiem „pewność niska”,
 * zdaniem (ucięte do linii) i odnośnikiem do raportu; po kliknięciu „Szczegóły” pełne zdanie (raporty.css, `:has`),
 * liczby, pewność i „Nie pokazuj”.
 */
function Pozycja({ p }: { p: PodpowiedzApi }) {
  const r = RODZAJ[p.rodzaj]
  const opisPewnosci = p.pewnosc.znaczniki.map((z) => ZNACZNIK[z]).join('; ')
  const liczba = liczbaWWierszu(p)
  return (
    <li className="rap-pp">
      <div className="rap-pp-wiersz">
        <span className="rap-pp-etyk">
          <Odznaka ton={r.ton} rozmiar="sm">
            {r.t}
          </Odznaka>
          {liczba && <span className="num rap-pp-liczba">{liczba}</span>}
          {p.pewnosc.poziom === 'niska' && (
            <span className="small rap-pp-niska" title={opisPewnosci ? `Pewność obniża: ${opisPewnosci}` : undefined}>
              pewność niska
            </span>
          )}
        </span>
        <span className="rap-pp-skrot" title={p.zdanie}>
          {p.zdanie}
        </span>
        <Link href={p.raport} className="small rap-pp-link" prefetch={false} aria-label={`Otwórz raport z liczbami: ${nazwa(p)}`}>
          Raport
        </Link>
      </div>
      <details className="rap-pp-szczegoly">
        <summary className="btn small" aria-label={`Szczegóły: ${nazwa(p)}`}>
          <span className="rap-pp-pokaz">Szczegóły</span>
          <span className="rap-pp-zwin">Zwiń</span>
        </summary>
        <Liczby p={p} />
        <p className="small muted rap-pp-pewnosc">
          {POZIOM[p.pewnosc.poziom]}
          {opisPewnosci ? `. Pewność obniża: ${opisPewnosci}.` : '.'}
        </p>
        <div className="rap-pp-akcje">
          <Link href={p.raport} className="small" prefetch={false}>
            Otwórz raport z tymi datami
          </Link>
          <form action={ukryjPodpowiedz}>
            <input type="hidden" name="podpowiedz" value={p.id} />
            <Przycisk type="submit" wariant="cichy" rozmiar="sm" aria-label={`Nie pokazuj przez 30 dni: ${nazwa(p)}`}>
              Nie pokazuj
            </Przycisk>
          </form>
        </div>
      </details>
    </li>
  )
}

function Naglowek({ ile }: { ile?: number }) {
  return (
    <div className="card-head">
      <div>
        <h2 id="rap-pp-h">
          Podpowiedzi rok do roku{ile !== undefined && <span className="muted"> ({int(ile)})</span>}
        </h2>
      </div>
    </div>
  )
}

async function Tresc() {
  const ctx = await requirePermission('raporty.sprzedaz')
  let w: Awaited<ReturnType<typeof podpowiedziApi>>
  try {
    // pełna lista (bez limitu API), żeby ukryte nie zjadały miejsca widocznych
    w = await podpowiedziApi(ctx.db, zapytaniePodpowiedzi({}), new Date(), { bezLimitu: true })
  } catch (e) {
    console.error('[raporty/podpowiedzi] błąd liczenia', (e as Error)?.name)
    return (
      <>
        <Naglowek />
        <p className="small muted">Nie udało się teraz policzyć podpowiedzi. Raport działa bez nich; odśwież stronę za chwilę.</p>
      </>
    )
  }
  const widoczne = w.podpowiedzi.filter((p) => !p.ukryta)
  const ukryte = w.podpowiedzi.filter((p) => p.ukryta)
  const rok = w.okna.dzien.slice(0, 4)
  return (
    <>
      <Naglowek ile={widoczne.length} />
      <p className="small muted rap-pp-okno">
        {opisZakresu(w.okna.teraz.od, w.okna.teraz.do, rok)} wobec {opisZakresu(w.okna.rokTemu.od, w.okna.rokTemu.do, rok)}, wszystkie kanały, niezależnie od filtrów raportu. Fakty z liczbami; decyzja należy do Ciebie.
      </p>
      {widoczne.length === 0 ? (
        <p className="rap-pp-pusto">
          {ukryte.length
            ? `Wszystkie podpowiedzi (${int(ukryte.length)}) są ukryte.`
            : 'Brak podpowiedzi: sprzedaż produktów jest podobna do tej sprzed roku, nie widać szczytu w najbliższych 14 dniach ani wzrostu ponad zapas.'}{' '}
          <span className="muted">Podpowiedź pojawia się przy zmianie co najmniej o 30% i sprzedaży rok temu od 20 sztuk; potrzebny jest rok historii w Kompletorze.</span>{' '}
          <Link href="/pomoc/raporty">Jak to liczymy</Link>
        </p>
      ) : (
        <ul className="rap-pp-lista">
          {widoczne.slice(0, NA_EKRANIE).map((p) => (
            <Pozycja key={p.id} p={p} />
          ))}
        </ul>
      )}
      <div className="rap-pp-dol">
        {widoczne.length > NA_EKRANIE && (
          <details className="rap-pp-wiecej">
            <summary className="btn small">Pozostałe podpowiedzi ({int(widoczne.length - NA_EKRANIE)})</summary>
            <ul className="rap-pp-lista">
              {widoczne.slice(NA_EKRANIE).map((p) => (
                <Pozycja key={p.id} p={p} />
              ))}
            </ul>
          </details>
        )}
        {w.uwagi.length > 0 && (
          <details className="rap-pp-wiecej">
            <summary className="btn small">Zastrzeżenia ({int(w.uwagi.length)})</summary>
            <ul className="small muted rap-pp-uwagi">
              {w.uwagi.map((u) => (
                <li key={u}>{u}</li>
              ))}
            </ul>
          </details>
        )}
        {ukryte.length > 0 && (
          <details className="rap-pp-wiecej">
            <summary className="btn small">Ukryte ({int(ukryte.length)})</summary>
            <p className="small muted rap-pp-okno">Wracają same po 30 dniach. Ukrycie działa dla wszystkich w firmie.</p>
            <ul className="rap-pp-ukryte">
              {ukryte.map((p) => (
                <li key={p.id}>
                  <span className="small">
                    {RODZAJ[p.rodzaj].t}: {nazwa(p)}
                  </span>
                  <form action={przywrocPodpowiedz}>
                    <input type="hidden" name="podpowiedz" value={p.id} />
                    <Przycisk type="submit" wariant="cichy" rozmiar="sm" aria-label={`Przywróć podpowiedź: ${nazwa(p)}`}>
                      Przywróć
                    </Przycisk>
                  </form>
                </li>
              ))}
            </ul>
          </details>
        )}
        <Link href="/pomoc/raporty" className="small">
          Jak to liczymy
        </Link>
      </div>
    </>
  )
}

/** Sekcja do osadzenia jedną linią na ekranie Raporty (pod wykresem i kanałami, nad tabelą produktów). */
export function PodpowiedziRaportu() {
  return (
    <section className="card ui-karta rap-podpowiedzi" aria-labelledby="rap-pp-h">
      <Suspense
        fallback={
          <>
            <Naglowek />
            <Szkielet wiersze={3} />
          </>
        }
      >
        <Tresc />
      </Suspense>
    </section>
  )
}
