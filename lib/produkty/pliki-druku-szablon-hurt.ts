// Produkty → Pliki do druku → „Etykiety z szablonu” (ekran hurtowego generowania): czyste funkcje bez bazy i bez
// serwera, używane i przez akcje serwera, i przez formularz w przeglądarce. Nie importuje rysowania etykiet
// (`pliki-druku-szablon.ts` ciągnie PDF), żeby nie trafiło do paczki przeglądarki.
//
// - `rozbierzSku`: wklejona lista SKU (po jednym w wierszu albo po przecinku / średniku) → unikalne SKU w kolejności
//   wklejenia (bez rozróżniania wielkości liter, NFC),
// - `naPaczki`: podział listy produktów na paczki wysyłane po kolei (po 50),
// - `posortujRaport` i `raportTekstowy`: wiersze raportu (przycięty tekst na górze) i tekst do skopiowania.

/** Ile produktów idzie w jednej paczce (jedno wywołanie akcji generowania). */
export const PACZKA_GENEROWANIA = 50;
/** Najwięcej wklejonych SKU naraz (pole „Wybrane numery SKU”). */
export const MAX_WKLEJONYCH_SKU = 2000;
/** Najwięcej produktów zaznaczonych na liście i przekazanych w adresie. */
export const MAX_ZAZNACZONYCH = 500;
/** Identyfikator produktu i rodzaju z adresu albo formularza. */
export const WZOR_ID = /^[a-z0-9]{1,40}$/;

export const MSG_NIEZNANE_SKU = "Nie ma produktu o tym SKU.";
export const MSG_SKU_NIEJEDNOZNACZNE =
  "To SKU pasuje do kilku produktów. Wygeneruj je z karty produktu.";
export const MSG_ZA_DUZO_SKU = `Najwyżej ${MAX_WKLEJONYCH_SKU} numerów SKU naraz. Podziel listę na mniejsze części.`;
export const MSG_NIE_ZROBIONO =
  "Nie wygenerowano: generowanie przerwane. Wygeneruj ponownie (to bezpieczne).";
export const MSG_NIE_WIADOMO =
  "Nie wiadomo, czy wygenerowano (przerwane połączenie). Wygeneruj ponownie (to bezpieczne).";
/** Akcja bez ważnej sesji (W1 przeglądu r1): odmowa zamiast przekierowania, raport i wpisane SKU zostają na ekranie. */
export const MSG_SESJA =
  "Sesja wygasła. Zaloguj się ponownie w nowej karcie, wróć tutaj i wygeneruj resztę jeszcze raz (to bezpieczne).";
export const MSG_POMINIETO_RECZNY =
  "Pominięto: produkt ma własny plik PDF wgrany ręcznie (zaznaczona opcja „Pomiń produkty z własnym PDF”).";
export const MSG_ZASTAPIONO_RECZNY =
  "zastąpiono plik wgrany ręcznie (poprzedni w archiwum)";

export interface ProduktZakresu {
  id: string;
  sku: string;
  nazwa: string;
}

export type StatusWiersza =
  | "wygenerowano"
  | "pominieto"
  | "blad"
  | "nie-wiadomo"
  | "nie-zrobiono"
  | "nieznane-sku";

export interface WierszRaportu {
  /** null dla nieznanego SKU (brak karty produktu do odnośnika) */
  productId: string | null;
  sku: string;
  nazwa: string;
  status: StatusWiersza;
  /** powód pominięcia albo treść błędu; przy „wygenerowano” informacja o archiwum poprzedniego pliku */
  opis: string;
  /** tekst nie zmieścił się na etykiecie: nowy plik nie powstał, produkt zachował POPRZEDNI plik (jeśli go miał) */
  przycieto?: boolean;
  /**
   * Przy każdym wyniku innym niż „wygenerowano” (S1 przeglądu r1): aktywny plik tego rodzaju, który został i dalej się
   * drukuje (z datą na etykiecie albo bez; `wgranyRecznie` = plik nie z szablonu), null = produkt go nie ma,
   * brak pola = nie dotyczy (wygenerowano, nieznane SKU, nie wygenerowano z powodu przerwy).
   */
  poprzedniPlik?: { data: string | null; wgranyRecznie?: boolean } | null;
  /** przy „wygenerowano”: ostrzeżenia, które nie blokują (mała czcionka, słowo podzielone po literach) */
  ostrzezenia?: string[];
  /** błąd: znak, którego nie ma w czcionce (komunikat w `opis` wypisuje znak i pole) */
  znakBezGlifu?: boolean;
}

