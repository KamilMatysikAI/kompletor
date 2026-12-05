// Faktury dla osób prywatnych poza KSeF i moment „po opłaceniu” (czyste funkcje, bez bazy): ustawienia momentu,
// zdarzenia dziennika momentu, wydruk faktury i korekty poza KSeF bez napisów o KSeF, stan na liście faktur, blokada
// zmian zamówienia po wystawieniu i komunikat o brakach danych nabywcy. Dane fikcyjne.
import { describe, expect, it, vi } from 'vitest'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { WejscieFa3 } from '../ksef/fa3/typy'
import { fakturaPozaKsef, KOD_BRAK_NABYWCY_B2C, problemNabywcyB2C, STATUS_KSEF_LABEL, STATUSY_KSEF } from '../ksef/szkice'
import { ksefBlokuje, STATUS_WYSTAWIONA_POZA_KSEF, STATUSY_KSEF_WYSTAWIONE } from '../rdzen/dokument-sprzedazy'
import { stanKsef } from './lista'
import { rysujFakture, STOPKA_POZA_KSEF } from './pdf-ksef'
import { ETYKIETA_MOMENTU, MOMENTY_WYSTAWIENIA, parseUstawieniaDokumentow, statusyMomentu, zdarzeniaMomentu } from './ustawienia'

vi.mock('server-only', () => ({}))

async function tekstPdf(pdf: Uint8Array): Promise<string> {
  const d = await getDocument({ data: new Uint8Array(pdf), useSystemFonts: false }).promise
  let t = ''
  for (let i = 1; i <= d.numPages; i++) t += (await (await d.getPage(i)).getTextContent()).items.map((x) => ('str' in x ? x.str : '')).join(' ')
  return t
}

const FAKTURA: WejscieFa3 = {
  numer: '7/12/2026',
  dataWystawienia: '2026-12-03',
  wytworzono: new Date('2026-12-03T10:00:00.000Z'),
  waluta: 'PLN',
  rodzaj: 'VAT',
  sprzedawca: { nip: '1111111111', nazwa: 'Sprzedawca Testowy sp. z o.o.', adres: { kodKraju: 'PL', linia1: 'ul. Testowa 1', linia2: '00-001 Warszawa' } },
  nabywca: { nip: null, nazwa: 'Jan Testowy', adres: { kodKraju: 'PL', linia1: 'ul. Fikcyjna 9 1', linia2: '60-001 Poznań' } },
  wiersze: [{ nazwa: 'Produkt testowy', jednostka: 'szt.', ilosc: 2, cenaBruttoGr: 1000, bruttoGr: 2000, stawka: '23' }],
  systemInfo: 'Kompletor',
}

describe('moment wystawienia „po opłaceniu”', () => {
  it('jest na liście momentów z etykietą i obejmuje statusy od przyjęcia do odbioru, bez anulowanych i wyjaśnianych', () => {
    expect(MOMENTY_WYSTAWIENIA).toContain('OPLACONE')
    expect(ETYKIETA_MOMENTU.OPLACONE).toMatch(/po opłaceniu/)
    const s = statusyMomentu('OPLACONE')
    expect(s).toEqual(['NOWE', 'DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE', 'SPAKOWANE', 'DO_WYSLANIA', 'DO_ODBIORU', 'WYSLANE', 'ODEBRANE'])
    expect(s as string[]).not.toContain('ANULOWANE')
    expect(s as string[]).not.toContain('DO_WYJASNIENIA')
    expect(s as string[]).not.toContain('REKLAMACJA')
  })

  it('zdarzenia momentu: przyjęcie i wpłata tylko przy „po opłaceniu”; pozostałe momenty bez zmian', () => {
    expect(zdarzeniaMomentu('OPLACONE')).toEqual(expect.arrayContaining(['PRZYJETE', 'OPLACONE', 'OPLACONE_PO_ANULOWANIU', 'NOWE', 'SPAKOWANE']))
    expect(zdarzeniaMomentu('SPAKOWANE')).toEqual(statusyMomentu('SPAKOWANE'))
    expect(zdarzeniaMomentu('SPAKOWANE')).not.toContain('OPLACONE')
    expect(zdarzeniaMomentu('WYSLANE')).toEqual(['WYSLANE', 'ODEBRANE'])
  })

  it('odczyt ustawień: „po opłaceniu” tylko z programem KSeF; z wFirmą albo bez programu wraca „po spakowaniu”', () => {
    expect(parseUstawieniaDokumentow({ faktury: { program: 'ksef', wystawiajPrzy: 'OPLACONE' } }).wystawiajPrzy).toBe('OPLACONE')
    expect(parseUstawieniaDokumentow({ faktury: { program: 'wfirma', wystawiajPrzy: 'OPLACONE' } }).wystawiajPrzy).toBe('SPAKOWANE')
    expect(parseUstawieniaDokumentow({ faktury: { program: 'brak', wystawiajPrzy: 'OPLACONE' } }).wystawiajPrzy).toBe('SPAKOWANE')
    // firma bez jawnego programu (dawne ustawienia) = wFirma
    expect(parseUstawieniaDokumentow({ faktury: { wystawiajPrzy: 'OPLACONE' } }).wystawiajPrzy).toBe('SPAKOWANE')
    expect(parseUstawieniaDokumentow({ faktury: { program: 'ksef', wystawiajPrzy: 'NIEZNANY' } }).wystawiajPrzy).toBe('SPAKOWANE')
  })
})

