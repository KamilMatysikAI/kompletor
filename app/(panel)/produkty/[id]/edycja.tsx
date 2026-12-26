'use client'
// Karta produktu → edycja danych i składu zestawu. Przy produkcie z wFirmy ceny, VAT i nazwa księgowa są
// tylko do odczytu (zmienia się je w wFirmie); reszta edytowalna. Zapis z komunikatem „Zapisano” (bez przeładowania).
import Link from 'next/link'
import { useActionState, useState, useTransition } from 'react'
import { VAT_OPCJE } from '../nowy/formularz'
import { KolorPole } from '@/app/(panel)/ustawienia/pliki-druku/wyglad-kolorowy'
import { podpowiedzOpisKarty, zapiszKarte, zapiszSklad, type StanKarty } from './produkt-akcje'

const START: StanKarty = { ok: false, error: null, field: null }

export interface DaneKarty {
  id: string
  sku: string
  kind: 'STOCKED' | 'BUNDLE' | 'DIGITAL'
  unit: 'SZT' | 'KG'
  zWfirmy: boolean
  /** SKU poprawialne w panelu (produkt dodany w panelu, z oferty albo z CSV); z wFirmy i BL tylko do odczytu. */
  skuEdytowalne: boolean
  /** Skąd SKU, gdy tylko do odczytu (np. „z wFirmy, zmieniasz w wFirmie”). */
  skuGdzie: string | null
  title: string
  nameAccounting: string
  ean: string
  opis: string
  /**
   * pola etykiet z szablonu: tytuł (`etykieta_tytul`), skład / opis (`etykieta_sklad`), sposób przygotowania
   * (`etykieta_przygotowanie`), masa netto (`etykieta_masa`)
   */
  etykietaTytul: string
  etykietaSklad: string
  etykietaPrzygotowanie: string
  etykietaMasa: string
  /** kolor kropki na etykiecie kolorowej `#RRGGBB` (`etykieta_kolor`) i krótka nazwa w składzie zestawu (`etykieta_krotka_nazwa`) */
  etykietaKolor: string
  etykietaKrotkaNazwa: string
  /** zestaw: SKU składników bez składu na etykietę (pusta lista = wszystkie mają); null = produkt nie jest zestawem */
  zestawBezSkladu: string[] | null
  /** pokazać pola etykiety (firma ma rodzaj pliku z szablonu albo produkt ma już skład / masę) */
  pokazEtykiete: boolean
  cena: string
  vat: string
  /** brak = osoba nie widzi ceny zakupu (lib/produkty/cena-zakupu.ts): pole nie trafia na kartę */
  cenaZakupu?: string
  netto: string
  waga: string
  dlugosc: string
  szerokosc: string
  wysokosc: string
  prog: string
  lokalizacja: string
  /** grupa wariantów (pusta = bez grupy); przy BL i wFirmie tylko do odczytu */
  grupa: string
  maStan: boolean
  /** przedsprzedaż (tylko towar ze stanem): włączona, limit sztuk (pusty = brak), wysyłka od (RRRR-MM-DD albo pusty) */
  przedsprzedaz: boolean
  przedsprzedazLimit: string
  przedsprzedazOd: string
  /** tryb „bez limitu” (sprzedaż ciągła); false = jednorazowa pula */
  przedsprzedazBezLimitu: boolean
}

function Komunikat({ state, ok }: { state: StanKarty; ok: string }) {
  if (state.error)
    return (
      <div className="banner red" role="alert" id="karta-blad">
        <div>
          <b>Nie zapisano.</b> {state.error}
          {state.istniejacyId && (
            <>
              {' '}
              <Link href={`/produkty/${state.istniejacyId}`}>Otwórz produkt z tym SKU</Link>
            </>
          )}
        </div>
      </div>
    )
  if (state.ok)
    return (
      <>
        <div className="banner leaf-soft" role="status">
          <div>{state.zmiany ? ok : 'Bez zmian.'}</div>
        </div>
        {state.uwagi?.map((u) => (
          <div key={u} className="banner amber" role="status">
            <div>{u}</div>
          </div>
        ))}
      </>
    )
  return null
}