/**
 * Co dalej się drukuje u produktu bez nowego pliku: „Dalej drukuje się POPRZEDNI plik z datą 04.2027.”, „… plik wgrany
 * ręcznie.”, „… plik bez daty.”; null = produkt nie ma pliku tego rodzaju; brak pola = pusty tekst.
 */
export function opisPoprzedniego(
  w: Pick<WierszRaportu, "poprzedniPlik">,
): string {
  if (w.poprzedniPlik === undefined) return "";
  if (w.poprzedniPlik === null)
    return "Produkt nie ma jeszcze etykiety tego rodzaju.";
  if (w.poprzedniPlik.data)
    return `Dalej drukuje się POPRZEDNI plik z datą ${w.poprzedniPlik.data}.`;
  if (w.poprzedniPlik.wgranyRecznie)
    return "Dalej drukuje się POPRZEDNI plik wgrany ręcznie (bez daty).";
  return "Dalej drukuje się POPRZEDNI plik bez daty.";
}

/** Co zostało na produkcie, gdy tekst się nie zmieścił (do tabeli i raportu tekstowego). */
export function opisPrzyciecia(
  w: Pick<WierszRaportu, "poprzedniPlik">,
): string {
  if (w.poprzedniPlik === null)
    return "Produkt nie ma jeszcze etykiety tego rodzaju.";
  if (w.poprzedniPlik?.data)
    return `Produkt zachował POPRZEDNI plik ze starą datą ${w.poprzedniPlik.data}.`;
  if (w.poprzedniPlik?.wgranyRecznie)
    return "Produkt zachował POPRZEDNI plik wgrany ręcznie (bez daty), który dalej się drukuje.";
  return "Produkt zachował POPRZEDNI plik ze starą datą.";
}

const klucz = (s: string) => s.normalize("NFC").toLocaleLowerCase("pl");

/**
 * Wklejona lista SKU → unikalne SKU (pierwsze wystąpienie wygrywa, bez rozróżniania wielkości liter), w kolejności
 * wklejenia. Separatory: nowa linia, przecinek, średnik, tabulator. Puste pozycje pominięte.
 */
export function rozbierzSku(tekst: string): string[] {
  const widziane = new Set<string>();
  const out: string[] = [];
  for (const kawalek of (tekst ?? "").normalize("NFC").split(/[\r\n,;\t]+/)) {
    const sku = kawalek.trim();
    if (!sku) continue;
    const k = klucz(sku);
    if (widziane.has(k)) continue;
    widziane.add(k);
    out.push(sku);
  }
  return out;
}

/**
 * Dopasowanie wklejonych SKU do produktów (bez rozróżniania wielkości liter). Produkt wskazany dwa razy (np. „ab-1”
 * i „AB-1”) zostaje raz; SKU bez produktu albo pasujące do kilku produktów trafia do `nieznane` z powodem.
 */
export function dopasujSku(
  wklejone: readonly string[],
  produkty: readonly ProduktZakresu[],
): { produkty: ProduktZakresu[]; nieznane: { sku: string; powod: string }[] } {
  const poKluczu = new Map<string, ProduktZakresu[]>();
  for (const p of produkty) {
    const k = klucz(p.sku);
    poKluczu.set(k, [...(poKluczu.get(k) ?? []), p]);
  }
  const wybrane: ProduktZakresu[] = [];
  const juz = new Set<string>();
  const nieznane: { sku: string; powod: string }[] = [];
  for (const sku of wklejone) {
    const pasujace = poKluczu.get(klucz(sku)) ?? [];
    if (pasujace.length === 0) nieznane.push({ sku, powod: MSG_NIEZNANE_SKU });
    else if (pasujace.length > 1)
      nieznane.push({ sku, powod: MSG_SKU_NIEJEDNOZNACZNE });
    else if (!juz.has(pasujace[0]!.id)) {
      juz.add(pasujace[0]!.id);
      wybrane.push(pasujace[0]!);
    }
  }
  return { produkty: wybrane, nieznane };
}

/** Identyfikatory z adresu (`?p=…&p=…`): tylko poprawne, bez powtórzeń, najwyżej `MAX_ZAZNACZONYCH`. */
export function idZAdresu(v: string | string[] | undefined): string[] {
  const lista = v === undefined ? [] : Array.isArray(v) ? v : [v];
  return [
    ...new Set(lista.filter((x) => typeof x === "string" && WZOR_ID.test(x))),
  ].slice(0, MAX_ZAZNACZONYCH);
}

/** Podział na paczki po `rozmiar` (domyślnie 50), kolejność zachowana. */
export function naPaczki<T>(
  lista: readonly T[],
  rozmiar = PACZKA_GENEROWANIA,
): T[][] {
  const r = Math.max(1, Math.floor(rozmiar));
  const out: T[][] = [];
  for (let i = 0; i < lista.length; i += r) out.push(lista.slice(i, i + r));
  return out;
}