describe('faktura dla osoby prywatnej poza KSeF', () => {
  it('poza KSeF tylko osoba prywatna bez NIP-u przy wyłączonym „konsumenci do KSeF”', () => {
    expect(fakturaPozaKsef({ wantInvoiceNip: false }, false, null)).toBe(true)
    expect(fakturaPozaKsef({ wantInvoiceNip: false }, false, { nip: null, nazwa: 'Jan Testowy' })).toBe(true)
    expect(fakturaPozaKsef({ wantInvoiceNip: false }, true, null)).toBe(false)
    expect(fakturaPozaKsef({ wantInvoiceNip: true }, false, null)).toBe(false)
    // NIP w danych do faktury bez zaznaczonej prośby: faktura na firmę, idzie do KSeF
    expect(fakturaPozaKsef({ wantInvoiceNip: false }, false, { nip: '5260001246', nazwa: 'Nabywca Testowy sp. z o.o.' })).toBe(false)
  })

  it('braki nabywcy: stały komunikat z polami słowami (art. 106e), bez wartości danych klienta', () => {
    const p = problemNabywcyB2C(['ulica', 'kod_pocztowy', 'ulica'])
    expect(p).toMatchObject({ kod: KOD_BRAK_NABYWCY_B2C, pole: 'Podmiot2' })
    expect(p.tekst).toMatch(/106e/)
    expect(p.tekst).toContain('ulica i numer domu, kod pocztowy.')
    expect(problemNabywcyB2C(['dane_klienta']).tekst).toContain('dane klienta w Kompletorze')
  })

  it('status wystawionej poza KSeF: na liście statusów, z etykietą, wystawiony i blokuje zmianę zamówienia', () => {
    expect(STATUSY_KSEF).toContain(STATUS_WYSTAWIONA_POZA_KSEF)
    expect(STATUS_KSEF_LABEL[STATUS_WYSTAWIONA_POZA_KSEF]).toMatch(/poza KSeF/)
    expect(STATUSY_KSEF_WYSTAWIONE).toEqual(['PRZYJETA', STATUS_WYSTAWIONA_POZA_KSEF])
    expect(ksefBlokuje({ status: STATUS_WYSTAWIONA_POZA_KSEF, rodzaj: 'VAT', hasheWyslane: [], sesjaRef: null })).toBe(true)
    // sam szkic poza KSeF (bez numeru) nie blokuje
    expect(ksefBlokuje({ status: 'POZA_KSEF', rodzaj: 'VAT', hasheWyslane: [], sesjaRef: null })).toBe(false)
    expect(stanKsef(STATUS_WYSTAWIONA_POZA_KSEF, null)).toEqual({ stan: 'WYSTAWIONA', tekst: 'Wystawiona poza KSeF (osoba prywatna)' })
    expect(stanKsef('POZA_KSEF', null).stan).toBe('POZA_KSEF')
  })

  it('PDF faktury poza KSeF: numer, nabywca z adresem, stopka Kompletora; bez numeru KSeF i bez stopki o fakturze w KSeF', async () => {
    const t = await tekstPdf(await rysujFakture(FAKTURA, { ksefNumer: null, pozaKsef: true }))
    expect(t).toContain('Faktura VAT nr 7/12/2026')
    expect(t).toContain('Jan Testowy')
    expect(t).toContain('60-001 Poznań')
    expect(t).toContain(STOPKA_POZA_KSEF)
    expect(t).not.toContain('Numer KSeF')
    expect(t).not.toContain('Dokumentem jest faktura w KSeF')
    expect(t).not.toContain('Wizualizacja')
  })

  it('PDF korekty poza KSeF: bez numeru KSeF faktury korygowanej i bez napisów o KSeF', async () => {
    const kor: WejscieFa3 = {
      ...FAKTURA,
      numer: '1/12/2026/K',
      rodzaj: 'KOR',
      korekta: { przyczyna: 'Zwrot towaru', numer: '7/12/2026', dataWystawienia: '2026-12-03', nrKsef: null },
      wiersze: [{ nazwa: 'Produkt testowy', jednostka: 'szt.', ilosc: -1, cenaBruttoGr: 1000, bruttoGr: -1000, stawka: '23' }],
    }
    const t = await tekstPdf(await rysujFakture(kor, { ksefNumer: null, pozaKsef: true }))
    expect(t).toContain('Faktura korygująca nr 1/12/2026/K')
    expect(t).toContain('Koryguje fakturę 7/12/2026 z 2026-12-03. Przyczyna: Zwrot towaru')
    expect(t).toContain(STOPKA_POZA_KSEF)
    expect(t).not.toMatch(/KSeF \d|Numer KSeF|Dokumentem jest faktura w KSeF/)
  })

  it('PDF dokumentu KSeF bez zmian: numer KSeF i stopka o fakturze w KSeF', async () => {
    const t = await tekstPdf(await rysujFakture(FAKTURA, { ksefNumer: '1111111111-20261203-ABCDEF-01' }))
    expect(t).toContain('Numer KSeF: 1111111111-20261203-ABCDEF-01')
    expect(t).toContain('Dokumentem jest faktura w KSeF')
    expect(t).not.toContain(STOPKA_POZA_KSEF)
  })
})
