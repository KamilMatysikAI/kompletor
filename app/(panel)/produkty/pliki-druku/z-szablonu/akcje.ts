"use server";
// Produkty → Pliki do druku → „Etykiety z szablonu”: dwie akcje wołane po kolei przez formularz ekranu.
// (a) `ustalZakresSzablonu`: sprawdza rodzaj, datę (w formacie rodzaju) i partię, zwraca listę produktów zakresu
//     (wszystkie z plikiem tego rodzaju / zaznaczone na liście / wklejone SKU) i nieznane SKU do raportu;
// (b) `generujPaczkeSzablonu`: jedna paczka (formularz wysyła po 50) przez `generujZSzablonu`, wynik jako wiersze raportu.
// Każda akcja sama sprawdza uprawnienie `produkty.dodawanie` i działa na kliencie bazy firmy z sesji (RLS): produkt
// Bez sesji akcja ODDAJE odmowę `MSG_SESJA` (bez przekierowania na logowanie: raport i wklejone SKU zostają na ekranie).
// innej firmy jest niewidoczny („Nie ma takiego produktu.”). Ponowienie jest bezpieczne: nowy plik zastępuje
// poprzedni, a poprzedni idzie do archiwum.
import { revalidatePath } from "next/cache";
import { requirePermissionAkcji } from "@/lib/panel/kontekst";
import {
  MAX_PARTIA,
  MSG_BRAK_PRODUKTU,
  MSG_BRAK_RODZAJU,
} from "@/lib/produkty/pliki-druku";
import {
  MAX_PRODUKTOW_SZABLONU,
  MSG_DATA_MINELA,
  MSG_NIE_SZABLON,
  MSG_PUSTA_LISTA,
  MSG_ZA_DUZO,
  MSG_ZLA_DATA,
  MSG_ZLA_PARTIA,
  MSG_ZLY_MIESIAC,
  generujZSzablonu,
  nieaktualneWRodzaju,
  produktyZPlikiem,
  sprawdzDateEtykiety,
  sprawdzObrazyRodzaju,
} from "@/lib/produkty/pliki-druku-szablon";
import {
  MAX_WKLEJONYCH_SKU,
  MAX_ZAZNACZONYCH,
  MSG_SESJA,
  MSG_ZASTAPIONO_RECZNY,
  MSG_ZA_DUZO_SKU,
  WZOR_ID,
  dopasujSku,
  rozbierzSku,
  type ProduktZakresu,
  type WierszRaportu,
} from "@/lib/produkty/pliki-druku-szablon-hurt";

type Pole = "rodzaj" | "data" | "partia" | "zakres";
/** `sesja`: brak ważnej sesji (formularz pokazuje odnośnik do logowania w nowej karcie, nie odświeża strony) */
export type Odmowa = {
  ok: false;
  message: string;
  pole: Pole | null;
  sesja?: true;
};
const BEZ_SESJI: Odmowa = { ok: false, message: MSG_SESJA, pole: null, sesja: true };

export type WynikZakresu =
  | {
      ok: true;
      produkty: ProduktZakresu[];
      nieznane: { sku: string; powod: string }[];
      /** zakres „wszystkie” z „Pomiń produkty z własnym PDF”: produkty z plikiem wgranym ręcznie (do raportu) */
      pominieteReczne: ProduktZakresu[];
      data: string;
      ostrzezenie: boolean;
    }
  | Odmowa;

export type WynikPaczki = { ok: true; wiersze: WierszRaportu[] } | Odmowa;

export interface ZakresWejscie {
  rodzaj: string;
  zakres: "wszystkie" | "nieaktualne" | "zaznaczone" | "sku";
  /** przy zakresie „wszystkie”: pomiń produkty, których plik tego rodzaju wgrano ręcznie (S4 przeglądu r1) */
  pominReczne?: boolean;
  ids?: string[];
  sku?: string;
  data: string;
  partia?: string | null;
}

const BLEDY_DATY = new Set([MSG_ZLA_DATA, MSG_ZLY_MIESIAC, MSG_DATA_MINELA]);

function odmowa(message: string): Odmowa {
  const pole: Pole | null = BLEDY_DATY.has(message)
    ? "data"
    : message === MSG_ZLA_PARTIA
      ? "partia"
      : message === MSG_PUSTA_LISTA || message === MSG_ZA_DUZO
        ? "zakres"
        : null;
  return { ok: false, message, pole };
}

