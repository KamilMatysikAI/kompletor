import { describe, expect, it } from 'vitest'
import { powodNieoplaconego, warunekNieoplaconychCzekajacych, warunekNieoplaconychDoDecyzji, ZAPAS_PO_TERMINIE_MS } from './nieoplacone-wymaga'
import { viewWhere } from './dane'

const now = new Date('2026-11-25T14:00:00Z')
const za = (ms: number) => new Date(now.getTime() + ms)

describe('nieopłacone w „Wymaga działania”', () => {
  it('nieopłacone w terminie płatności nie ma powodu (prowadzi je automat)', () => {
    expect(powodNieoplaconego({ status: 'NOWE', paymentState: 'UNPAID', reservationDeadline: za(3 * 86_400_000) }, now)).toBeNull()
    // termin minął przed chwilą: automat (co 5 min) jeszcze ma czas
    expect(powodNieoplaconego({ status: 'NOWE', paymentState: 'UNPAID', reservationDeadline: za(-10 * 60_000) }, now)).toBeNull()
  })

  it('termin minął ponad zapas temu: człowiek sprawdza', () => {
    expect(powodNieoplaconego({ status: 'NOWE', paymentState: 'UNPAID', reservationDeadline: za(-ZAPAS_PO_TERMINIE_MS) }, now)).toMatch(/termin płatności minął/)
    expect(powodNieoplaconego({ status: 'NOWE', paymentState: 'UNPAID', reservationDeadline: za(-2 * 86_400_000) }, now)).toMatch(/sprawdź wpłatę/)
  })

  it('bez terminu płatności i niedopłata: zawsze z powodem', () => {
    expect(powodNieoplaconego({ status: 'NOWE', paymentState: 'UNPAID', reservationDeadline: null }, now)).toMatch(/bez terminu płatności/)
    expect(powodNieoplaconego({ status: 'NOWE', paymentState: 'PARTIAL', reservationDeadline: za(86_400_000) }, now)).toMatch(/^niedopłata/)
  })

  it('opłacone, pobranie i inne statusy: bez powodu z płatności', () => {
    expect(powodNieoplaconego({ status: 'NOWE', paymentState: 'PAID', reservationDeadline: null }, now)).toBeNull()
    expect(powodNieoplaconego({ status: 'NOWE', paymentState: 'COD', reservationDeadline: null }, now)).toBeNull()
    expect(powodNieoplaconego({ status: 'DO_WYJASNIENIA', paymentState: 'UNPAID', reservationDeadline: null }, now)).toBeNull()
    expect(powodNieoplaconego({ status: 'ANULOWANE', paymentState: 'PARTIAL', reservationDeadline: null }, now)).toBeNull()
  })

  it('warunek bazy liczy granicę od tego samego zapasu', () => {
    const granica = new Date(now.getTime() - ZAPAS_PO_TERMINIE_MS)
    expect(warunekNieoplaconychDoDecyzji(now)).toEqual({
      status: 'NOWE',
      OR: [{ paymentState: 'PARTIAL' }, { paymentState: 'UNPAID', OR: [{ reservationDeadline: null }, { reservationDeadline: { lte: granica } }] }],
    })
    expect(warunekNieoplaconychCzekajacych(now)).toEqual({ status: 'NOWE', paymentState: 'UNPAID', reservationDeadline: { gt: granica } })
  })

  it('„Wymaga działania” nie ma już gołego warunku „Nowe i nieopłacone”', () => {
    const w = viewWhere('wymaga', now)
    expect(w.OR).toHaveLength(4)
    expect(w.OR).not.toContainEqual({ status: 'NOWE', paymentState: { in: ['UNPAID', 'PARTIAL'] } })
    expect(w.OR).toContainEqual(warunekNieoplaconychDoDecyzji(now))
    // widok „Nieopłacone z rezerwacją” (pulpit) bez zmian: wszystkie nieopłacone „Nowe”
    expect(viewWhere('nieoplacone', now)).toEqual({ status: 'NOWE', paymentState: { in: ['UNPAID', 'PARTIAL'] } })
  })

  it('braki w „Wymaga działania” tylko bez przedsprzedaży (ta czeka na dostawę)', () => {
    const galaz = (viewWhere('wymaga', now).OR ?? []).find((x) => 'shortages' in x) as { shortages: { some: { presale?: boolean } } }
    expect(galaz.shortages.some.presale).toBe(false)
  })
})
