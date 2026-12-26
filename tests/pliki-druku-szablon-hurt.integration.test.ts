// Produkty → Pliki do druku → „Etykiety z szablonu” (hurtowe generowanie): akcje ekranu wołane przez formularz.
// (a) ustalZakresSzablonu: wszystkie z etykietą tego rodzaju (po SKU), zaznaczone (produkt innej firmy = niedostępny),
//     wklejone SKU (bez wielkości liter; nieznane do raportu, reszta idzie dalej), zła i miniona data przy polu, rodzaj
//     nie z szablonu; (b) generujPaczkeSzablonu: przypięcie z datą, ponowienie podmienia (poprzedni do archiwum),
//     przycięty tekst = błąd i POPRZEDNI plik zostaje, produkt bez składu pominięty, produkt innej firmy pominięty;
//     brak uprawnienia w obu akcjach; widok ekranu (brak rodzajów, zaznaczone z adresu). Dane fikcyjne.
import type { PrismaClient } from "@prisma/client";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ORG_A, ORG_B, testDb, truncateAll } from "./db";

const sesja: {
  db: PrismaClient | null;
  org: string;
  uprawnienia: Set<string>;
  userId: string;
  /** wygasła sesja: akcje dostają null z requirePermissionAkcji (bez przekierowania) */
  brak: boolean;
} = {
  db: null,
  org: ORG_A,
  uprawnienia: new Set(),
  userId: "osoba-testowa",
  brak: false,
};

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {} }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`);
  },
  notFound: () => {
    throw new Error("NIE ZNALEZIONO");
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));
const kontekst = () => ({
  db: sesja.db,
  permissions: sesja.uprawnienia,
  user: { id: sesja.userId },
  organization: { organizationId: sesja.org },
});
vi.mock("@/lib/panel/kontekst", () => ({
  requireSession: async () => kontekst(),
  requirePermission: async (p: string) => {
    if (sesja.brak) throw new Error("PRZEKIEROWANIE /logowanie");
    if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`);
    return kontekst();
  },
  // jak prawdziwa: bez sesji null, z sesją dokładnie requirePermission
  requirePermissionAkcji: async (p: string) => {
    if (sesja.brak) return null;
    if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`);
    return kontekst();
  },
}));

const { ustalZakresSzablonu, generujPaczkeSzablonu } =
  await import("@/app/(panel)/produkty/pliki-druku/z-szablonu/akcje");
const { default: Strona } =
  await import("@/app/(panel)/produkty/pliki-druku/z-szablonu/page");
const { listaProduktu, zapiszRodzaje, MSG_BRAK_PRODUKTU } =
  await import("@/lib/produkty/pliki-druku");
const {
  MSG_DATA_MINELA,
  MSG_NIE_SZABLON,
  MSG_PRZYCIETO,
  MSG_ZLY_MIESIAC,
  MSG_BRAK_TEKSTU,
  msgBrakObrazu,
} = await import("@/lib/produkty/pliki-druku-szablon");
const { MSG_NIEZNANE_SKU, MSG_SESJA, MSG_ZASTAPIONO_RECZNY } =
  await import("@/lib/produkty/pliki-druku-szablon-hurt");
const { revalidatePath } = await import("next/cache");

const a = testDb();
const b = testDb({ organizationId: ORG_B });

afterAll(async () => {
  await a.$disconnect();
  await b.$disconnect();
});
beforeEach(async () => {
  await truncateAll();
  vi.stubEnv("MAGAZYN_PLIKOW", "baza");
  vi.mocked(revalidatePath).mockClear();
  Object.assign(sesja, {
    db: a,
    org: ORG_A,
    uprawnienia: new Set(["panel.podglad", "produkty.dodawanie"]),
    brak: false,
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const MIESIAC = "2099-04";
const DLUGI = `Składniki: ${"składnik długi, ".repeat(110)}koniec`.slice(
  0,
  2000,
);

let nr = 0;
async function produkt(
  db: PrismaClient,
  o: { sku?: string; labelText?: string | null } = {},
) {
  nr++;
  return db.product.create({
    data: {
      sku: o.sku ?? `HZ-${nr}`,
      kind: "STOCKED",
      unit: "SZT",
      nameAccounting: `Produkt ${nr}`,
      title: `Produkt ${nr}`,
      labelText:
        o.labelText === undefined ? "Składniki: składnik 1" : o.labelText,
      labelNetWeight: "50 g",
    },
  });
}
/** Etykieta 58 × 43 mm z datą miesięczną (małe etykiety), bez partii. */
async function rodzaj(
  db: PrismaClient,
  name = "Etykieta mała",
  o: { source?: "SZABLON" | "PLIK" } = {},
) {
  const szablon = (o.source ?? "SZABLON") === "SZABLON";
  await zapiszRodzaje(
    db,
    [
      {
        id: null,
        name,
        defaultCopies: 1,
        role: null,
        widthMm: 58,
        heightMm: 43,
        ...(szablon
          ? {
              source: "SZABLON" as const,
              templateDateFormat: "MIESIAC" as const,
            }
          : {}),
      },
    ],
    "u",
  );
  return (await db.printFileKind.findFirstOrThrow({ where: { name } })).id;
}

describe("(a) ustalenie zakresu", () => {
  it("wklejone SKU: bez wielkości liter, powtórzenia raz; nieznane i SKU innej firmy do raportu, reszta idzie dalej", async () => {
    const kindId = await rodzaj(a);
    const p1 = await produkt(a, { sku: "AB-1" });
    const p2 = await produkt(a, { sku: "AB-2" });
    await produkt(b, { sku: "OBCY-1" });
    const r = await ustalZakresSzablonu({
      rodzaj: kindId,
      zakres: "sku",
      sku: "ab-1\nNIE-MA-1; AB-2, AB-1\nOBCY-1",
      data: MIESIAC,
    });
    expect(r).toMatchObject({ ok: true, data: "04.2099", ostrzezenie: false });
    if (!r.ok) throw new Error(r.message);
    expect(r.produkty).toEqual([
      { id: p1.id, sku: "AB-1", nazwa: p1.title },
      { id: p2.id, sku: "AB-2", nazwa: p2.title },
    ]);
    expect(r.nieznane).toEqual([
      { sku: "NIE-MA-1", powod: MSG_NIEZNANE_SKU },
      { sku: "OBCY-1", powod: MSG_NIEZNANE_SKU },
    ]);
  });

  it("wszystkie z etykietą tego rodzaju: tylko produkty z aktywnym plikiem, po SKU; licznik zgodny z generowaniem", async () => {
    const kindId = await rodzaj(a);
    const z = await produkt(a, { sku: "Z-1" });
    const c = await produkt(a, { sku: "C-1" });
    await produkt(a, { sku: "BEZ-PLIKU" });
    expect(
      await generujPaczkeSzablonu({
        rodzaj: kindId,
        productIds: [z.id, c.id],
        data: MIESIAC,
      }),
    ).toMatchObject({ ok: true });
    const r = await ustalZakresSzablonu({
      rodzaj: kindId,
      zakres: "wszystkie",
      data: MIESIAC,
    });
    if (!r.ok) throw new Error(r.message);
    expect(r.produkty.map((p) => p.sku)).toEqual(["C-1", "Z-1"]);
    expect(r.nieznane).toEqual([]);
  });

  it("zaznaczone: produkt innej firmy i zły identyfikator nie przechodzą (niedostępny w raporcie)", async () => {
    const kindId = await rodzaj(a);
    const moj = await produkt(a);
    const obcy = await produkt(b);
    const r = await ustalZakresSzablonu({
      rodzaj: kindId,
      zakres: "zaznaczone",
      ids: [moj.id, obcy.id, "../x", moj.id],
      data: MIESIAC,
    });
    if (!r.ok) throw new Error(r.message);
    expect(r.produkty.map((p) => p.id)).toEqual([moj.id]);
    expect(r.nieznane).toEqual([{ sku: obcy.id, powod: MSG_BRAK_PRODUKTU }]);
  });

  it("data: miniona i w złym formacie (dzień przy rodzaju miesięcznym) = odmowa przy polu daty; rodzaj zwykły PDF = odmowa przy rodzaju; pusta lista = przy zakresie", async () => {
    const kindId = await rodzaj(a);
    await produkt(a, { sku: "AB-1" });
    expect(
      await ustalZakresSzablonu({
        rodzaj: kindId,
        zakres: "sku",
        sku: "AB-1",
        data: "2000-01",
      }),
    ).toEqual({ ok: false, message: MSG_DATA_MINELA, pole: "data" });
    expect(
      await ustalZakresSzablonu({
        rodzaj: kindId,
        zakres: "sku",
        sku: "AB-1",
        data: "2099-06-30",
      }),
    ).toEqual({ ok: false, message: MSG_ZLY_MIESIAC, pole: "data" });
    expect(
      await ustalZakresSzablonu({
        rodzaj: kindId,
        zakres: "wszystkie",
        data: MIESIAC,
      }),
    ).toMatchObject({ ok: false, pole: "zakres" });
    const plik = await rodzaj(a, "Instrukcja", { source: "PLIK" });
    expect(
      await ustalZakresSzablonu({
        rodzaj: plik,
        zakres: "sku",
        sku: "AB-1",
        data: MIESIAC,
      }),
    ).toEqual({ ok: false, message: MSG_NIE_SZABLON, pole: "rodzaj" });
  });

  it("bez `produkty.dodawanie` odmowa", async () => {
    const kindId = await rodzaj(a);
    sesja.uprawnienia = new Set(["panel.podglad"]);
    await expect(
      ustalZakresSzablonu({
        rodzaj: kindId,
        zakres: "wszystkie",
        data: MIESIAC,
      }),
    ).rejects.toThrow(/brak uprawnienia produkty.dodawanie/);
  });

  it("wygląd kolorowy z logo, którego nie ma w magazynie: jedna odmowa całości już przy zakresie, bez listy produktów", async () => {
    const kindId = await rodzaj(a);
    await produkt(a, { sku: "AB-1" });
    await produkt(a, { sku: "AB-2" });
    await a.printFileKind.update({
      where: { id: kindId },
      data: {
        templateLook: "KOLOROWY",
        templateLogoKey: `druk-szablon/${kindId}/logo-00000000-0000-4000-8000-000000000000`,
        templateLogoHash: "0".repeat(64),
      },
    });
    const r = await ustalZakresSzablonu({
      rodzaj: kindId,
      zakres: "sku",
      sku: "AB-1\nAB-2",
      data: MIESIAC,
    });
    expect(r).toEqual({
      ok: false,
      message: msgBrakObrazu("Etykieta mała", ["logo"]),
      pole: null,
    });
    expect(r.ok === false && r.message).toContain("Pliku logo rodzaju");
    // ten sam rodzaj w wyglądzie prostym nie patrzy na logo
    await a.printFileKind.update({
      where: { id: kindId },
      data: { templateLook: "PROSTY" },
    });
    expect(
      await ustalZakresSzablonu({
        rodzaj: kindId,
        zakres: "sku",
        sku: "AB-1\nAB-2",
        data: MIESIAC,
      }),
    ).toMatchObject({ ok: true });
  });
});

describe("(b) generowanie paczki", () => {
  it("przypina z datą, ponowienie podmienia (poprzedni plik w archiwum), odświeża karty wygenerowanych", async () => {
    const kindId = await rodzaj(a);
    const p = await produkt(a, { sku: "AB-1" });
    const r1 = await generujPaczkeSzablonu({
      rodzaj: kindId,
      productIds: [p.id],
      data: MIESIAC,
    });
    expect(r1).toEqual({
      ok: true,
      wiersze: [
        {
          productId: p.id,
          sku: "AB-1",
          nazwa: p.title,
          status: "wygenerowano",
          opis: "",
        },
      ],
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/produkty/${p.id}`);
    const r2 = await generujPaczkeSzablonu({
      rodzaj: kindId,
      productIds: [p.id],
      data: "2099-05",
    });
    expect(r2).toMatchObject({
      ok: true,
      wiersze: [{ status: "wygenerowano", opis: "poprzedni plik w archiwum" }],
    });
    const pliki = await listaProduktu(a, p.id, { zArchiwum: true });
    expect(pliki.filter((f) => f.active).map((f) => f.labelDate)).toEqual([
      "05.2099",
    ]);
    expect(pliki).toHaveLength(2);
  });

  it("tekst nie mieści się: wiersz „błąd” z oznaczeniem przycięcia, POPRZEDNI plik ze starą datą zostaje; inne produkty idą dalej; bez składu pominięty; produkt innej firmy pominięty", async () => {
    const kindId = await rodzaj(a);
    const ok = await produkt(a, { sku: "OK-1" });
    const dlugi = await produkt(a, { sku: "DL-1" });
    const bezSkladu = await produkt(a, { sku: "BS-1", labelText: null });
    const obcy = await produkt(b);
    const dlugiNowy = await produkt(a, { sku: "DN-1", labelText: DLUGI });
    expect(
      await generujPaczkeSzablonu({
        rodzaj: kindId,
        productIds: [dlugi.id],
        data: MIESIAC,
      }),
    ).toMatchObject({ ok: true });
    await a.product.update({
      where: { id: dlugi.id },
      data: {
        labelText: DLUGI,
        labelBrewing: "Sposób przygotowania:\n1. krok pierwszy\n2. krok drugi",
      },
    });

    const r = await generujPaczkeSzablonu({
      rodzaj: kindId,
      productIds: [ok.id, dlugi.id, bezSkladu.id, obcy.id, dlugiNowy.id],
      data: "2099-05",
    });
    if (!r.ok) throw new Error(r.message);
    expect(r.wiersze).toEqual([
      {
        productId: ok.id,
        sku: "OK-1",
        nazwa: ok.title,
        status: "wygenerowano",
        opis: "",
      },
      {
        productId: dlugi.id,
        sku: "DL-1",
        nazwa: dlugi.title,
        status: "blad",
        opis: MSG_PRZYCIETO,
        przycieto: true,
        poprzedniPlik: { data: "04.2099", wgranyRecznie: false },
      },
      {
        productId: bezSkladu.id,
        sku: "BS-1",
        nazwa: bezSkladu.title,
        status: "pominieto",
        opis: MSG_BRAK_TEKSTU,
        poprzedniPlik: null,
      },
      {
        productId: null,
        sku: obcy.id,
        nazwa: "",
        status: "pominieto",
        opis: MSG_BRAK_PRODUKTU,
      },
      // bez wcześniejszej etykiety: nic nie zostało, raport mówi to wprost
      {
        productId: dlugiNowy.id,
        sku: "DN-1",
        nazwa: dlugiNowy.title,
        status: "blad",
        opis: MSG_PRZYCIETO,
        przycieto: true,
        poprzedniPlik: null,
      },
    ]);
    const pliki = await listaProduktu(a, dlugi.id, { zArchiwum: true });
    expect(pliki).toHaveLength(1);
    expect(pliki[0]).toMatchObject({ active: true, labelDate: "04.2099" });
    expect(await b.productPrintFile.count()).toBe(0);
  });

  it("zła data przy generowaniu: odmowa przy polu daty, nic nie powstaje", async () => {
    const kindId = await rodzaj(a);
    const p = await produkt(a);
    expect(
      await generujPaczkeSzablonu({
        rodzaj: kindId,
        productIds: [p.id],
        data: "2099-06-30",
      }),
    ).toEqual({ ok: false, message: MSG_ZLY_MIESIAC, pole: "data" });
    expect(
      await generujPaczkeSzablonu({
        rodzaj: kindId,
        productIds: [p.id],
        data: "2000-01",
      }),
    ).toEqual({ ok: false, message: MSG_DATA_MINELA, pole: "data" });
    expect(await a.productPrintFile.count()).toBe(0);
  });

  it("bez `produkty.dodawanie` odmowa i nic nie powstaje", async () => {
    const kindId = await rodzaj(a);
    const p = await produkt(a);
    sesja.uprawnienia = new Set(["panel.podglad", "pakowanie.stanowisko"]);
    await expect(
      generujPaczkeSzablonu({
        rodzaj: kindId,
        productIds: [p.id],
        data: MIESIAC,
      }),
    ).rejects.toThrow(/brak uprawnienia produkty.dodawanie/);
    expect(await a.productPrintFile.count()).toBe(0);
  });
});