const KOLEJNOSC: Record<StatusWiersza, number> = {
  blad: 1,
  "nie-wiadomo": 2,
  "nie-zrobiono": 2,
  "nieznane-sku": 3,
  pominieto: 4,
  wygenerowano: 5,
};

/** Raport: najpierw przycięty tekst (zachował stary plik), potem inne błędy, nie zrobione, nieznane SKU, pominięte, wygenerowane. */
export function posortujRaport(
  wiersze: readonly WierszRaportu[],
): WierszRaportu[] {
  return wiersze
    .map((w, i) => ({ w, i }))
    .sort(
      (a, b) =>
        (a.w.przycieto ? 0 : KOLEJNOSC[a.w.status]) -
          (b.w.przycieto ? 0 : KOLEJNOSC[b.w.status]) || a.i - b.i,
    )
    .map((x) => x.w);
}

export interface Podsumowanie {
  wygenerowano: number;
  pominieto: number;
  bledy: number;
  przyciete: number;
  nieZrobiono: number;
  /** paczka przerwana zerwanym połączeniem: serwer mógł ją zapisać (S3 przeglądu r1) */
  nieWiadomo: number;
  nieznane: number;
  /** wygenerowane z ostrzeżeniem (mała czcionka, słowo podzielone po literach) */
  zUwaga: number;
}

export function podsumuj(wiersze: readonly WierszRaportu[]): Podsumowanie {
  const ile = (s: StatusWiersza) =>
    wiersze.filter((w) => w.status === s).length;
  return {
    wygenerowano: ile("wygenerowano"),
    pominieto: ile("pominieto"),
    bledy: ile("blad"),
    przyciete: wiersze.filter((w) => w.przycieto).length,
    nieZrobiono: ile("nie-zrobiono"),
    nieWiadomo: ile("nie-wiadomo"),
    nieznane: ile("nieznane-sku"),
    zUwaga: wiersze.filter(
      (w) => w.status === "wygenerowano" && w.ostrzezenia?.length,
    ).length,
  };
}

export const NAZWA_STATUSU: Record<StatusWiersza, string> = {
  wygenerowano: "wygenerowano",
  pominieto: "pominięto",
  blad: "błąd",
  "nie-wiadomo": "nie wiadomo",
  "nie-zrobiono": "nie wygenerowano",
  "nieznane-sku": "nieznane SKU",
};

const bezTab = (s: string) => s.replace(/[\t\r\n]+/g, " ").trim();

/**
 * Raport do skopiowania (wkleja się do arkusza): nagłówek z datą i podsumowaniem, potem wiersze „SKU, nazwa, wynik”
 * rozdzielone tabulatorem, w kolejności `posortujRaport`.
 */
export function raportTekstowy(
  wiersze: readonly WierszRaportu[],
  o: { rodzaj: string; data: string; partia?: string | null },
): string {
  const s = podsumuj(wiersze);
  const linie = [
    `Etykiety z szablonu: ${o.rodzaj}, data na etykiecie ${o.data}${o.partia ? `, partia ${o.partia}` : ""}`,
    `Wygenerowano: ${s.wygenerowano} · pominięto: ${s.pominieto} · błędy: ${s.bledy} (w tym tekst się nie mieści: ${s.przyciete}) · nie wiadomo: ${s.nieWiadomo} · nie wygenerowano: ${s.nieZrobiono} · nieznane SKU: ${s.nieznane}`,
    "",
    "SKU\tNazwa\tWynik",
  ];
  for (const w of posortujRaport(wiersze)) {
    const podstawa = w.przycieto
      ? `błąd: ${w.opis} ${opisPrzyciecia(w)}`
      : w.opis
        ? `${NAZWA_STATUSU[w.status]}: ${w.opis}`
        : NAZWA_STATUSU[w.status];
    // stary plik dalej się drukuje (przy przycięciu opis już to mówi); pominięty bez pliku: nic do dodania
    const poprzedni =
      !w.przycieto && w.status !== "wygenerowano" && w.poprzedniPlik
        ? ` ${opisPoprzedniego(w)}`
        : "";
    const ostrzezenia = w.ostrzezenia?.length
      ? ` Uwaga: ${w.ostrzezenia.join(" ")}`
      : "";
    linie.push(
      [bezTab(w.sku), bezTab(w.nazwa), bezTab(podstawa + poprzedni + ostrzezenia)].join("\t"),
    );
  }
  return linie.join("\n");
}
