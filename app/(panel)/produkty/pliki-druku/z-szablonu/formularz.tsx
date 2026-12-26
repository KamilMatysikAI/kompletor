"use client";
// Produkty → Pliki do druku → „Etykiety z szablonu”: rodzaj, data (dzień albo miesiąc wg rodzaju), partia, zakres
// (wszystkie z etykietą tego rodzaju / zaznaczone na liście / wklejone SKU), „Podgląd” i „Wygeneruj”.
// Wygeneruj: (a) akcja ustala listę produktów i sprawdza datę, (b) paczki po 50 idą PO KOLEI z postępem „X z Y”.
// Błąd sieci albo sesji przerywa resztę: wygenerowane zostają, raport mówi, których nie zrobiono. Ponowienie jest
// bezpieczne (nowy plik zastępuje poprzedni, poprzedni w archiwum). W trakcie pola i przyciski są zablokowane.
// Wygasła sesja NIE przenosi na logowanie (akcje oddają odmowę `sesja`): raport, wklejone SKU i komunikat zostają,
// logowanie w nowej karcie. W trakcie: ostrzeżenie przy zamykaniu karty; wyjście z ekranu przerywa kolejne paczki.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { useToast } from "@/app/ui";
import {
  MSG_NIE_WIADOMO,
  MSG_NIE_ZROBIONO,
  MSG_POMINIETO_RECZNY,
  NAZWA_STATUSU,
  naPaczki,
  opisPoprzedniego,
  opisPrzyciecia,
  podsumuj,
  posortujRaport,
  raportTekstowy,
  type ProduktZakresu,
  type WierszRaportu,
} from "@/lib/produkty/pliki-druku-szablon-hurt";
import {
  generujPaczkeSzablonu,
  ustalZakresSzablonu,
  type Odmowa,
  type ZakresWejscie,
} from "./akcje";

export interface RodzajSzablonuEkranu {
  id: string;
  nazwa: string;
  /** data na etykiecie jako miesiąc i rok (pole month) zamiast dnia */
  dataMiesiac: boolean;
  /** rodzaj pokazuje numer partii */
  partia: boolean;
  /** ile produktów ma już aktywny plik tego rodzaju */
  zPlikiem: number;
  /** w tym plików wgranych ręcznie (nie z szablonu) */
  recznie: number;
  /** ile etykiet jest nieaktualnych (skład albo szablon zmienił się po wygenerowaniu) */
  nieaktualne: number;
}

type Zakres = ZakresWejscie["zakres"];
type BledyPol = Partial<
  Record<"rodzaj" | "data" | "partia" | "zakres", string>
>;

const MSG_POLACZENIE =
  "Brak połączenia z serwerem albo sesja wygasła. Ponowne generowanie jest bezpieczne.";
/** pokaż w tabeli najwyżej tyle wierszy (pełna lista jest w raporcie do skopiowania) */
const WIERSZY_TABELI = 500;