describe("widok ekranu", () => {
  async function html(sp: Record<string, string | string[]>) {
    const { renderToStaticMarkup } = await import("react-dom/server");
    return renderToStaticMarkup(
      await Strona({ searchParams: Promise.resolve(sp) }),
    );
  }

  it("firma bez rodzaju z szablonu: odesłanie do ustawień zamiast formularza", async () => {
    await rodzaj(a, "Instrukcja", { source: "PLIK" });
    sesja.uprawnienia = new Set([
      "panel.podglad",
      "produkty.dodawanie",
      "ustawienia",
    ]);
    const h = await html({});
    expect(h).toContain("data-bez-rodzajow");
    expect(h).toContain('href="/ustawienia/pliki-druku"');
    expect(h).not.toContain("data-z-szablonu-hurt");
  });

  it("zaznaczone z adresu (cudze i złe pominięte), licznik produktów z etykietą, pole miesiąca dla rodzaju miesięcznego", async () => {
    const kindId = await rodzaj(a);
    const p = await produkt(a, { sku: "AB-1" });
    await generujPaczkeSzablonu({
      rodzaj: kindId,
      productIds: [p.id],
      data: MIESIAC,
    });
    const obcy = await produkt(b);
    const h = await html({ rodzaj: kindId, p: [p.id, obcy.id, "../zly"] });
    expect(h).toContain("data-z-szablonu-hurt");
    expect(h).toContain(
      "Wszystkie produkty, które mają już etykietę tego rodzaju (1)",
    );
    expect(h).toContain("Zaznaczone na liście produktów (1)");
    expect(h).toContain("1 niedostępnych pominięto");
    expect(h).toContain('type="month"');
    expect(h).not.toContain(obcy.id);
  });

  it("bez `produkty.dodawanie` ekran odmawia", async () => {
    sesja.uprawnienia = new Set(["panel.podglad"]);
    await expect(html({})).rejects.toThrow(/brak uprawnienia/);
  });
});

