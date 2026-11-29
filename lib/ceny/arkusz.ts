// Arkusz XLSX raportu „Ceny w kanałach”: te same wiersze co ekran (lib/ceny/raport.ts), bez danych klientów.
import type { Arkusz } from '../arkusz/xlsx'
import { STATUS_OPIS } from './cena'
import type { RaportCen } from './raport'

const zl = (gr: number | null) => (gr === null ? null : gr / 100)

export function arkuszCen(r: RaportCen): Arkusz[] {
  return [
    {
      nazwa: 'Ceny w kanałach',
      kolumny: [
        { naglowek: 'Konto', typ: 'tekst', szerokosc: 24 },
        { naglowek: 'Oferta', typ: 'tekst', szerokosc: 18 },
        { naglowek: 'SKU', typ: 'tekst', szerokosc: 16 },
        { naglowek: 'Produkt', typ: 'tekst', szerokosc: 40 },
        { naglowek: 'Cena w kanale', typ: 'kwota' },
        { naglowek: 'Waluta w kanale', typ: 'tekst', szerokosc: 10 },
        { naglowek: 'Odczyt z kanału', typ: 'data' },
        { naglowek: 'Cena wg Kompletora', typ: 'kwota' },
        { naglowek: 'Różnica', typ: 'kwota' },
        { naglowek: 'Różnica %', typ: 'procent' },
        { naglowek: 'Skąd cena', typ: 'tekst', szerokosc: 26 },
        { naglowek: 'Cena odświeżona', typ: 'data' },
        { naglowek: 'Cena zmieniona', typ: 'data' },
        { naglowek: 'Status', typ: 'tekst', szerokosc: 20 },
        { naglowek: 'Promocja w kanale', typ: 'kwota' },
        { naglowek: 'Promocja do', typ: 'data' },
      ],
      wiersze: r.wiersze.map((w) => [
        w.kontoNazwa,
        w.externalId,
        w.sku,
        w.produkt,
        zl(w.cenaKanaluGr),
        w.walutaKanalu,
        w.kanalOdczytAt,
        zl(w.oczekiwanaGr),
        zl(w.roznicaGr),
        w.roznicaProc,
        w.zrodloOpis,
        w.cenaOdczytAt,
        w.cenaZmianaAt,
        STATUS_OPIS[w.status],
        w.promocja ? zl(w.promocjaGr) : null,
        w.promocja ? w.promocjaDo : null,
      ]),
    },
  ]
}