export function GenerujEtykietyZSzablonu({
  rodzaje,
  rodzajStartowy,
  zaznaczone,
  niedostepne = 0,
}: {
  rodzaje: RodzajSzablonuEkranu[];
  rodzajStartowy?: string;
  zaznaczone: ProduktZakresu[];
  /** zaznaczone w adresie, ale niewidoczne dla firmy (usunięte albo cudze) */
  niedostepne?: number;
}) {
  const id = useId();
  const toast = useToast();
  const router = useRouter();
  const [rodzajId, setRodzajId] = useState(rodzajStartowy ?? rodzaje[0]!.id);
  const rodzaj = rodzaje.find((r) => r.id === rodzajId) ?? rodzaje[0]!;
  const [data, setData] = useState("");
  const [partia, setPartia] = useState("");
  const [zakres, setZakres] = useState<Zakres>(
    zaznaczone.length ? "zaznaczone" : rodzaj.zPlikiem ? "wszystkie" : "sku",
  );
  // S4: domyślnie nie podmieniamy własnych PDF-ów przy „wszystkie z etykietą”
  const [pominReczne, setPominReczne] = useState(true);
  const [sku, setSku] = useState("");
  const [bledy, setBledy] = useState<BledyPol>({});
  const [ostrzezenie, setOstrzezenie] = useState<string | null>(null);
  const [w, setW] = useState(false);
  const [generuje, setGeneruje] = useState(false);
  const [sesjaWygasla, setSesjaWygasla] = useState(false);
  // S2: po wyjściu z ekranu pętla nie wysyła kolejnych paczek
  const zamontowany = useRef(true);
  useEffect(() => {
    zamontowany.current = true;
    return () => {
      zamontowany.current = false;
    };
  }, []);
  useEffect(() => {
    if (!generuje) return;
    const ostrzez = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", ostrzez);
    return () => window.removeEventListener("beforeunload", ostrzez);
  }, [generuje]);
  // po wygenerowaniu wszystkich nieaktualnych zakres znika z ekranu; nigdy sam nie przechodzi na „wszystkie”
  useEffect(() => {
    if (zakres === "nieaktualne" && !rodzaj.nieaktualne) setZakres("sku");
  }, [zakres, rodzaj.nieaktualne]);
  const [postep, setPostep] = useState<{
    gotowe: number;
    wszystkie: number;
  } | null>(null);
  const [wiersze, setWiersze] = useState<WierszRaportu[] | null>(null);
  const [opisRaportu, setOpisRaportu] = useState<{
    rodzaj: string;
    data: string;
    partia: string | null;
  } | null>(null);
  const [przerwano, setPrzerwano] = useState<string | null>(null);

  const zmienRodzaj = (nowy: string) => {
    const r = rodzaje.find((x) => x.id === nowy);
    // inny format daty (dzień / miesiąc) = wpisana data nie może przejść dalej w złym formacie
    if (r && r.dataMiesiac !== rodzaj.dataMiesiac) setData("");
    if (r && !r.partia) setPartia("");
    if (
      r &&
      ((zakres === "wszystkie" && !r.zPlikiem) ||
        (zakres === "nieaktualne" && !r.nieaktualne))
    )
      setZakres(zaznaczone.length ? "zaznaczone" : "sku");
    setRodzajId(nowy);
    setBledy({});
    setOstrzezenie(null);
  };

  const wejscie = (): ZakresWejscie => ({
    rodzaj: rodzaj.id,
    zakres,
    pominReczne: zakres === "wszystkie" ? pominReczne : undefined,
    ids: zakres === "zaznaczone" ? zaznaczone.map((p) => p.id) : undefined,
    sku: zakres === "sku" ? sku : undefined,
    data,
    partia: rodzaj.partia ? partia : null,
  });

  /** Sprawdzenie przed wysłaniem: data i niepusty zakres. */
  const sprawdzLokalnie = (): boolean => {
    const b: BledyPol = {};
    if (!data)
      b.data = rodzaj.dataMiesiac
        ? "Wybierz miesiąc i rok na etykiecie."
        : "Wybierz datę na etykiecie.";
    if (zakres === "sku" && !sku.trim())
      b.zakres = "Wpisz numery SKU, po jednym w wierszu.";
    setBledy(b);
    return !Object.keys(b).length;
  };

  const pokazOdmowe = (o: Odmowa) => {
    if (o.sesja) setSesjaWygasla(true);
    if (o.pole) setBledy({ [o.pole]: o.message });
    else setPrzerwano(o.message);
  };

  const ostrzezenieDaty = (tekstDaty: string) =>
    rodzaj.dataMiesiac
      ? `Data na etykiecie ${tekstDaty} to bieżący albo następny miesiąc. Etykiety powstaną, sprawdź, czy to dobra data.`
      : `Do daty na etykiecie ${tekstDaty} zostało mniej niż 30 dni. Etykiety powstaną, sprawdź, czy to dobra data.`;

  async function podglad() {
    if (!sprawdzLokalnie()) return;
    // okno otwarte od razu (po odpowiedzi serwera przeglądarka zablokowałaby je jako wyskakujące)
    const okno = window.open("about:blank", "_blank");
    setW(true);
    setPrzerwano(null);
    setSesjaWygasla(false);
    setPostep(null);
    try {
      const z = await ustalZakresSzablonu(wejscie());
      if (!z.ok) {
        okno?.close();
        pokazOdmowe(z);
        return;
      }
      setOstrzezenie(z.ostrzezenie ? ostrzezenieDaty(z.data) : null);
      const pierwszy = z.produkty[0];
      if (!pierwszy) {
        okno?.close();
        setBledy({
          zakres: "Żaden z podanych numerów SKU nie pasuje do produktu.",
        });
        return;
      }
      const q = new URLSearchParams({
        kindId: rodzaj.id,
        productId: pierwszy.id,
        data,
      });
      if (rodzaj.partia && partia.trim()) q.set("partia", partia.trim());
      const adres = `/api/produkty/pliki-druku/podglad-szablonu?${q}`;
      if (okno) {
        okno.opener = null;
        okno.location.href = adres;
      } else window.open(adres, "_blank", "noopener");
    } catch {
      okno?.close();
      setSesjaWygasla(true);
      setPrzerwano(MSG_POLACZENIE);
    } finally {
      setW(false);
    }
  }

  async function wygeneruj(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (w || !sprawdzLokalnie()) return;
    setW(true);
    setGeneruje(true);
    setPrzerwano(null);
    setSesjaWygasla(false);
    setWiersze(null);
    setOstrzezenie(null);
    setPostep(null);
    let przerwane = false;
    const p = rodzaj.partia ? partia.replace(/\s+/g, " ").trim() || null : null;
    try {
      let z;
      try {
        z = await ustalZakresSzablonu(wejscie());
      } catch {
        setSesjaWygasla(true);
        setPrzerwano(MSG_POLACZENIE);
        return;
      }
      if (!z.ok) {
        pokazOdmowe(z);
        return;
      }
      if (!zamontowany.current) return;
      if (z.ostrzezenie) setOstrzezenie(ostrzezenieDaty(z.data));
      setOpisRaportu({ rodzaj: rodzaj.nazwa, data: z.data, partia: p });
      const zebrane: WierszRaportu[] = z.nieznane.map((n) => ({
        productId: null,
        sku: n.sku,
        nazwa: "",
        status: "nieznane-sku",
        opis: n.powod,
      }));
      for (const x of z.pominieteReczne)
        zebrane.push({
          productId: x.id,
          sku: x.sku,
          nazwa: x.nazwa,
          status: "pominieto",
          opis: MSG_POMINIETO_RECZNY,
          poprzedniPlik: { data: null, wgranyRecznie: true },
        });
      const paczki = naPaczki(z.produkty);
      let gotowe = 0;
      setPostep({ gotowe, wszystkie: z.produkty.length });
      const nieZrobione = (
        lista: ProduktZakresu[],
        opis: string,
        status: "nie-zrobiono" | "nie-wiadomo" = "nie-zrobiono",
      ): WierszRaportu[] =>
        lista.map((x) => ({
          productId: x.id,
          sku: x.sku,
          nazwa: x.nazwa,
          status,
          opis,
        }));
      for (const [i, paczka] of paczki.entries()) {
        // S2: ekran zamknięty (przejście w panelu) = koniec, bez kolejnych paczek
        if (!zamontowany.current) return;
        let r;
        try {
          r = await generujPaczkeSzablonu({
            rodzaj: rodzaj.id,
            productIds: paczka.map((x) => x.id),
            data,
            partia: p,
          });
        } catch {
          // sieć albo sesja: serwer mógł zapisać bieżącą paczkę; ponowne generowanie jest bezpieczne (podmiana)
          zebrane.push(
            ...nieZrobione(paczka, MSG_NIE_WIADOMO, "nie-wiadomo"),
            ...nieZrobione(paczki.slice(i + 1).flat(), MSG_NIE_ZROBIONO),
          );
          przerwane = true;
          setSesjaWygasla(true);
          setPrzerwano(
            `${MSG_POLACZENIE} Wygenerowane wcześniej etykiety zostały zapisane.`,
          );
          break;
        }
        if (!r.ok) {
          // odmowa przed pierwszą zapisaną paczką (np. logo albo tło rodzaju): jeden komunikat u góry, bez wiersza
          // „nie wygenerowano” przy każdym produkcie zakresu
          if (gotowe > 0)
            zebrane.push(
              ...nieZrobione(paczki.slice(i).flat(), MSG_NIE_ZROBIONO),
            );
          przerwane = true;
          if (r.sesja) setSesjaWygasla(true);
          if (r.pole) setBledy({ [r.pole]: r.message });
          setPrzerwano(
            `${r.message} ${gotowe ? "Wygenerowane wcześniej etykiety zostały zapisane." : ""}`.trim(),
          );
          break;
        }
        zebrane.push(...r.wiersze);
        gotowe += paczka.length;
        setPostep({ gotowe, wszystkie: z.produkty.length });
      }
      if (!zamontowany.current) return;
      // przerwane bez żadnego wiersza: sam komunikat, bez pustego raportu „Wygenerowano: 0”
      setWiersze(przerwane && !zebrane.length ? null : zebrane);
      // licznik „wszystkie z etykietą tego rodzaju (N)” z serwera po pierwszym generowaniu. Tylko po pełnym
      // przebiegu: bez ciasteczka sesji albo bez sieci odświeżenie przeładowuje stronę (logowanie) i gubi raport i SKU
      if (!przerwane) router.refresh();
    } finally {
      setW(false);
      setGeneruje(false);
    }
  }

  const posortowane = wiersze ? posortujRaport(wiersze) : [];
  const suma = wiersze ? podsumuj(wiersze) : null;
  // wygenerowane z ostrzeżeniem (mała czcionka, podzielone słowo) idą do widocznej tabeli razem z problemami
  const zUwaga = (x: WierszRaportu) =>
    x.status === "wygenerowano" && !!x.ostrzezenia?.length;
  const problemy = posortowane.filter(
    (x) => x.status !== "wygenerowano" || zUwaga(x),
  );
  const przyciete = posortowane.filter((x) => x.przycieto);
  const wygenerowane = posortowane.filter(
    (x) => x.status === "wygenerowano" && !zUwaga(x),
  );
  const zeStaraData = przyciete.filter((x) => x.poprzedniPlik !== null).length;
  const raport =
    wiersze && opisRaportu ? raportTekstowy(wiersze, opisRaportu) : "";

  const kopiuj = async () => {
    try {
      await navigator.clipboard.writeText(raport);
      toast.sukces("Skopiowano raport.");
    } catch {
      toast.blad(
        "Przeglądarka nie pozwoliła skopiować. Zaznacz tekst raportu i skopiuj go ręcznie.",
      );
    }
  };

  const blad = (pole: keyof BledyPol) =>
    bledy[pole]
      ? {
          "aria-invalid": true as const,
          "aria-describedby": `${id}-${pole}-blad`,
        }
      : {};
  const tekstBledu = (pole: keyof BledyPol) =>
    bledy[pole] ? (
      <p className="ui-blad" id={`${id}-${pole}-blad`} role="alert">
        {bledy[pole]}
      </p>
    ) : null;

  return (
    <>
      <form
        onSubmit={wygeneruj}
        className="stack"
        aria-label="Etykiety z szablonu"
        aria-busy={w || undefined}
        data-z-szablonu-hurt=""
      >
        <div className="np-sku">
          <div className="field">
            <label htmlFor={`${id}-rodzaj`}>Rodzaj etykiety</label>
            <select
              className="input"
              id={`${id}-rodzaj`}
              value={rodzaj.id}
              onChange={(e) => zmienRodzaj(e.target.value)}
              disabled={w}
              {...blad("rodzaj")}
            >
              {rodzaje.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.nazwa}
                </option>
              ))}
            </select>
            {tekstBledu("rodzaj")}
          </div>
          <div className="field">
            <label htmlFor={`${id}-data`}>
              {rodzaj.dataMiesiac
                ? "Data na etykiecie (miesiąc i rok)"
                : "Data na etykiecie"}
            </label>
            <input
              // inny typ pola = nowe pole (data z poprzedniego formatu nie zostaje w przeglądarce)
              key={rodzaj.dataMiesiac ? "miesiac" : "dzien"}
              className="input"
              id={`${id}-data`}
              type={rodzaj.dataMiesiac ? "month" : "date"}
              placeholder={rodzaj.dataMiesiac ? "rrrr-mm" : undefined}
              value={data}
              onChange={(e) => {
                setData(e.target.value);
                setBledy((b) => ({ ...b, data: undefined }));
                setOstrzezenie(null);
              }}
              disabled={w}
              data-pole-daty=""
              {...blad("data")}
            />
            {tekstBledu("data")}
            {ostrzezenie && !bledy.data && (
              <p
                className="small"
                role="note"
                style={{ color: "var(--amber-ink)", margin: 0 }}
                data-ostrzezenie-daty=""
              >
                {ostrzezenie}
              </p>
            )}
          </div>
          {rodzaj.partia && (
            <div className="field">
              <label htmlFor={`${id}-partia`}>Partia (opcjonalnie)</label>
              <input
                className="input"
                id={`${id}-partia`}
                value={partia}
                maxLength={40}
                onChange={(e) => setPartia(e.target.value)}
                disabled={w}
                {...blad("partia")}
              />
              {tekstBledu("partia")}
            </div>
          )}
        </div>
        {/* osobny blok: odstęp `.stack` (fieldset `.ui-radio` sam zeruje margines) */}
        <div>
          <fieldset className="ui-pole ui-radio" disabled={w} {...blad("zakres")}>
            <legend>Dla których produktów</legend>
            <label className="ui-radio-opcja">
              <input
                type="radio"
                name="zakres"
                value="wszystkie"
                checked={zakres === "wszystkie"}
                onChange={() => setZakres("wszystkie")}
                disabled={!rodzaj.zPlikiem}
              />
              <span>
                Wszystkie produkty, które mają już etykietę tego rodzaju (
                {rodzaj.zPlikiem})
                {rodzaj.recznie > 0 && (
                  <span className="ui-pomoc" data-recznie="">
                    W tym {rodzaj.recznie} z własnym plikiem PDF wgranym
                    ręcznie.
                  </span>
                )}
                {!rodzaj.zPlikiem && (
                  <span className="ui-pomoc">
                    Żaden produkt nie ma jeszcze tej etykiety. Za pierwszym razem
                    wpisz numery SKU.
                  </span>
                )}
              </span>
            </label>
            {zakres === "wszystkie" && rodzaj.recznie > 0 && (
              <label className="ui-radio-opcja" style={{ marginLeft: "1.6rem" }}>
                <input
                  type="checkbox"
                  checked={pominReczne}
                  onChange={(e) => setPominReczne(e.target.checked)}
                  data-pomin-reczne=""
                />
                <span>
                  Pomiń produkty z własnym PDF ({rodzaj.recznie})
                  {!pominReczne && (
                    <span className="ui-pomoc">
                      Ich pliki wgrane ręcznie zostaną zastąpione etykietą
                      z szablonu (poprzednie trafią do archiwum).
                    </span>
                  )}
                </span>
              </label>
            )}
            {rodzaj.nieaktualne > 0 && (
              <label className="ui-radio-opcja">
                <input
                  type="radio"
                  name="zakres"
                  value="nieaktualne"
                  checked={zakres === "nieaktualne"}
                  onChange={() => setZakres("nieaktualne")}
                />
                <span>
                  Tylko nieaktualne ({rodzaj.nieaktualne})
                  <span className="ui-pomoc">
                    Skład albo szablon zmienił się po wygenerowaniu etykiety.
                  </span>
                </span>
              </label>
            )}
            {(zaznaczone.length > 0 || niedostepne > 0) && (
              <label className="ui-radio-opcja">
                <input
                  type="radio"
                  name="zakres"
                  value="zaznaczone"
                  checked={zakres === "zaznaczone"}
                  onChange={() => setZakres("zaznaczone")}
                  disabled={!zaznaczone.length}
                />
                <span>
                  Zaznaczone na liście produktów ({zaznaczone.length})
                  <span className="ui-pomoc" style={{ overflowWrap: "anywhere" }}>
                    {zaznaczone
                      .slice(0, 5)
                      .map((p) => p.sku)
                      .join(", ")}
                    {zaznaczone.length > 5
                      ? ` i ${zaznaczone.length - 5} więcej`
                      : ""}
                    {niedostepne > 0
                      ? ` (${niedostepne} niedostępnych pominięto)`
                      : ""}
                  </span>
                </span>
              </label>
            )}
            <label className="ui-radio-opcja">
              <input
                type="radio"
                name="zakres"
                value="sku"
                checked={zakres === "sku"}
                onChange={() => setZakres("sku")}
              />
              <span>Wybrane numery SKU</span>
            </label>
            {zakres === "sku" && (
              <div className="field">
                <label htmlFor={`${id}-sku`}>
                  Numery SKU (po jednym w wierszu albo po przecinku)
                </label>
                <textarea
                  className="input mono"
                  id={`${id}-sku`}
                  rows={5}
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  placeholder={"AB-123\nAB-124"}
                />
              </div>
            )}
            {tekstBledu("zakres")}
          </fieldset>
        </div>
        <div
          style={{ display: "flex", gap: "var(--odstep-2)", flexWrap: "wrap" }}
        >
          <button
            className="btn"
            type="button"
            onClick={podglad}
            disabled={w}
            title="Próbna etykieta pierwszego produktu w nowej karcie, bez zapisu"
          >
            Podgląd
          </button>
          <button className="btn primary" type="submit" disabled={w}>
            {generuje ? "Generuję…" : "Wygeneruj"}
          </button>
        </div>
      </form>

      <div role="status" aria-live="polite" className="pr-mt" data-postep="">
        {postep && (generuje || wiersze) && (
          <p className="small" style={{ margin: 0 }}>
            Przetworzono {postep.gotowe} z {postep.wszystkie}
            {generuje ? "…" : "."}
          </p>
        )}
        {generuje && (
          <p className="small" style={{ margin: 0 }} data-nie-zamykaj="">
            <b>Nie zamykaj karty i nie przechodź na inny ekran</b>, dopóki
            generowanie trwa. Wyjście przerwie resztę.
          </p>
        )}
      </div>

      {przerwano && (
        <div className="banner red pr-mt" role="alert" data-przerwano="">
          <div>
            {przerwano}
            {sesjaWygasla && (
              <>
                {" "}
                <a
                  className="w-zdaniu"
                  href="/logowanie"
                  target="_blank"
                  rel="noopener"
                  data-logowanie=""
                >
                  Zaloguj się w nowej karcie
                </a>
                , potem wróć tutaj i kliknij „Wygeneruj” jeszcze raz.
              </>
            )}
          </div>
        </div>
      )}

      {wiersze && suma && (
        <div className="pr-mt" data-raport="">
          {przyciete.length > 0 && (
            <div className="banner red" data-przyciete="">
              <div>
                <b>
                  Tekst nie mieści się na etykiecie: {przyciete.length}{" "}
                  {przyciete.length === 1 ? "produkt" : "produktów"}. Nowa
                  etykieta nie powstała.
                </b>{" "}
                {zeStaraData > 0 && (
                  <>
                    {zeStaraData === 1
                      ? "Jeden z nich zachował"
                      : `${zeStaraData} z nich zachowało`}{" "}
                    POPRZEDNI plik ze starą datą.{" "}
                  </>
                )}
                Skróć skład albo zwiększ wymiar etykiety i wygeneruj je
                ponownie.
              </div>
            </div>
          )}
          <div
            className={
              problemy.length ? "banner amber pr-mt" : "banner leaf-soft pr-mt"
            }
          >
            <div>
              {opisRaportu && (
                <div className="small" data-raport-opis="">
                  {opisRaportu.rodzaj}, data na etykiecie {opisRaportu.data}
                  {opisRaportu.partia ? `, partia ${opisRaportu.partia}` : ""}
                </div>
              )}
              Wygenerowano: <b>{suma.wygenerowano}</b> · pominięto:{" "}
              <b>{suma.pominieto}</b> · błędy: <b>{suma.bledy}</b>
              {suma.zUwaga > 0 && (
                <>
                  {" "}
                  · z uwagą: <b>{suma.zUwaga}</b>
                </>
              )}
              {suma.nieWiadomo > 0 && (
                <>
                  {" "}
                  · nie wiadomo: <b>{suma.nieWiadomo}</b>
                </>
              )}
              {suma.nieZrobiono > 0 && (
                <>
                  {" "}
                  · nie wygenerowano: <b>{suma.nieZrobiono}</b>
                </>
              )}
              {suma.nieznane > 0 && (
                <>
                  {" "}
                  · nieznane SKU: <b>{suma.nieznane}</b>
                </>
              )}
            </div>
          </div>
          {problemy.length > 0 && <TabelaWynikow wiersze={problemy} />}
          {wygenerowane.length > 0 && (
            <details className="pr-mt">
              <summary className="small">
                Wygenerowane ({wygenerowane.length})
              </summary>
              <TabelaWynikow wiersze={wygenerowane} />
            </details>
          )}
          <div className="field pr-mt">
            <label htmlFor={`${id}-raport`}>
              Raport do skopiowania (SKU, nazwa, wynik)
            </label>
            <textarea
              className="input mono"
              id={`${id}-raport`}
              readOnly
              rows={Math.min(12, raport.split("\n").length + 1)}
              value={raport}
            />
          </div>
          <button className="btn pr-mt" type="button" onClick={kopiuj}>
            Kopiuj raport
          </button>
        </div>
      )}
    </>
  );
}