describe("poprawki r1 (interfejs)", () => {
  /** Plik etykiety przy produkcie udaje własny PDF wgrany ręcznie (bez daty i skrótu danych). */
  async function wgranyRecznie(productId: string, kindId: string) {
    await a.productPrintFile.updateMany({
      where: { productId, kindId, active: true },
      data: {
        generated: false,
        labelDate: null,
        labelBatch: null,
        labelInputHash: null,
      },
    });
  }

  it("W1: wygasła sesja = odmowa z flagą sesji w obu akcjach (bez przekierowania), nic nie powstaje", async () => {
    const kindId = await rodzaj(a);
    const p = await produkt(a);
    sesja.brak = true;
    const z = await ustalZakresSzablonu({
      rodzaj: kindId,
      zakres: "sku",
      sku: p.sku,
      data: MIESIAC,
    });
    expect(z).toEqual({ ok: false, message: MSG_SESJA, pole: null, sesja: true });
    const g = await generujPaczkeSzablonu({
      rodzaj: kindId,
      productIds: [p.id],
      data: MIESIAC,
    });
    expect(g).toEqual({ ok: false, message: MSG_SESJA, pole: null, sesja: true });
    expect(await a.productPrintFile.count()).toBe(0);
  });

  it("S4: „wszystkie” z pominięciem własnych PDF-ów oddaje je osobno; bez pominięcia i przy SKU raport mówi o zastąpieniu pliku wgranego ręcznie", async () => {
    const kindId = await rodzaj(a);
    const zwykly = await produkt(a, { sku: "A-1" });
    const wlasny = await produkt(a, { sku: "A-2" });
    await generujPaczkeSzablonu({
      rodzaj: kindId,
      productIds: [zwykly.id, wlasny.id],
      data: MIESIAC,
    });
    await wgranyRecznie(wlasny.id, kindId);

    const pomin = await ustalZakresSzablonu({
      rodzaj: kindId,
      zakres: "wszystkie",
      pominReczne: true,
      data: MIESIAC,
    });
    if (!pomin.ok) throw new Error(pomin.message);
    expect(pomin.produkty.map((x) => x.sku)).toEqual(["A-1"]);
    expect(pomin.pominieteReczne.map((x) => x.sku)).toEqual(["A-2"]);

    const wszystkie = await ustalZakresSzablonu({
      rodzaj: kindId,
      zakres: "wszystkie",
      pominReczne: false,
      data: MIESIAC,
    });
    if (!wszystkie.ok) throw new Error(wszystkie.message);
    expect(wszystkie.produkty.map((x) => x.sku)).toEqual(["A-1", "A-2"]);
    expect(wszystkie.pominieteReczne).toEqual([]);

    const r = await generujPaczkeSzablonu({
      rodzaj: kindId,
      productIds: [zwykly.id, wlasny.id],
      data: MIESIAC,
    });
    if (!r.ok) throw new Error(r.message);
    const opis = new Map(r.wiersze.map((w) => [w.sku, w]));
    expect(opis.get("A-2")).toMatchObject({
      status: "wygenerowano",
      opis: MSG_ZASTAPIONO_RECZNY,
    });
    expect(opis.get("A-1")).toMatchObject({
      status: "wygenerowano",
      opis: "poprzedni plik w archiwum",
    });
  });

  it("„Tylko nieaktualne”: po zmianie składu zakres oddaje tylko ten produkt; ekran pokazuje liczniki nieaktualnych i wgranych ręcznie", async () => {
    const kindId = await rodzaj(a);
    const stary = await produkt(a, { sku: "N-1" });
    const swiezy = await produkt(a, { sku: "N-2" });
    const wlasny = await produkt(a, { sku: "N-3" });
    await generujPaczkeSzablonu({
      rodzaj: kindId,
      productIds: [stary.id, swiezy.id, wlasny.id],
      data: MIESIAC,
    });
    await wgranyRecznie(wlasny.id, kindId);
    await a.product.update({
      where: { id: stary.id },
      data: { labelText: "Składniki: nowy skład" },
    });
    const r = await ustalZakresSzablonu({
      rodzaj: kindId,
      zakres: "nieaktualne",
      data: MIESIAC,
    });
    if (!r.ok) throw new Error(r.message);
    expect(r.produkty.map((x) => x.sku)).toEqual(["N-1"]);

    const { renderToStaticMarkup } = await import("react-dom/server");
    const h = renderToStaticMarkup(
      await Strona({ searchParams: Promise.resolve({}) }),
    );
    expect(h).toContain("Tylko nieaktualne (1)");
    expect(h).toContain("W tym 1 z własnym plikiem PDF wgranym ręcznie.");
    expect(h).toContain("Pomiń produkty z własnym PDF (1)");
    expect(h).toMatch(/data-pomin-reczne=""[^>]*checked|checked=""[^>]*data-pomin-reczne/);
  });
});
