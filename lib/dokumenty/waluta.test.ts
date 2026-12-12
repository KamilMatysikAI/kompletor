import { describe, expect, it } from 'vitest'
import { walutaZamowieniaWlaczona } from './ustawienia'
import { dokumentyZFormularza } from './zapis'
import { stanFaktury, type ZamowienieDoStanuFaktury } from '../karta/stan-faktury'
import { tekstWalutaSprzedWlaczenia } from '../rdzen/waluta'

describe('wyłącznik „Faktury w walucie zamówienia”', () => {
  it('tylko jawne true przy programie wFirma; domyślnie wyłączony', () => {
    expect(walutaZamowieniaWlaczona(null)).toBe(false)
    expect(walutaZamowieniaWlaczona({ faktury: { program: 'wfirma' } })).toBe(false)
    expect(walutaZamowieniaWlaczona({ faktury: { program: 'wfirma', walutaZamowienia: true } })).toBe(true)
    expect(walutaZamowieniaWlaczona({ faktury: { program: 'ksef', walutaZamowienia: true } })).toBe(false)
    expect(walutaZamowieniaWlaczona({ faktury: { walutaZamowienia: true } })).toBe(false)
    expect(walutaZamowieniaWlaczona({ faktury: { program: 'wfirma', walutaZamowienia: 'tak' } })).toBe(false)
  })

  it('formularz: pole tylko, gdy ekran je pokazał', () => {
    const f = new FormData()
    expect(dokumentyZFormularza(f)).not.toHaveProperty('walutaZamowienia')
    f.set('walutaZamowieniaPole', 'tak')
    expect(dokumentyZFormularza(f).walutaZamowienia).toBe(false)
    f.set('walutaZamowienia', 'tak')
    expect(dokumentyZFormularza(f).walutaZamowienia).toBe(true)
  })
})

describe('karta: zamówienie zatrzymane przed włączeniem', () => {
  const zam = (o: Partial<ZamowienieDoStanuFaktury> = {}): { o: ZamowienieDoStanuFaktury } => ({ o: { packageNo: 1, status: 'SPAKOWANE', mode: 'PRACA', flags: {}, wantInvoiceNip: false, parentOrderId: null, invoices: [], ...o } })
  const PO = { wystawiajPrzy: 'SPAKOWANE', tylkoNaZadanie: false }

  it('bez „wystaw ręcznie”: ostrzeżenie z „Ponów fakturę” (blad), dopóki kolejka mogłaby je wziąć', () => {
    const s = stanFaktury(zam(), 'x', PO, { tylkoSpakowane: true, walutaZatrzymana: 'CZK' })
    expect(s).toMatchObject({ ton: 'ostrzezenie', blad: true, wToku: false })
    expect(s.tekst).toBe(tekstWalutaSprzedWlaczenia('CZK'))
    expect(s.tekst).toContain('Wystawione ręcznie? Jeśli nie, kliknij „Ponów fakturę”')
    expect(s.tekst).not.toMatch(/wystaw fakturę ręcznie/)
  })

  it('włączone bez zatrzymania: zwykły stan („W kolejce”); wystawiona i anulowane bez zmian', () => {
    expect(stanFaktury(zam(), 'x', PO, { tylkoSpakowane: true, dokumentPoza: false }).tekst).toBe('W kolejce')
    expect(stanFaktury(zam({ invoices: [{ packageNo: 1, attemptNo: 1, state: 'ISSUED', number: 'FV 3/2026', wfirmaDocId: '901' }] }), 'x', PO, { walutaZatrzymana: 'CZK' })).toMatchObject({ wystawiona: true, numer: 'FV 3/2026' })
    expect(stanFaktury(zam({ status: 'ANULOWANE' }), 'x', PO, { walutaZatrzymana: 'CZK' }).tekst).toBe('Bez faktury (anulowane)')
    // status poza torem faktury (np. wysłane po „Wyślij bez faktury”): bez przycisku ponowienia
    expect(stanFaktury(zam({ status: 'WYSLANE' }), 'x', PO, { tylkoSpakowane: true, walutaZatrzymana: 'CZK' }).blad).toBe(false)
  })
})