const tekst = (v: unknown) => (typeof v === "string" ? v : "");

/** (a) Lista produktów zakresu (posortowana: wszystkie po SKU, zaznaczone i wklejone w podanej kolejności) i nieznane SKU. */
export async function ustalZakresSzablonu(
  we: ZakresWejscie,
): Promise<WynikZakresu> {
  const ctx = await requirePermissionAkcji("produkty.dodawanie");
  if (!ctx) return BEZ_SESJI;
  const kindId = tekst(we?.rodzaj);
  if (!WZOR_ID.test(kindId))
    return { ok: false, message: MSG_BRAK_RODZAJU, pole: "rodzaj" };
  const rodzaj = await ctx.db.printFileKind.findFirst({
    where: { id: kindId, archivedAt: null },
    select: {
      id: true,
      name: true,
      source: true,
      templateDateFormat: true,
      templateShowBatch: true,
      templateLook: true,
      templateLogoKey: true,
      templateLogoHash: true,
      templateBackgroundKey: true,
      templateBackgroundHash: true,
    },
  });
  if (!rodzaj) return { ok: false, message: MSG_BRAK_RODZAJU, pole: "rodzaj" };
  if (rodzaj.source !== "SZABLON")
    return { ok: false, message: MSG_NIE_SZABLON, pole: "rodzaj" };
  // logo albo tło rodzaju kolorowego zniknęło albo jest uszkodzone: jedna odmowa, zanim ruszy pierwsza paczka
  // (inaczej raport miałby wiersz „nie wygenerowano” przy każdym produkcie zakresu)
  const obrazy = await sprawdzObrazyRodzaju(ctx.db, rodzaj);
  if (!obrazy.ok) return odmowa(obrazy.message);
  const data = sprawdzDateEtykiety(
    tekst(we.data),
    new Date(),
    rodzaj.templateDateFormat,
  );
  if (!data.ok) return odmowa(data.message);
  if (
    rodzaj.templateShowBatch &&
    tekst(we.partia).replace(/\s+/g, " ").trim().length > MAX_PARTIA
  )
    return odmowa(MSG_ZLA_PARTIA);

  const nieznane: { sku: string; powod: string }[] = [];
  const pominieteReczne: ProduktZakresu[] = [];
  let produkty: ProduktZakresu[];
  const wczytaj = async (ids: string[]) =>
    new Map(
      (
        await ctx.db.product.findMany({
          where: { id: { in: ids } },
          select: { id: true, sku: true, title: true },
        })
      ).map((p) => [p.id, { id: p.id, sku: p.sku, nazwa: p.title }]),
    );
  if (we.zakres === "wszystkie") {
    const ids = await produktyZPlikiem(ctx.db, kindId);
    const mapa = await wczytaj(ids);
    const reczne = we.pominReczne
      ? await recznieWgrane(ctx.db, kindId, ids)
      : new Set<string>();
    produkty = [];
    for (const id of ids) {
      const p = mapa.get(id);
      if (!p) continue;
      (reczne.has(id) ? pominieteReczne : produkty).push(p);
    }
  } else if (we.zakres === "nieaktualne") {
    const ids = await nieaktualneWRodzaju(ctx.db, kindId);
    const mapa = await wczytaj(ids);
    produkty = ids.flatMap((id) => mapa.get(id) ?? []);
  } else if (we.zakres === "zaznaczone") {
    const ids = [
      ...new Set(
        (Array.isArray(we.ids) ? we.ids : []).filter(
          (x) => typeof x === "string" && WZOR_ID.test(x),
        ),
      ),
    ];
    if (ids.length > MAX_ZAZNACZONYCH) return odmowa(MSG_ZA_DUZO);
    const mapa = await wczytaj(ids);
    produkty = [];
    for (const id of ids) {
      const p = mapa.get(id);
      if (p) produkty.push(p);
      else nieznane.push({ sku: id, powod: MSG_BRAK_PRODUKTU });
    }
  } else if (we.zakres === "sku") {
    const lista = rozbierzSku(tekst(we.sku));
    if (lista.length > MAX_WKLEJONYCH_SKU)
      return { ok: false, message: MSG_ZA_DUZO_SKU, pole: "zakres" };
    const znalezione = lista.length
      ? await ctx.db.product.findMany({
          where: { sku: { in: lista, mode: "insensitive" } },
          select: { id: true, sku: true, title: true },
        })
      : [];
    const d = dopasujSku(
      lista,
      znalezione.map((p) => ({ id: p.id, sku: p.sku, nazwa: p.title })),
    );
    produkty = d.produkty;
    nieznane.push(...d.nieznane);
  } else return odmowa(MSG_PUSTA_LISTA);

  if (!produkty.length && !nieznane.length && !pominieteReczne.length)
    return odmowa(MSG_PUSTA_LISTA);
  return {
    ok: true,
    produkty,
    nieznane,
    pominieteReczne,
    data: data.tekst,
    ostrzezenie: data.ostrzezenie,
  };
}