const inv = (state: StanKarty, f: string) => (state.field === f ? { 'aria-invalid': true as const, 'aria-describedby': 'karta-blad' } : {})

export function EdycjaKarty({ d, canEdit, ai }: { d: DaneKarty; canEdit: boolean; ai: boolean }) {
  const [state, action, pending] = useActionState(zapiszKarte, START)
  const [opis, setOpis] = useState(d.opis)
  const [nazwa, setNazwa] = useState(d.title)
  // pola etykiety sterowane stanem jak opis: odmowa zapisu (zły EAN, znak sterujący) i reset formularza po akcji
  // nie kasują wpisanego składu (S1 przeglądu r1)
  const [etTytul, setEtTytul] = useState(d.etykietaTytul)
  const [etSklad, setEtSklad] = useState(d.etykietaSklad)
  const [etPrzyg, setEtPrzyg] = useState(d.etykietaPrzygotowanie)
  const [etMasa, setEtMasa] = useState(d.etykietaMasa)
  const [etKolor, setEtKolor] = useState(d.etykietaKolor)
  const [etKrotka, setEtKrotka] = useState(d.etykietaKrotkaNazwa)
  const [aiMsg, setAiMsg] = useState<string | null>(null)
  const [aiPending, start] = useTransition()
  const ro = !canEdit
  const roHandlowe = ro || d.zWfirmy
  const podpowiedz = () =>
    start(async () => {
      setAiMsg(null)
      const r = await podpowiedzOpisKarty({ title: nazwa, sku: d.sku, ean: d.ean, rodzaj: d.kind === 'BUNDLE' ? 'zestaw' : d.kind === 'DIGITAL' ? 'bez stanu' : 'towar', opis })
      if (r.opis) setOpis(r.opis)
      else setAiMsg(r.error ?? 'Nie udało się.')
    })
  return (
    <form action={action} noValidate aria-label="Dane produktu" className="stack">
      <input type="hidden" name="produkt" value={d.id} />
      <Komunikat state={state} ok="Zapisano. Zmiana jest w historii produktu." />
      <div className="np-fields">
        <div className="field">
          <label htmlFor="k-sku">SKU{d.skuEdytowalne ? ' (kod produktu, po nim łączą się oferty sklepów)' : d.skuGdzie ? ` (${d.skuGdzie})` : ''}</label>
          <input className="input mono" id="k-sku" {...(d.skuEdytowalne && !ro ? { name: 'sku' } : {})} defaultValue={d.sku} maxLength={64} readOnly={ro || !d.skuEdytowalne} {...inv(state, 'sku')} />
        </div>
      </div>
      <div className="np-fields">
        <div className="field">
          <label htmlFor="k-nazwa">Nazwa{d.zWfirmy ? ' w panelu' : ' (z niej faktura i karta zbierania)'}</label>
          <input className="input" id="k-nazwa" name="nazwa" value={nazwa} onChange={(e) => setNazwa(e.target.value)} maxLength={200} readOnly={ro} {...inv(state, 'nazwa')} />
        </div>
        <div className="field">
          <label htmlFor="k-ean">EAN</label>
          <input className="input mono" id="k-ean" name="ean" defaultValue={d.ean} inputMode="numeric" maxLength={20} readOnly={ro} {...inv(state, 'ean')} />
        </div>
      </div>
      {d.zWfirmy && (
        <p className="muted small">
          Nazwa na fakturze (z wFirmy): <b>{d.nameAccounting}</b>
        </p>
      )}
      <h3 className="pr-h">Ceny i podatek{d.zWfirmy ? ' (z wFirmy, zmieniasz w wFirmie)' : ''}</h3>
      <div className="grid g4">
        <div className="field">
          <label htmlFor="k-cena">Cena brutto (zł)</label>
          <input className="input" id="k-cena" {...(roHandlowe ? {} : { name: 'cena' })} defaultValue={d.cena} inputMode="decimal" readOnly={roHandlowe} {...inv(state, 'cena')} />
        </div>
        <div className="field">
          <label htmlFor="k-vat">Stawka VAT</label>
          {roHandlowe ? (
            <input className="input" id="k-vat" readOnly value={d.vat ? (VAT_OPCJE.find(([v]) => v === d.vat)?.[1] ?? d.vat) : '—'} />
          ) : (
            <select className="input" id="k-vat" name="vat" defaultValue={d.vat} {...inv(state, 'vat')}>
              <option value="">— brak —</option>
              {VAT_OPCJE.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="field">
          <span className="lbl">Cena netto</span>
          <output className="input">{d.netto}</output>
        </div>
        {d.cenaZakupu !== undefined && (
          <div className="field">
            <label htmlFor="k-zakup">Cena zakupu netto</label>
            <input className="input" id="k-zakup" {...(roHandlowe ? {} : { name: 'cenaZakupu' })} defaultValue={d.cenaZakupu} inputMode="decimal" readOnly={roHandlowe} {...inv(state, 'cenaZakupu')} />
          </div>
        )}
      </div>
      {d.kind === 'STOCKED' && (
        <>
          <h3 className="pr-h">Magazyn</h3>
          <div className="np-fields">
            <div className="field">
              <label htmlFor="k-lok">Lokalizacja na półce</label>
              <input className="input mono" id="k-lok" {...(d.maStan ? { name: 'lokalizacja' } : {})} defaultValue={d.lokalizacja} maxLength={60} readOnly={ro || !d.maStan} placeholder={d.maStan ? 'np. A-1-2' : 'po pierwszym stanie'} {...inv(state, 'lokalizacja')} />
            </div>
            <div className="field">
              <label htmlFor="k-prog">Próg niskiego stanu ({d.unit === 'KG' ? 'g' : 'szt.'})</label>
              <input className="input" id="k-prog" name="prog" defaultValue={d.prog} inputMode="numeric" readOnly={ro} {...inv(state, 'prog')} />
            </div>
          </div>
          <h3 className="pr-h">Przedsprzedaż</h3>
          {!ro && <input type="hidden" name="przedsprzedazJest" value="1" />}
          <label className="small" style={{ display: 'block' }}>
            <input type="checkbox" name="przedsprzedaz" value="tak" defaultChecked={d.przedsprzedaz} disabled={ro} {...inv(state, 'przedsprzedaz')} /> Sprzedawaj, zanim towar przyjdzie. Zamówienia poczekają i pójdą do pakowania po dostawie.
          </label>
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }} {...inv(state, 'przedsprzedazTryb')}>
            <legend className="small">Tryb przedsprzedaży</legend>
            <label className="small" style={{ display: 'block' }}>
              <input type="radio" name="przedsprzedazTryb" value="pula" defaultChecked={!d.przedsprzedazBezLimitu} disabled={ro} /> <strong>Jednorazowa pula.</strong> Do dostawy. Sprzedaż staje po wyczerpaniu puli, a przedsprzedaż wyłącza się sama, gdy towar wejdzie na stan.
            </label>
            <label className="small" style={{ display: 'block' }}>
              <input type="radio" name="przedsprzedazTryb" value="bez-limitu" defaultChecked={d.przedsprzedazBezLimitu} disabled={ro} /> <strong>Bez limitu.</strong> Sprzedaż ciągła, produkcja nadgania. Sklepy zawsze widzą stan powiększony o podaną liczbę sztuk, a przedsprzedaż wyłączasz sam.
            </label>
          </fieldset>
          <div className="np-fields">
            <div className="field">
              <label htmlFor="k-presale-limit">Ile sztuk (pula albo zapas pokazywany w sklepach)</label>
              <input className="input" id="k-presale-limit" name="przedsprzedazLimit" defaultValue={d.przedsprzedazLimit} inputMode="numeric" readOnly={ro} {...inv(state, 'przedsprzedazLimit')} />
            </div>
            <div className="field">
              <label htmlFor="k-presale-od">Wysyłka od (opcjonalnie)</label>
              <input className="input" type="date" id="k-presale-od" name="przedsprzedazOd" defaultValue={d.przedsprzedazOd} readOnly={ro} {...inv(state, 'przedsprzedazOd')} />
            </div>
          </div>
        </>
      )}
      <h3 className="pr-h">Warianty</h3>
      <div className="np-fields">
        <div className="field">
          <label htmlFor="k-grupa">Grupa wariantów</label>
          <input
            className="input mono"
            id="k-grupa"
            {...(d.skuEdytowalne ? { name: 'grupa' } : {})}
            defaultValue={d.grupa}
            maxLength={64}
            readOnly={ro || !d.skuEdytowalne}
            placeholder="np. KUBEK-2026"
            aria-describedby="k-grupa-pom"
            {...inv(state, 'grupa')}
          />
          <span className="muted small" id="k-grupa-pom">
            {d.skuEdytowalne ? 'Ten sam tekst w kilku produktach łączy je w warianty (rozmiary, kolory). Puste = produkt bez wariantów.' : `Grupa przychodzi ${d.skuGdzie ?? 'z importu'}.`}
          </span>
        </div>
      </div>
      {d.kind !== 'DIGITAL' && (
        <>
          <h3 className="pr-h">Wysyłka</h3>
          <div className="grid g4">
            <div className="field">
              <label htmlFor="k-waga">Waga (g)</label>
              <input className="input" id="k-waga" name="waga" defaultValue={d.waga} inputMode="numeric" placeholder="np. 420" readOnly={ro} {...inv(state, 'waga')} />
            </div>
            <div className="field">
              <label htmlFor="k-dl">Długość (cm)</label>
              <input className="input" id="k-dl" name="dlugosc" defaultValue={d.dlugosc} inputMode="decimal" readOnly={ro} {...inv(state, 'dlugosc')} />
            </div>
            <div className="field">
              <label htmlFor="k-sz">Szerokość (cm)</label>
              <input className="input" id="k-sz" name="szerokosc" defaultValue={d.szerokosc} inputMode="decimal" readOnly={ro} {...inv(state, 'szerokosc')} />
            </div>
            <div className="field">
              <label htmlFor="k-wys">Wysokość (cm)</label>
              <input className="input" id="k-wys" name="wysokosc" defaultValue={d.wysokosc} inputMode="decimal" readOnly={ro} {...inv(state, 'wysokosc')} />
            </div>
          </div>
        </>
      )}
      <h3 className="pr-h">Opis</h3>
      <div className="field">
        <label htmlFor="k-opis">Opis produktu</label>
        <textarea className="input pr-opis" id="k-opis" name="opis" rows={5} maxLength={20000} value={opis} onChange={(e) => setOpis(e.target.value)} readOnly={ro} {...inv(state, 'opis')} />
      </div>
      {canEdit && (
        <div className="np-actions pr-ai">
          <button className="btn small" type="button" onClick={podpowiedz} disabled={aiPending || !ai}>
            {aiPending ? 'Piszę opis…' : 'Podpowiedz opis (AI)'}
          </button>
          <span className="muted small" role="status">
            {aiMsg ?? (ai ? 'Propozycja wpada do pola opisu; zapisujesz ją przyciskiem „Zapisz zmiany”.' : 'Wymaga dostawcy AI: ustawia go administrator instalacji (Pomoc → Konfiguracja).')}
          </span>
        </div>
      )}
      {d.pokazEtykiete && (
        <>
          <h3 className="pr-h" id="etykieta">
            Na etykietę
          </h3>
          <div className="field">
            <label htmlFor="k-etykieta-tytul">Tytuł na etykiecie</label>
            <textarea
              className="input"
              id="k-etykieta-tytul"
              name="etykieta_tytul"
              rows={2}
              maxLength={120}
              value={etTytul}
              onChange={(e) => setEtTytul(e.target.value)}
              readOnly={ro}
              placeholder={d.title}
              aria-describedby="k-etykieta-tytul-pomoc"
              {...inv(state, 'etykieta_tytul')}
            />
            <p className="muted small" id="k-etykieta-tytul-pomoc" style={{ margin: 0 }}>
              Puste = nazwa produktu. Nowa linia = tytuł w dwóch liniach.
            </p>
          </div>
          <div className="field">
            <label htmlFor="k-etykieta-sklad">Skład / opis na etykietę</label>
            <textarea
              className="input"
              id="k-etykieta-sklad"
              name="etykieta_sklad"
              rows={4}
              maxLength={2000}
              value={etSklad}
              onChange={(e) => setEtSklad(e.target.value)}
              readOnly={ro}
              placeholder="np. Skład: składnik 1, składnik 2"
              aria-describedby="k-etykieta-sklad-pomoc"
              {...inv(state, 'etykieta_sklad')}
            />
            <p className="muted small" id="k-etykieta-sklad-pomoc" style={{ margin: 0 }}>
              Drukowany na etykietach z szablonu. Każda linia to osobny akapit; początek akapitu do dwukropka (np. „Składniki:”) jest pogrubiony.
            </p>
            {d.zestawBezSkladu && !etSklad.trim() ? (
              <p className={d.zestawBezSkladu.length ? 'ui-blad' : 'muted small'} style={{ margin: 0 }} data-sklad-ze-skladnikow="">
                Zestaw bez własnego składu: etykieta z szablonu weźmie pozycje ze składników zestawu (krótka nazwa, skład, temperatura i kolor każdego, w kolejności SKU).
                {d.zestawBezSkladu.length
                  ? ` Bez składu na etykietę: ${d.zestawBezSkladu.join(', ')}. Dopóki ich nie uzupełnisz, etykieta zestawu się nie wygeneruje.`
                  : ''}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="k-etykieta-przygotowanie">Sposób przygotowania na etykiecie</label>
            <textarea
              className="input"
              id="k-etykieta-przygotowanie"
              name="etykieta_przygotowanie"
              rows={4}
              maxLength={600}
              value={etPrzyg}
              onChange={(e) => setEtPrzyg(e.target.value)}
              readOnly={ro}
              placeholder={'np. Temperatura zaparzania: 80°C\n1. krok pierwszy\n2. krok drugi'}
              aria-describedby="k-etykieta-przygotowanie-pomoc"
              {...inv(state, 'etykieta_przygotowanie')}
            />
            <p className="muted small" id="k-etykieta-przygotowanie-pomoc" style={{ margin: 0 }}>
              Drukowany pod składem. Każda linia to osobny akapit; początek akapitu do dwukropka jest pogrubiony.
            </p>
          </div>
          <div className="field" style={{ maxWidth: 240 }}>
            <label htmlFor="k-etykieta-masa">Masa netto na etykiecie</label>
            <input className="input" id="k-etykieta-masa" name="etykieta_masa" maxLength={40} value={etMasa} onChange={(e) => setEtMasa(e.target.value)} readOnly={ro} placeholder="np. 50 g" {...inv(state, 'etykieta_masa')} />
          </div>
          <div className="pr-etykieta-kolorowa">
            <KolorPole
              id="k-etykieta-kolor"
              name="etykieta_kolor"
              etykieta="Kolor na etykiecie"
              wartosc={etKolor}
              onZmiana={setEtKolor}
              domyslnie="puste = bez kropki"
              readOnly={ro}
              bladId="k-etykieta-kolor-pomoc"
              aria={inv(state, 'etykieta_kolor')}
            />
            <div className="field">
              <label htmlFor="k-etykieta-krotka-nazwa">Krótka nazwa w zestawie</label>
              <input
                className="input"
                id="k-etykieta-krotka-nazwa"
                name="etykieta_krotka_nazwa"
                maxLength={60}
                value={etKrotka}
                onChange={(e) => setEtKrotka(e.target.value)}
                readOnly={ro}
                placeholder="puste = tytuł na etykiecie"
                aria-describedby="k-etykieta-kolor-pomoc"
                {...inv(state, 'etykieta_krotka_nazwa')}
              />
            </div>
            <p className="muted small" id="k-etykieta-kolor-pomoc" style={{ margin: 0 }}>
              Tylko w wyglądzie kolorowym: kolor kropki przy pozycji. Krótka nazwa zastępuje tytuł, gdy produkt jest pozycją na etykiecie zestawu.
            </p>
          </div>
        </>
      )}
      {canEdit && (
        <div className="np-actions">
          <button className="btn primary" type="submit" disabled={pending}>
            {pending ? 'Zapisywanie…' : 'Zapisz zmiany'}
          </button>
        </div>
      )}
    </form>
  )
}

export interface SkladnikKarty {
  id: string
  qtyBase: number
  udzial: string
}

export function EdycjaSkladu({ produkt, sklad, opcje }: { produkt: string; sklad: SkladnikKarty[]; opcje: { id: string; label: string }[] }) {
  const [state, action, pending] = useActionState(zapiszSklad, START)
  const [wiersze, setWiersze] = useState<(SkladnikKarty & { k: number })[]>((sklad.length ? sklad : [{ id: '', qtyBase: 1, udzial: '' }]).map((w, k) => ({ ...w, k })))
  return (
    <form action={action} noValidate aria-label="Skład zestawu" className="stack">
      <input type="hidden" name="produkt" value={produkt} />
      <Komunikat state={state} ok="Skład zapisany." />
      <p className="muted small" style={{ margin: 0 }}>
        Udział w cenie (%) mówi, jaka część ceny zestawu przypada na składnik na fakturze. Zostaw puste, podzielimy po cenach składników.
      </p>
      {wiersze.map((w, i) => (
        <div className="pr-skl" key={w.k}>
          <div className="field">
            <label htmlFor={`k-s-${i}`}>Składnik {i + 1}</label>
            <select className="input" id={`k-s-${i}`} name="skladnik" defaultValue={w.id}>
              <option value="">— wybierz produkt —</option>
              {opcje.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`k-q-${i}`}>Ilość</label>
            <input className="input" id={`k-q-${i}`} name="ilosc" inputMode="numeric" defaultValue={String(w.qtyBase)} />
          </div>
          <div className="field">
            <label htmlFor={`k-u-${i}`}>Udział w cenie (%)</label>
            <input className="input" id={`k-u-${i}`} name="udzial" inputMode="decimal" defaultValue={w.udzial} placeholder="puste = po cenach" />
          </div>
          {wiersze.length > 1 && (
            <button className="btn ghost small" type="button" onClick={() => setWiersze(wiersze.filter((_, j) => j !== i))} aria-label={`Usuń składnik ${i + 1}`}>
              Usuń
            </button>
          )}
        </div>
      ))}
      <div className="np-actions">
        <button className="btn small" type="button" onClick={() => setWiersze([...wiersze, { id: '', qtyBase: 1, udzial: '', k: Math.max(...wiersze.map((x) => x.k)) + 1 }])}>
          + Dodaj składnik
        </button>
        <button className="btn primary" type="submit" disabled={pending}>
          {pending ? 'Zapisywanie…' : 'Zapisz skład'}
        </button>
      </div>
    </form>
  )
}

/** „Usuń” zdjęcie z potwierdzeniem: kopia zostaje w archiwum w bazie, ale wiersza nie przywraca się z panelu. */
export function PrzyciskUsunZdjecie({ n }: { n: number }) {
  return (
    <button
      className="btn ghost small"
      type="submit"
      name="co"
      value="usun"
      aria-label={`Usuń zdjęcie ${n}`}
      onClick={(e) => {
        if (!window.confirm(`Usunąć zdjęcie ${n}? Zniknie z produktu, z listy i z wydruków.`)) e.preventDefault()
      }}
    >
      Usuń
    </button>
  )
}
