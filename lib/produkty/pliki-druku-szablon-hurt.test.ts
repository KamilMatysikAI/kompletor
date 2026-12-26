import { describe, expect, it } from "vitest";
import {
  dopasujSku,
  idZAdresu,
  MAX_ZAZNACZONYCH,
  MSG_NIEZNANE_SKU,
  MSG_SKU_NIEJEDNOZNACZNE,
  naPaczki,
  opisPrzyciecia,
  podsumuj,
  posortujRaport,
  raportTekstowy,
  rozbierzSku,
  type WierszRaportu,
} from "./pliki-druku-szablon-hurt";

describe("rozbierzSku", () => {
  it("wiersze, przecinki, średniki i tabulatory; puste pominięte; powtórzenia bez względu na wielkość liter raz", () => {
    expect(rozbierzSku(" AB-1 \r\nab-1\n\nCD-2, EF-3;GH-4\tAB-1 ;; ")).toEqual([
      "AB-1",
      "CD-2",
      "EF-3",
      "GH-4",
    ]);
  });
  it("pusty tekst = pusta lista; NFD zamienione na NFC", () => {
    expect(rozbierzSku("")).toEqual([]);
    expect(rozbierzSku("ŻÓŁW-1".normalize("NFD"))).toEqual(["ŻÓŁW-1"]);
  });
});

describe("dopasujSku", () => {
  const produkty = [
    { id: "p1", sku: "AB-1", nazwa: "Produkt 1" },
    { id: "p2", sku: "Dwa", nazwa: "Produkt 2" },
    { id: "p3", sku: "dwa", nazwa: "Produkt 3" },
  ];
  it("dopasowanie bez wielkości liter, nieznane i niejednoznaczne do raportu z powodem, reszta idzie dalej", () => {
    const r = dopasujSku(["ab-1", "XX-9", "DWA", "AB-1"], produkty);
    expect(r.produkty.map((p) => p.id)).toEqual(["p1"]);
    expect(r.nieznane).toEqual([
      { sku: "XX-9", powod: MSG_NIEZNANE_SKU },
      { sku: "DWA", powod: MSG_SKU_NIEJEDNOZNACZNE },
    ]);
  });
});

describe("idZAdresu", () => {
  it("pojedyncza wartość, tablica, śmieci odrzucone, duplikaty usunięte, limit", () => {
    expect(idZAdresu(undefined)).toEqual([]);
    expect(idZAdresu("abc1")).toEqual(["abc1"]);
    expect(
      idZAdresu(["abc1", "abc1", "../x", "ABC", "a".repeat(41), "z9"]),
    ).toEqual(["abc1", "z9"]);
    expect(
      idZAdresu(
        Array.from({ length: MAX_ZAZNACZONYCH + 20 }, (_, i) => `p${i}`),
      ),
    ).toHaveLength(MAX_ZAZNACZONYCH);
  });
});

describe("naPaczki", () => {
  it("po 50 z zachowaniem kolejności; pusta lista = brak paczek", () => {
    const lista = Array.from({ length: 120 }, (_, i) => i);
    const p = naPaczki(lista);
    expect(p.map((x) => x.length)).toEqual([50, 50, 20]);
    expect(p.flat()).toEqual(lista);
    expect(naPaczki([])).toEqual([]);
    expect(naPaczki([1, 2, 3], 0)).toEqual([[1], [2], [3]]);
  });
});

describe("opisPrzyciecia", () => {
  it("plik z datą, plik bez daty, brak pliku", () => {
    expect(opisPrzyciecia({ poprzedniPlik: { data: "04.2027" } })).toBe(
      "Produkt zachował POPRZEDNI plik ze starą datą 04.2027.",
    );
    expect(opisPrzyciecia({ poprzedniPlik: { data: null } })).toBe(
      "Produkt zachował POPRZEDNI plik ze starą datą.",
    );
    expect(opisPrzyciecia({ poprzedniPlik: null })).toBe(
      "Produkt nie ma jeszcze etykiety tego rodzaju.",
    );
  });
});

describe("raport", () => {
  const wiersze: WierszRaportu[] = [
    {
      productId: "p1",
      sku: "A-1",
      nazwa: "Produkt 1",
      status: "wygenerowano",
      opis: "",
    },
    {
      productId: "p2",
      sku: "A-2",
      nazwa: "Produkt 2",
      status: "pominieto",
      opis: "Uzupełnij skład / opis na etykietę",
    },
    {
      productId: "p3",
      sku: "A-3",
      nazwa: "Produkt\t3",
      status: "blad",
      opis: "Inny błąd.",
    },
    {
      productId: "p4",
      sku: "A-4",
      nazwa: "Produkt 4",
      status: "blad",
      opis: "Tekst nie mieści się na etykiecie.",
      przycieto: true,
      poprzedniPlik: { data: "04.2027" },
    },
    {
      productId: null,
      sku: "X-9",
      nazwa: "",
      status: "nieznane-sku",
      opis: "Nie ma produktu o tym SKU.",
    },
    {
      productId: "p5",
      sku: "A-5",
      nazwa: "Produkt 5",
      status: "nie-zrobiono",
      opis: "przerwane",
    },
    {
      productId: "p6",
      sku: "A-6",
      nazwa: "Produkt 6",
      status: "nie-wiadomo",
      opis: "zerwane połączenie",
    },
  ];
  it("przycięty tekst na górze, potem błędy, nie zrobione, nieznane, pominięte, wygenerowane", () => {
    expect(posortujRaport(wiersze).map((w) => w.sku)).toEqual([
      "A-4",
      "A-3",
      "A-5",
      "A-6",
      "X-9",
      "A-2",
      "A-1",
    ]);
  });
  it("podsumowanie liczy przycięte osobno (są też w błędach)", () => {
    expect(podsumuj(wiersze)).toEqual({
      wygenerowano: 1,
      pominieto: 1,
      bledy: 2,
      przyciete: 1,
      nieZrobiono: 1,
      nieWiadomo: 1,
      nieznane: 1,
      zUwaga: 0,
    });
  });
  it("tekst do skopiowania: nagłówek, kolumny SKU / nazwa / wynik rozdzielone tabulatorem, przycięty mówi o poprzednim pliku", () => {
    const t = raportTekstowy(wiersze, {
      rodzaj: "Etykieta tylna",
      data: "04.2027",
      partia: "12",
    });
    const linie = t.split("\n");
    expect(linie[0]).toBe(
      "Etykiety z szablonu: Etykieta tylna, data na etykiecie 04.2027, partia 12",
    );
    expect(linie[1]).toContain("Wygenerowano: 1");
    expect(linie[1]).toContain("nie wiadomo: 1 · nie wygenerowano: 1");
    expect(t).toContain("A-6\tProdukt 6\tnie wiadomo: zerwane połączenie");
    expect(linie[3]).toBe("SKU\tNazwa\tWynik");
    expect(linie[4]).toBe(
      "A-4\tProdukt 4\tbłąd: Tekst nie mieści się na etykiecie. Produkt zachował POPRZEDNI plik ze starą datą 04.2027.",
    );
    expect(linie[5]).toBe("A-3\tProdukt 3\tbłąd: Inny błąd.");
    expect(linie.at(-1)).toBe("A-1\tProdukt 1\twygenerowano");
    expect(
      linie.every(
        (l) => l.split("\t").length === 1 || l.split("\t").length === 3,
      ),
    ).toBe(true);
  });
});