/** Produkty z listy, których aktywny plik rodzaju wgrano ręcznie (nie z szablonu); jedno zapytanie. */
async function recznieWgrane(
  db: NonNullable<Awaited<ReturnType<typeof requirePermissionAkcji>>>["db"],
  kindId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const pliki = await db.productPrintFile.findMany({
    where: { kindId, active: true, generated: false, productId: { in: [...ids] } },
    select: { productId: true },
  });
  return new Set(pliki.map((f) => f.productId));
}

/** (b) Jedna paczka: generuje i przypina etykiety, wynik jako wiersze raportu (przycięty tekst oznaczony). */
export async function generujPaczkeSzablonu(we: {
  rodzaj: string;
  productIds: string[];
  data: string;
  partia?: string | null;
}): Promise<WynikPaczki> {
  const ctx = await requirePermissionAkcji("produkty.dodawanie");
  if (!ctx) return BEZ_SESJI;
  const kindId = tekst(we?.rodzaj);
  if (!WZOR_ID.test(kindId))
    return { ok: false, message: MSG_BRAK_RODZAJU, pole: "rodzaj" };
  const ids = Array.isArray(we.productIds)
    ? we.productIds.filter((x) => typeof x === "string" && WZOR_ID.test(x))
    : [];
  if (ids.length > MAX_PRODUKTOW_SZABLONU) return odmowa(MSG_ZA_DUZO);
  // S4: które produkty miały plik wgrany ręcznie PRZED podmianą (raport mówi, że go zastąpiono); jedno zapytanie
  const reczne = await recznieWgrane(ctx.db, kindId, ids);
  const r = await generujZSzablonu(ctx.db, {
    kindId,
    zakres: { productIds: ids },
    data: tekst(we.data),
    partia: tekst(we.partia) || null,
    actorId: ctx.user.id,
  });
  if (!r.ok)
    return r.message === MSG_BRAK_RODZAJU || r.message === MSG_NIE_SZABLON
      ? { ok: false, message: r.message, pole: "rodzaj" }
      : odmowa(r.message);
  const wiersze: WierszRaportu[] = r.wyniki.map((w) => {
    const baza = {
      productId: w.productId,
      sku: w.sku ?? w.productId,
      nazwa: w.title ?? "",
    };
    if (w.status === "wygenerowano")
      return {
        ...baza,
        status: "wygenerowano",
        opis: reczne.has(w.productId)
          ? MSG_ZASTAPIONO_RECZNY
          : w.zarchiwizowany
            ? "poprzedni plik w archiwum"
            : "",
        ...(w.ostrzezenia.length ? { ostrzezenia: w.ostrzezenia } : {}),
      };
    // S1: każdy wynik bez nowego pliku mówi, co dalej się drukuje (stara data albo plik wgrany ręcznie)
    const poprzedniPlik = w.poprzedniPlik
      ? { data: w.poprzedniPlik.data, wgranyRecznie: w.poprzedniPlik.wgranyRecznie }
      : null;
    if (w.status === "pominieto")
      return {
        ...baza,
        productId: w.sku ? w.productId : null,
        status: "pominieto",
        opis: w.powod,
        ...(w.sku ? { poprzedniPlik } : {}),
      };
    return {
      ...baza,
      status: "blad",
      opis: w.message,
      poprzedniPlik,
      ...(w.rodzaj === "przycieto" ? { przycieto: true } : {}),
      ...(w.rodzaj === "znak" ? { znakBezGlifu: true } : {}),
    };
  });
  for (const w of r.wyniki)
    if (w.status === "wygenerowano") revalidatePath(`/produkty/${w.productId}`);
  return { ok: true, wiersze };
}
