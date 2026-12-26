'use client'
// Pasek akcji na zaznaczonych produktach: „Drukuj pliki” — okno z wyborem rodzajów plików do druku (licznik, ile
// zaznaczonych ma plik), wspólną liczbą sztuk (z możliwością zmiany przy produkcie), wyborem stanowiska
// i podsumowaniem. Wysyłka: POST /api/wydruki/pliki-produktow, po kolei paczkami po POZYCJI_NA_ZADANIE pozycji.
// Klucz paczki jest ustalany raz na otwarcie okna dla konkretnej paczki (lib/produkty/pliki-druku-lista.ts,
// paczkiZKluczami/wyslijPaczki): błąd sieci albo 5xx = jedno ponowienie z tym samym kluczem, potem „Ponów niewysłane”
// z tymi samymi kluczami, więc powtórka nie drukuje drugi raz. Pozycje odesłane z powodem „za dużo danych” idą
// same w kolejnym żądaniu. Para produkt + rodzaj bez pliku nie jest wysyłana, tylko wykazana. Raport zostaje w oknie,
// gdy coś nie poszło albo produkt nie miał pliku; pełny sukces zamyka okno i pokazuje powiadomienie.
// Dane (który produkt ma pliki jakich rodzajów) przychodzą z serwera dla wierszy bieżącej strony listy.
// Rodzaj „z szablonu (z datą)”: przy rodzaju wspólna data z etykiet zaznaczonych produktów, a nad „Drukuj”
// ostrzeżenie, gdy pliki w planie druku mają różne daty albo data minęła (`podsumowanieDat`; druku nie blokuje).
import { useMemo, useRef, useState } from 'react'
import { Modal, Pole, PoleLiczbowe, Przycisk, Zaawansowane, useToast, useZaznaczenie } from '@/app/ui'
import {
  ileZPlikiem,
  MSG_NIEPOTWIERDZONE,
  ostrzezenieDat,
  paczkiZKluczami,
  podsumowanieDat,
  polaczWyniki,
  pozycjeDrukuListy,
  wyslijPaczkeDo,
  wyslijPaczki,
  type DatyRodzaju,
  type PaczkaDruku,
  type WynikWysylki,
} from '@/lib/produkty/pliki-druku-lista'
import { losowyKlucz, opisStanowiskaDoWyboru, useSledzenieZlecenia, useStanowiskaDruku, useWybraneStanowisko, type StanowiskoDruku } from '../../_komponenty/druk'

export interface ProduktDoDruku {
  id: string
  sku: string
  nazwa: string
}

export interface RodzajDoDruku {
  id: string
  nazwa: string
  domyslnieSztuk: number
  /** rodzaj „z szablonu (z datą)”: okno pokazuje datę z etykiety i ostrzega przed drukiem */
  zSzablonu?: boolean
}

/** produkt → rodzaj → data z etykiety wygenerowanej z szablonu (dd.mm.rrrr albo mm.rrrr) */
export type DatyDruku = Record<string, Record<string, string>>

type Raport = { wynik: WynikWysylki; stanowisko: string; stanowiskoId: string; bezPliku: { productId: string; rodzaje: string[] }[] }

const MAKS_NA_LISCIE = 10

/** „1 plik”, „3 pliki”, „5 plików”. */
export function odmiana(n: number, jeden: string, kilka: string, wiele: string): string {
  if (n === 1) return `${n} ${jeden}`
  const d = n % 10
  const s = n % 100
  return `${n} ${d >= 2 && d <= 4 && (s < 12 || s > 14) ? kilka : wiele}`
}

export function DrukujPliki({
  produkty,
  rodzaje,
  pliki,
  daty = {},
  nieaktualne = {},
  mozeGenerowac = false,
}: {
  produkty: ProduktDoDruku[]
  rodzaje: RodzajDoDruku[]
  pliki: Record<string, string[]>
  daty?: DatyDruku
  /** produkt → rodzaje z nieaktualną etykietą z szablonu (skład albo szablon zmienił się po wygenerowaniu) */
  nieaktualne?: Record<string, string[]>
  /** osoba widzi przycisk „Etykiety z szablonu” (produkty.dodawanie i rodzaj z szablonu) */
  mozeGenerowac?: boolean
}) {
  const z = useZaznaczenie()
  const [otwarte, setOtwarte] = useState(false)
  const ile = z.wybrane.size
  return (
    <>
      <Przycisk rozmiar="sm" onClick={() => setOtwarte(true)} powodWylaczenia={ile === 0 ? 'najpierw zaznacz produkty na liście' : undefined}>
        Drukuj pliki ({ile})
      </Przycisk>
      {otwarte && (
        <OknoDruku
          produkty={produkty.filter((p) => z.wybrane.has(p.id))}
          rodzaje={rodzaje}
          pliki={pliki}
          daty={daty}
          nieaktualne={nieaktualne}
          mozeGenerowac={mozeGenerowac}
          onZamknij={() => setOtwarte(false)}
        />
      )}
    </>
  )
}

