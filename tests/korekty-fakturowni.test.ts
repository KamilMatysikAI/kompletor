import { describe, expect, it } from 'vitest'
import { pozycjeKorektyFakturowni } from '@/lib/fakturownia/korekta'
import { mozliwoscKorekty, type StanDoKorekty } from '@/lib/zwroty/korekta'

const stan: StanDoKorekty = {
  status: 'ZAKONCZONY', invoiceDocId: null, program: 'fakturownia.v1',
  fakturyWlaczone: false, korektyWlaczone: false, trybKonta: 'PRACA', maDokument: true,
  fakturownia: { rodzaj: 'vat', zapis: true, doKsef: true },
}

describe('decyzja o korekcie w Fakturowni', () => {
  it('po przyjęciu pozwala zlecić korektę aktywnego konta i pokazuje trasę KSeF', () => {
    expect(mozliwoscKorekty(stan)).toMatchObject({ zlecenie: true, doKsef: true })
    expect(mozliwoscKorekty({ ...stan, status: 'ZGLOSZONY' }).zlecenie).toBe(false)
    expect(mozliwoscKorekty({ ...stan, trybKonta: 'CIEN' }).zlecenie).toBe(false)
    expect(mozliwoscKorekty({ ...stan, correctionState: 'ISSUED' }).zlecenie).toBe(false)
    expect(mozliwoscKorekty({ ...stan, innaKorekta: 'wystawiona' }).zlecenie).toBe(false)
  })

  it('paragon pozostaje w ewidencji zwrotów, a niepewny wynik wymaga potwierdzenia przed ponowieniem', () => {
    expect(mozliwoscKorekty({ ...stan, fakturownia: { rodzaj: 'receipt', zapis: true, doKsef: false } }))
      .toMatchObject({ zlecenie: false, powod: expect.stringContaining('ewidencji zwrotów') })
    expect(mozliwoscKorekty({ ...stan, status: 'KOREKTA', correctionState: 'FAILED', poNiewiadomej: true }))
      .toMatchObject({ ponowienie: true, potwierdzenie: true })
  })
})

const produkt = { product_id: 11, name: 'Susz', quantity: '0.500', quantity_unit: 'kg', total_price_gross: '31.01', tax: '8' }

describe('pozycje zwrotu na fakturze korygującej', () => {
  it('korzysta z kwoty brutto oryginału i rozlicza różnicę po zaokrągleniu pozostałej ilości', () => {
    expect(pozycjeKorektyFakturowni({ positions: [produkt] }, [{ id: 11, tysiaczne: 250 }])).toMatchObject([{
      quantity: '-0.25', total_price_gross: '-15.50', tax: '8', kind: 'correction',
      correction_before_attributes: { quantity: '0.5', total_price_gross: '31.01', kind: 'correction_before' },
      correction_after_attributes: { quantity: '0.25', total_price_gross: '15.51', kind: 'correction_after' },
    }])
    expect(pozycjeKorektyFakturowni({ positions: [produkt] }, [{ id: 11, tysiaczne: 500 }])).toMatchObject([{
      quantity: '-0.5', total_price_gross: '-31.01', correction_after_attributes: { quantity: '0', total_price_gross: '0.00' },
    }])
  })

  it('odrzuca niejednoznaczne, brakujące i zbyt duże pozycje', () => {
    expect(() => pozycjeKorektyFakturowni({ positions: [produkt, produkt] }, [{ id: 11, tysiaczne: 250 }])).toThrow()
    expect(() => pozycjeKorektyFakturowni({ positions: [produkt] }, [{ id: 12, tysiaczne: 250 }])).toThrow()
    expect(() => pozycjeKorektyFakturowni({ positions: [produkt] }, [{ id: 11, tysiaczne: 501 }])).toThrow()
  })
})
