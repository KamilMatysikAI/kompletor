import { describe, expect, it } from 'vitest'
import type { PaymentState } from '@prisma/client'
import { parseKonfiguracjaFaktur } from './konfiguracja'
import { dzienWystawienia, formaPlatnosci, zaplaconoDoFaktury } from './platnosci'

describe('zaplaconoDoFaktury: ile zapłacono przed wystawieniem (dane zamówienia w Kompletorze)', () => {
  const o = (paymentState: PaymentState, over: { totalGross?: number; flags?: unknown; parentOrderId?: string | null } = {}) => ({ paymentState, totalGross: 40, flags: {}, parentOrderId: null, ...over })
  it('PAID bez edycji i bez wpisów płatności: w całości', () => {
    expect(zaplaconoDoFaktury(o('PAID'), [])).toBe('CALOSC')
  })
  it('COD i UNPAID bez wpisów: 0', () => {
    expect(zaplaconoDoFaktury(o('COD'), [])).toBe(0)
    expect(zaplaconoDoFaktury(o('UNPAID'), [])).toBe(0)
  })
  it('PARTIAL: tylko wpłaty zapisane w Kompletorze (kwoty niedopłaty z kanału Kompletor nie przechowuje)', () => {
    expect(zaplaconoDoFaktury(o('PARTIAL'), [])).toBe(0)
    expect(zaplaconoDoFaktury(o('PARTIAL'), [{ kind: 'WPLATA', amount: 10 }])).toBe(1000)
  })
  it('PAID po edycji karty: kwota sprzed edycji plus dopłaty minus zwroty', () => {
    expect(zaplaconoDoFaktury(o('PAID', { totalGross: 50, flags: { kwotaZaplacona: '40.00' } }), [])).toBe(4000)
    expect(zaplaconoDoFaktury(o('PAID', { totalGross: 50, flags: { kwotaZaplacona: '40.00' } }), [{ kind: 'DOPLATA', amount: 10 }])).toBe(5000)
    expect(zaplaconoDoFaktury(o('PAID', { totalGross: 30, flags: { kwotaZaplacona: '40.00' } }), [{ kind: 'ZWROT', amount: 10 }])).toBe(3000)
  })
  it('druga paczka (podział, „dośle później”) opłaconego zamówienia: w całości; pobranie: 0', () => {
    expect(zaplaconoDoFaktury(o('PAID', { totalGross: 0, parentOrderId: 'matka' }), [])).toBe('CALOSC')
    expect(zaplaconoDoFaktury(o('COD', { totalGross: 0, parentOrderId: 'matka' }), [])).toBe(0)
  })
})

describe('dzienWystawienia: data w strefie Warszawy', () => {
  it('po północy czasu polskiego to już następny dzień', () => {
    expect(dzienWystawienia(new Date('2026-11-20T23:30:00Z'))).toBe('2026-11-21')
    expect(dzienWystawienia(new Date('2026-11-20T10:00:00Z'))).toBe('2026-11-20')
    expect(dzienWystawienia(new Date('2026-07-31T22:30:00Z'))).toBe('2026-08-01')
  })
})

describe('formaPlatnosci', () => {
  it.each([
    ['BLIK', 'transfer'],
    ['Płatność PayU', 'transfer'],
    ['PayPo', 'transfer'],
    ['PayPal', 'transfer'],
    ['Allegro Finance', 'transfer'],
    ['Przelew tradycyjny', 'transfer'],
    ['Przelewy24', 'transfer'],
    ['Pobranie', 'cod'],
    ['Płatność przy odbiorze', 'cod'],
    ['cod', 'cod'],
    ['Płatność z góry', 'transfer'],
    ['Opłacone', 'transfer'], // domyślna metoda zamówienia opłaconego z panelu i API
    ['EasyTools (Stripe), opłacone', 'transfer'],
  ])('%s → %s', (m, f) => expect(formaPlatnosci(m, 'PAID')).toBe(f))

  it('stan COD rozstrzyga, nieznana i pusta metoda = null', () => {
    expect(formaPlatnosci('Cokolwiek', 'COD')).toBe('cod')
    expect(formaPlatnosci('Bitcoin', 'PAID')).toBeNull()
    expect(formaPlatnosci('', 'PAID')).toBeNull()
    expect(formaPlatnosci('Opłacone kartą u kuriera', 'PAID')).toBeNull() // „opłacone” tylko jako cała nazwa
  })

  it('reguła firmy dopisuje metodę i ma pierwszeństwo przed domyślną', () => {
    // metoda z adaptera Allegro „ONLINE (operator)” = zapłacone z góry
    expect(formaPlatnosci('ONLINE (AF)', 'PAID')).toBe('transfer')
    expect(formaPlatnosci('ONLINE (P24)', 'PAID')).toBe('transfer')
    expect(formaPlatnosci('ONLINE', 'UNPAID')).toBe('transfer')
    expect(formaPlatnosci('CASH_ON_DELIVERY', 'COD')).toBe('cod')
    expect(formaPlatnosci('ONLINE (AF)', 'PAID', parseKonfiguracjaFaktur({ faktury: { platnosci: [{ zawiera: 'online', forma: 'payment_card' }] } }).platnosci)).toBe('payment_card')
    const c = parseKonfiguracjaFaktur({ faktury: { platnosci: [{ zawiera: 'empik', forma: 'transfer' }, { zawiera: 'blik', forma: 'payment_card' }, { zawiera: 'x', forma: 'zła' }] } })
    expect(formaPlatnosci('Empik', 'PAID', c.platnosci)).toBe('transfer')
    expect(formaPlatnosci('BLIK', 'PAID', c.platnosci)).toBe('payment_card')
    expect(c.platnosci.some((r) => r.zawiera === 'x')).toBe(false)
  })
})

describe('parseKonfiguracjaFaktur', () => {
  it('puste ustawienia: bez serii i kodów VAT (dane konta nie są stałymi w kodzie), wysyłka 23%', () => {
    expect(parseKonfiguracjaFaktur(null)).toMatchObject({ seriaId: null, kodyVat: {}, wysylka: { nazwa: 'Wysyłka', stawkaVat: '23' } })
  })
})