function OknoDruku({
  produkty,
  rodzaje,
  pliki,
  daty,
  nieaktualne,
  mozeGenerowac,
  onZamknij,
}: {
  produkty: ProduktDoDruku[]
  rodzaje: RodzajDoDruku[]
  pliki: Record<string, string[]>
  daty: DatyDruku
  nieaktualne: Record<string, string[]>
  mozeGenerowac: boolean
  onZamknij: () => void
}) {
  const stanowiska = useStanowiskaDruku()
  const [wybraneSt, wybierzSt] = useWybraneStanowisko(stanowiska)
  const toast = useToast()
  const sledz = useSledzenieZlecenia()
  const [wybraneRodzaje, setWybraneRodzaje] = useState<string[]>(rodzaje[0] ? [rodzaje[0].id] : [])
  const [sztuk, setSztuk] = useState(String(rodzaje[0]?.domyslnieSztuk ?? 1))
  const [sztukRecznie, setSztukRecznie] = useState(false)
  const [nadpisania, setNadpisania] = useState<Record<string, string>>({})
  const [trwa, setTrwa] = useState(false)
  const wTrakcie = useRef(false)
  // podpis paczki → klucz, na czas życia okna: powtórka tej samej paczki ma ten sam klucz
  const kluczePaczek = useRef(new Map<string, string>())
  const [raport, setRaport] = useState<Raport | null>(null)

  const ids = produkty.map((p) => p.id)
  const poId = useMemo(() => new Map(produkty.map((p) => [p.id, p])), [produkty])
  const nazwaRodzaju = useMemo(() => new Map(rodzaje.map((r) => [r.id, r.nazwa])), [rodzaje])
  const wybraneWKolejnosci = rodzaje.filter((r) => wybraneRodzaje.includes(r.id)).map((r) => r.id)
  const plan = pozycjeDrukuListy({ zaznaczone: ids, rodzaje: wybraneWKolejnosci, pliki, sztuk, nadpisania })
  const st: StanowiskoDruku | undefined = stanowiska?.find((s) => s.id === wybraneSt) ?? stanowiska?.[0]
  // „dziś” raz na otwarcie okna (data minęła = po ostatnim dniu daty, strefa Europe/Warsaw)
  const [teraz] = useState(() => new Date())
  const zSzablonu = rodzaje.filter((r) => r.zSzablonu).map((r) => r.id)
  // przy rodzaju: daty etykiet zaznaczonych produktów, które mają plik tego rodzaju
  const datyRodzajow = new Map(podsumowanieDat(zSzablonu.flatMap((kindId) => ids.filter((id) => pliki[id]?.includes(kindId)).map((productId) => ({ productId, kindId }))), daty, zSzablonu, teraz).map((d) => [d.kindId, d]))
  // ostrzeżenia tylko z planu druku (wybrane rodzaje, produkty z plikiem)
  const ostrzezeniaDat = plan.ok ? podsumowanieDat(plan.pozycje, daty, zSzablonu, teraz).filter(ostrzezenieDat) : []
  // nieaktualne etykiety z szablonu w planie druku (SKU bez powtórzeń); ostrzeżenie, druku nie blokuje
  const nieaktualneWPlanie = plan.ok ? [...new Set(plan.pozycje.filter((p) => nieaktualne[p.productId]?.includes(p.kindId)).map((p) => p.productId))] : []
  const tytul = `Drukuj pliki (${odmiana(produkty.length, 'produkt', 'produkty', 'produktów')})`

  const przelaczRodzaj = (id: string, on: boolean) => {
    const nowe = on ? [...wybraneRodzaje, id] : wybraneRodzaje.filter((x) => x !== id)
    setWybraneRodzaje(nowe)
    // domyślna liczba sztuk idzie za pierwszym zaznaczonym rodzajem, dopóki użytkownik jej nie zmienił
    const pierwszy = rodzaje.find((r) => nowe.includes(r.id))
    if (!sztukRecznie && pierwszy) setSztuk(String(pierwszy.domyslnieSztuk))
  }

  const opisProduktu = (id: string) => {
    const p = poId.get(id)
    return p ? `${p.sku} ${p.nazwa}` : id
  }

  /** Wysyła paczki i pokazuje wynik (dołożony do poprzedniego przy „Ponów niewysłane”). */
  const wyslij = async (paczki: PaczkaDruku[], stanowisko: { id: string; name: string }, bezPliku: Raport['bezPliku'], poprzedni: WynikWysylki | null) => {
    if (wTrakcie.current) return
    wTrakcie.current = true
    setTrwa(true)
    let wynik: WynikWysylki
    try {
      const teraz = await wyslijPaczki(paczki, wyslijPaczkeDo(stanowisko.id), losowyKlucz)
      wynik = poprzedni ? polaczWyniki(poprzedni, teraz) : teraz
    } finally {
      wTrakcie.current = false
      setTrwa(false)
    }
    const sztuk = wynik.zlecone.reduce((s, p) => s + p.kopie, 0)
    // jedno zlecenie śledzimy jak na karcie produktu (nazwa produktu z tej pozycji)
    const jedno = wynik.zlecone.length === 1 ? wynik.zlecone[0]! : null
    if (jedno?.jobId && !poprzedni) sledz(jedno.jobId, opisProduktu(jedno.productId))
    if (!wynik.bledy.length && !wynik.niepotwierdzone.length && !bezPliku.length) {
      toast.info(
        `Zlecono ${odmiana(wynik.zlecone.length, 'plik', 'pliki', 'plików')} (${sztuk} szt.) na stanowisko ${stanowisko.name}.${wynik.zlecone.length > 1 ? ' Kłopot z drukarką zobaczysz w stanie drukarek na ekranie Pakowanie.' : ''}`,
      )
      onZamknij()
      return
    }
    setRaport({ wynik, stanowisko: stanowisko.name, stanowiskoId: stanowisko.id, bezPliku })
  }

  const drukuj = () => {
    if (wTrakcie.current || !plan.ok || !st) return
    void wyslij(paczkiZKluczami(st.id, plan.paczki, kluczePaczek.current, losowyKlucz), st, plan.bezPliku, null)
  }

  const ponowNiewyslane = () => {
    if (!raport || !raport.wynik.niepotwierdzone.length) return
    void wyslij(raport.wynik.niepotwierdzone, { id: raport.stanowiskoId, name: raport.stanowisko }, raport.bezPliku, raport.wynik)
  }

  const listaBezPliku = (lista: { productId: string; rodzaje: string[] }[]) => {
    const pokaz = lista.slice(0, MAKS_NA_LISCIE).map((b) => {
      const p = poId.get(b.productId)
      const czesc = b.rodzaje.length < wybraneWKolejnosci.length ? ` (${b.rodzaje.map((k) => nazwaRodzaju.get(k) ?? k).join(', ')})` : ''
      return `${p?.sku ?? b.productId}${czesc}`
    })
    return `${pokaz.join(', ')}${lista.length > MAKS_NA_LISCIE ? ` i ${lista.length - MAKS_NA_LISCIE} innych` : ''}`
  }

  const opisDaty = (d: DatyRodzaju) =>
    d.grupy.map((g) => `${g.data ?? 'bez daty'} (${odmiana(g.produktow, 'produkt', 'produkty', 'produktów')})`).join(', ')
  const listaMinionych = (d: DatyRodzaju) =>
    `${d.minione
      .slice(0, MAKS_NA_LISCIE)
      .map((id) => poId.get(id)?.sku ?? id)
      .join(', ')}${d.minione.length > MAKS_NA_LISCIE ? ` i ${d.minione.length - MAKS_NA_LISCIE} innych` : ''}`

  const brakStanowisk = stanowiska !== null && stanowiska.length === 0
  return (
    <Modal
      otwarty
      onZamknij={() => {
        if (!wTrakcie.current) onZamknij()
      }}
      tytul={tytul}
      stopka={
        raport ? (
          <>
            <Przycisk wariant={raport.wynik.niepotwierdzone.length ? 'cichy' : 'glowny'} onClick={onZamknij} disabled={trwa} {...(raport.wynik.niepotwierdzone.length ? {} : { 'data-fokus': '' })}>
              Zamknij
            </Przycisk>
            {raport.wynik.niepotwierdzone.length > 0 && (
              <Przycisk wariant="glowny" onClick={ponowNiewyslane} ladowanie={trwa} data-fokus="" data-ponow-niewyslane="">
                {trwa ? 'Wysyłanie…' : 'Ponów niewysłane'}
              </Przycisk>
            )}
          </>
        ) : (
          <>
            <Przycisk wariant="cichy" onClick={onZamknij} disabled={trwa}>
              Anuluj
            </Przycisk>
            <Przycisk
              wariant="glowny"
              onClick={drukuj}
              ladowanie={trwa}
              powodWylaczenia={brakStanowisk ? 'brak stanowiska druku w firmie' : stanowiska === null ? 'wczytuję stanowiska druku' : !plan.ok ? plan.blad : undefined}
            >
              {trwa ? 'Wysyłanie…' : 'Drukuj'}
            </Przycisk>
          </>
        )
      }
    >
      {raport ? (
        <div role="status" data-raport-druku="" style={{ display: 'grid', gap: 'var(--odstep-3)' }}>
          {(raport.wynik.zlecone.length > 0 || !raport.wynik.niepotwierdzone.length) && (
            <p>
              <b>
                Zlecono {odmiana(raport.wynik.zlecone.length, 'plik', 'pliki', 'plików')} ({raport.wynik.zlecone.reduce((s, p) => s + p.kopie, 0)} szt.) na stanowisko {raport.stanowisko}.
              </b>
            </p>
          )}
          {raport.wynik.niepotwierdzone.length > 0 && (
            <p className="small" style={{ color: 'var(--red-ink)', margin: 0 }} data-niepotwierdzone="">
              <b>Nie udało się potwierdzić wysłania {odmiana(raport.wynik.niepotwierdzone.reduce((s, p) => s + p.pozycje.length, 0), 'pliku', 'plików', 'plików')}.</b> {MSG_NIEPOTWIERDZONE}
            </p>
          )}
          {raport.wynik.bledy.length > 0 && (
            <div>
              <p className="small" style={{ marginBottom: 4 }}>
                Nie zlecono ({raport.wynik.bledy.length}):
              </p>
              <ul className="small" style={{ margin: 0, paddingLeft: 18, overflowWrap: 'anywhere' }}>
                {raport.wynik.bledy.map((b) => (
                  <li key={`${b.productId}|${b.kindId}`}>
                    {opisProduktu(b.productId)}, {nazwaRodzaju.get(b.kindId) ?? 'plik'}: {b.powod}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {raport.bezPliku.length > 0 && (
            <p className="small" style={{ color: 'var(--amber-ink)', overflowWrap: 'anywhere' }}>
              Bez pliku, nie drukowano: {listaBezPliku(raport.bezPliku)}. Plik wgrasz na karcie produktu w sekcji „Pliki do druku”.
            </p>
          )}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 'var(--odstep-3)' }}>
          <fieldset className="ui-pole ui-radio">
            <legend>Co drukować</legend>
            {rodzaje.map((r) => {
              const ma = ileZPlikiem(ids, pliki, r.id)
              const d = datyRodzajow.get(r.id)
              return (
                <label key={r.id} className="ui-radio-opcja">
                  <input type="checkbox" checked={wybraneRodzaje.includes(r.id)} onChange={(e) => przelaczRodzaj(r.id, e.target.checked)} disabled={trwa} />
                  <span>
                    {r.nazwa}
                    <span className="ui-pomoc">
                      {ma} z {produkty.length} ma plik
                      {d?.wspolna ? ` · data na etykiecie: ${d.wspolna}` : d && d.grupy.length > 1 ? ' · różne daty na etykietach' : ''}
                    </span>
                  </span>
                </label>
              )
            })}
          </fieldset>

          <PoleLiczbowe
            id="pd-lista-szt"
            etykieta="Sztuk na produkt"
            inputMode="numeric"
            min={1}
            max={500}
            step={1}
            value={sztuk}
            disabled={trwa}
            onChange={(e) => {
              setSztuk(e.target.value)
              setSztukRecznie(true)
            }}
            pomoc="Tyle sztuk każdego wybranego pliku. Inną liczbę przy produkcie ustawisz niżej."
          />

          <Zaawansowane tytul="Zmień przy produktach">
            <p className="small muted" style={{ margin: 0 }}>
              Puste pole = wspólna liczba. Żeby pominąć produkt, odznacz go na liście.
            </p>
            {produkty.map((p) => {
              const idPola = `pd-lista-szt-${p.id}`
              return (
                <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 'var(--odstep-2)', minWidth: 0 }}>
                  <label htmlFor={idPola} className="small" style={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>
                    <span className="mono">{p.sku}</span> {p.nazwa}
                  </label>
                  <input
                    className="input"
                    id={idPola}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={500}
                    step={1}
                    placeholder={sztuk}
                    value={nadpisania[p.id] ?? ''}
                    disabled={trwa}
                    onChange={(e) => setNadpisania((n) => ({ ...n, [p.id]: e.target.value }))}
                    style={{ width: 80, minHeight: 36, flex: 'none' }}
                    aria-label={`Sztuk: ${p.sku}`}
                  />
                </div>
              )
            })}
          </Zaawansowane>

          {stanowiska === null ? (
            <p className="small muted">Wczytuję stanowiska druku…</p>
          ) : brakStanowisk ? (
            <p className="small">Druk: brak stanowiska druku w firmie.</p>
          ) : stanowiska.length > 1 ? (
            <Pole id="pd-lista-st" etykieta="Stanowisko druku">
              <select className="input" id="pd-lista-st" value={st?.id} onChange={(e) => wybierzSt(e.target.value)} disabled={trwa}>
                {stanowiska.map((s) => (
                  <option key={s.id} value={s.id}>
                    {opisStanowiskaDoWyboru(s)}
                  </option>
                ))}
              </select>
            </Pole>
          ) : (
            <p className="small">Stanowisko druku: {st?.name}</p>
          )}

          <div role="status" data-podsumowanie-druku="">
            {plan.ok ? (
              <>
                <p style={{ margin: 0 }}>
                  <b>
                    Do druku: {odmiana(plan.pozycje.length, 'plik', 'pliki', 'plików')}, razem {plan.sztukRazem} szt.
                  </b>
                </p>
                {plan.bezPliku.length > 0 && (
                  <p className="small" style={{ color: 'var(--amber-ink)', margin: '4px 0 0', overflowWrap: 'anywhere' }}>
                    Bez pliku, nie zostaną wydrukowane: {listaBezPliku(plan.bezPliku)}.
                  </p>
                )}
                {ostrzezeniaDat.map((d) => (
                  <div key={d.kindId} className="small" style={{ color: 'var(--amber-ink)', margin: '4px 0 0', overflowWrap: 'anywhere' }} data-ostrzezenie-dat={d.kindId}>
                    {d.grupy.length > 1 && (
                      <p style={{ margin: 0 }} data-rozne-daty="">
                        <b>{nazwaRodzaju.get(d.kindId)}: różne daty na etykietach:</b> {opisDaty(d)}.
                      </p>
                    )}
                    {d.minione.length > 0 && (
                      <p style={{ margin: 0 }} data-data-minela="">
                        <b>
                          {nazwaRodzaju.get(d.kindId)}: data na etykiecie minęła ({odmiana(d.minione.length, 'produkt', 'produkty', 'produktów')}):
                        </b>{' '}
                        {listaMinionych(d)}.
                      </p>
                    )}
                    <p style={{ margin: 0 }}>
                      Możesz drukować mimo to.
                      {mozeGenerowac ? ' Nową datę ustawisz przyciskiem „Etykiety z szablonu” nad listą produktów.' : ' Nową etykietę wygeneruje osoba, która dodaje produkty.'}
                    </p>
                  </div>
                ))}
                {nieaktualneWPlanie.length > 0 && (
                  <div className="small" style={{ color: 'var(--amber-ink)', margin: '4px 0 0', overflowWrap: 'anywhere' }} data-nieaktualne="">
                    <p style={{ margin: 0 }}>
                      <b>Skład albo szablon zmienił się po wygenerowaniu etykiety ({odmiana(nieaktualneWPlanie.length, 'produkt', 'produkty', 'produktów')}):</b>{' '}
                      {nieaktualneWPlanie
                        .slice(0, MAKS_NA_LISCIE)
                        .map((id) => poId.get(id)?.sku ?? id)
                        .join(', ')}
                      {nieaktualneWPlanie.length > MAKS_NA_LISCIE ? ` i ${nieaktualneWPlanie.length - MAKS_NA_LISCIE} innych` : ''}.
                    </p>
                    <p style={{ margin: 0 }}>
                      Możesz drukować mimo to (wydrukuje się poprzednia treść).
                      {mozeGenerowac ? ' Aktualną etykietę wygenerujesz przyciskiem „Etykiety z szablonu” (zakres „Tylko nieaktualne”).' : ''}
                    </p>
                  </div>
                )}
              </>
            ) : (
              <p className="small" style={{ color: 'var(--amber-ink)', margin: 0 }}>
                {plan.blad}
                {plan.productId ? ` (${opisProduktu(plan.productId)})` : ''}
              </p>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
