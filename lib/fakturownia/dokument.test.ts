// Treść FS/PA Fakturowni: rodzaj dokumentu, oid, towar z magazynem vs usługa, reguły KSeF (PL NIP / VIES), stawki.
import { describe, expect, it } from 'vitest'
import type { LiniaDokumentu } from '../dokumenty/pozycje'
import { BladTresci, BladVies, numerVies, polskiNip, viesAktywny, type WejscieDokumentu, zlozDokumentFakturowni } from './dokument'

const linia = (o: Partial<LiniaDokumentu>): LiniaDokumentu => ({ sku: 'BOMBKA-1', pozycja: 0, sztukOferty: 1, goodId: null, nazwa: 'Bombka', ilosc: 2, jednostka: 'szt.', cenaBruttoGr: 1299, bruttoGr: 2598, stawkaVat: '23', ...o })
const wej = (o: Partial<WejscieDokumentu> = {}): WejscieDokumentu => ({
  oid: 'ord1/1/1',
  orderId: 'ord1',
  linie: [linia({}), linia({ sku: 'SZYSZKI-KG', nazwa: 'Szyszki', ilosc: 1.5, jednostka: 'kg', bruttoGr: 4500 }), linia({ sku: null, nazwa: 'Wysyłka', ilosc: 1, bruttoGr: 1500, wysylka: true, pozycja: -1 })],
  kontrahent: { name: 'Jan Kowalski', street: 'Długa 1', zip: '00-001', city: 'Warszawa' },
  chceFakture: false,
  vatUe: false,
  magazynId: 30115,
  towary: new Map([['bombka-1', 101], ['szyszki-kg', 105]]),
  platnosc: 'transfer',
  zaplaconoGr: 8598,
  dataWplaty: '2026-12-07',
  data: '2026-12-08',
  ...o,
})

describe('zlozDokumentFakturowni', () => {
  it('paragon osoby prywatnej: oid unikalny, towar z magazynem, wysyłka bez towaru, bez KSeF', () => {
    const t = zlozDokumentFakturowni(wej())
    expect(t.rodzaj).toBe('receipt')
    expect(t.doKsef).toBe(false)
    expect(t.body.gov_save_and_send).toBeUndefined()
    expect(t.body.invoice).toMatchObject({ kind: 'receipt', oid: 'ord1/1/1', oid_unique: 'yes', warehouse_id: 30115, exclude_from_stock_level: false, status: 'paid', paid: '85.98' })
    expect(t.body.invoice['positions']).toEqual([
      { product_id: 101, name: 'Bombka', quantity: '2', quantity_unit: 'szt.', tax: '23', total_price_gross: '25.98' },
      { product_id: 105, name: 'Szyszki', quantity: '1.5', quantity_unit: 'kg', tax: '23', total_price_gross: '45.00' },
      { name: 'Wysyłka', quantity: '1', quantity_unit: 'szt.', tax: '23', total_price_gross: '15.00' },
    ])
  })

  it('faktura z polskim NIP-em → KSeF', () => {
    const t = zlozDokumentFakturowni(wej({ chceFakture: true, kontrahent: { name: 'Firma Sp. z o.o.', nip: 'PL 123-456-78-90', street: 'A 1', zip: '00-001', city: 'W' } }))
    expect(t).toMatchObject({ rodzaj: 'vat', doKsef: true })
    expect(t.body.gov_save_and_send).toBe(true)
    expect(t.body.invoice).toMatchObject({ buyer_company: true, buyer_tax_no: 'PL1234567890' })
  })

  it('faktura imienna bez NIP-u: bez KSeF; zagraniczny NIP bez VIES: bez KSeF', () => {
    expect(zlozDokumentFakturowni(wej({ chceFakture: true })).doKsef).toBe(false)
    expect(zlozDokumentFakturowni(wej({ chceFakture: true, kontrahent: { name: 'GmbH', nip: 'DE123456789', street: 'S', zip: '1', city: 'B', country: 'DE' } })).doKsef).toBe(false)
  })

  it('VAT UE potwierdzony w VIES: faktura, stawka 0, KSeF', () => {
    const t = zlozDokumentFakturowni(wej({ vatUe: true, kontrahent: { name: 'GmbH', nip: 'DE123456789', street: 'S', zip: '1', city: 'B', country: 'DE' } }))
    expect(t).toMatchObject({ rodzaj: 'vat', doKsef: true })
    expect((t.body.invoice['positions'] as { tax: string }[]).every((p) => p.tax === '0')).toBe(true)
  })

  it('usługa i niezapłacone pobranie: same usługi bez magazynu, status issued', () => {
    const t = zlozDokumentFakturowni(wej({ linie: [linia({ usluga: true, sku: 'EBOOK' })], platnosc: 'cod', zaplaconoGr: 0 }))
    expect(t.body.invoice).toMatchObject({ exclude_from_stock_level: true, status: 'issued', payment_type: 'cod', paid: '0.00' })
  })

  it('nie obcina nadpłaty i nie podstawia dnia wystawienia za dzień zapłaty', () => {
    expect(zlozDokumentFakturowni(wej()).body.invoice.paid_date).toBe('2026-12-07')
    expect(() => zlozDokumentFakturowni(wej({ zaplaconoGr: 8599 }))).toThrow('Kwota wpłat')
    expect(() => zlozDokumentFakturowni(wej({ dataWplaty: undefined }))).toThrow('daty wpłaty')
  })

  it('nieobsługiwana stawka albo pusta treść = błąd', () => {
    expect(() => zlozDokumentFakturowni(wej({ linie: [linia({ stawkaVat: '19' })] }))).toThrow(BladTresci)
    expect(() => zlozDokumentFakturowni(wej({ linie: [] }))).toThrow(BladTresci)
  })
})

describe('NIP i VIES', () => {
  it('polskiNip', () => {
    expect(polskiNip('1234567890', undefined)).toBe(true)
    expect(polskiNip('PL1234567890', 'PL')).toBe(true)
    expect(polskiNip('1234567890', 'DE')).toBe(false)
    expect(polskiNip('', 'PL')).toBe(false)
  })
  it('numerVies: GR → EL, prefiks kraju zdjęty, PL poza VIES', () => {
    expect(numerVies('EL 123456789', 'GR')).toEqual({ kraj: 'EL', numer: '123456789' })
    expect(numerVies('DE123456789', 'DE')).toEqual({ kraj: 'DE', numer: '123456789' })
    expect(numerVies('1234567890', 'PL')).toBeNull()
  })
  it('numerVies: HU 8-1-2 → 8 cyfr', () => {
    expect(numerVies('22625467-2-13', 'HU')).toEqual({ kraj: 'HU', numer: '22625467' })
    expect(numerVies('HU22625467', 'HU')).toEqual({ kraj: 'HU', numer: '22625467' })
  })
  it('viesAktywny: VALID/INVALID, reszta = BladVies', async () => {
    const f = (v: unknown, status = 200) => async () => new Response(JSON.stringify(v), { status })
    expect(await viesAktywny(f({ userError: 'VALID' }), 'DE', '1')).toBe(true)
    expect(await viesAktywny(f({ userError: 'INVALID' }), 'DE', '1')).toBe(false)
    await expect(viesAktywny(f({ userError: 'MS_UNAVAILABLE' }), 'DE', '1')).rejects.toBeInstanceOf(BladVies)
    await expect(viesAktywny(f({}, 500), 'DE', '1')).rejects.toBeInstanceOf(BladVies)
  })
})