function TabelaWynikow({ wiersze }: { wiersze: WierszRaportu[] }) {
  return (
    <>
    <table className="tbl cards pr-mt">
      <thead>
        <tr>
          <th scope="col">Produkt</th>
          <th scope="col">Wynik</th>
        </tr>
      </thead>
      <tbody>
        {wiersze.slice(0, WIERSZY_TABELI).map((x, i) => (
          <tr key={`${x.productId ?? x.sku}-${i}`} data-wiersz={x.status}>
            <td data-label="Produkt" style={{ overflowWrap: "anywhere" }}>
              {x.productId ? (
                <Link href={`/produkty/${x.productId}`} target="_blank">
                  <span className="mono">{x.sku}</span>
                  {x.nazwa && <> · {x.nazwa}</>}
                </Link>
              ) : (
                <span className="mono">{x.sku}</span>
              )}
            </td>
            <td data-label="Wynik">
              <span
                className={
                  x.status === "blad" ||
                  x.status === "nie-zrobiono" ||
                  x.status === "nie-wiadomo"
                    ? "chip red"
                    : zUwagaWiersz(x)
                      ? "chip amber"
                      : "chip"
                }
              >
                {NAZWA_STATUSU[x.status]}
              </span>{" "}
              {x.opis}
              {/* przed pogrubionym dopiskiem zdanie kończy się kropką („…na etykietę. Produkt nie ma…”) */}
              {x.opis && !/[.!?]$/.test(x.opis) && (x.przycieto || (x.status !== "wygenerowano" && x.poprzedniPlik !== undefined)) ? "." : null}
              {x.przycieto ? (
                <b> {opisPrzyciecia(x)}</b>
              ) : (
                x.status !== "wygenerowano" &&
                x.poprzedniPlik !== undefined && (
                  // każdy wiersz bez nowej etykiety: co dalej się drukuje
                  <b data-poprzedni=""> {opisPoprzedniego(x)}</b>
                )
              )}
              {x.ostrzezenia?.map((o) => (
                <span key={o} className="ui-pomoc" style={{ display: "block" }} data-ostrzezenie="">
                  Uwaga: {o}
                </span>
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    {wiersze.length > WIERSZY_TABELI && (
      <p className="small muted" style={{ margin: 0 }}>
        Pokazano {WIERSZY_TABELI} z {wiersze.length}. Pełna lista jest
        w raporcie do skopiowania niżej.
      </p>
    )}
    </>
  );
}

const zUwagaWiersz = (x: WierszRaportu) =>
  x.status === "wygenerowano" && !!x.ostrzezenia?.length;
