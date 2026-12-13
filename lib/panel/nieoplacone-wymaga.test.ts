import { describe, expect, it } from 'vitest'
import { anulujeSieWkrotce, granicaOstrzezenia, powodNieoplaconego, warunekAnulujaSieWkrotce, warunekNieoplaconychCzekajacych, warunekNieoplaconychDoDecyzji, ZAPAS_PO_TERMINIE_MS } from './nieoplacone-wymaga'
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

// nieopłacone, które automat anuluje w ciągu progu z zasad (dni robocze), też są sprawą dla biura.
describe('nieopłacone, anulują się w ciągu progu', () => {
  // środa 25.11.2026 15:00 czasu polskiego
  const sroda = new Date('2026-11-25T14:00:00Z')
  const piatek = new Date('2026-11-27T14:00:00Z')
  const g = (t: Date) => granicaOstrzezenia(t, 1)!

  it('granica: N dni roboczych od teraz, przez weekend; 0 i wartości niepoprawne wyłączają', () => {
    expect(granicaOstrzezenia(sroda, 1)).toEqual(new Date('2026-11-26T14:00:00Z'))
    // piątek + 1 dzień roboczy = poniedziałek, ta sama godzina
    expect(granicaOstrzezenia(piatek, 1)).toEqual(new Date('2026-11-30T14:00:00Z'))
    expect(granicaOstrzezenia(sroda, 0)).toBeNull()
    expect(granicaOstrzezenia(sroda, -1)).toBeNull()
    expect(granicaOstrzezenia(sroda, 1.5)).toBeNull()
  })

  it('w progu: powód „oznacz jako opłacone”; za progiem i bez granicy: bez powodu (jak dotąd)', () => {
    const w = { status: 'NOWE', paymentState: 'UNPAID' as const, reservationDeadline: new Date('2026-11-26T10:00:00Z') }
    expect(powodNieoplaconego(w, sroda, g(sroda))).toMatch(/oznacz jako opłacone/)
    expect(anulujeSieWkrotce(w, sroda, g(sroda))).toBe(true)
    expect(powodNieoplaconego(w, sroda)).toBeNull()
    expect(powodNieoplaconego({ ...w, reservationDeadline: new Date('2026-11-27T10:00:00Z') }, sroda, g(sroda))).toBeNull()
    // termin dokładnie na granicy: jeszcze w progu
    expect(anulujeSieWkrotce({ ...w, reservationDeadline: g(sroda) }, sroda, g(sroda))).toBe(true)
    // piątek: termin w poniedziałek rano jest w progu (weekend się nie liczy)
    expect(anulujeSieWkrotce({ ...w, reservationDeadline: new Date('2026-11-30T08:00:00Z') }, piatek, g(piatek))).toBe(true)
  })

  it('pkt 4: nieudana płatność online ze zwolnionym towarem nie trafia na listę; niedopłata i opłacone też nie', () => {
    const w = { status: 'NOWE', paymentState: 'UNPAID' as const, reservationDeadline: new Date('2026-11-26T10:00:00Z') }
    expect(anulujeSieWkrotce({ ...w, stockReleasedAt: new Date('2026-11-25T12:00:00Z') }, sroda, g(sroda))).toBe(false)
    expect(powodNieoplaconego({ ...w, stockReleasedAt: new Date('2026-11-25T12:00:00Z') }, sroda, g(sroda))).toBeNull()
    expect(anulujeSieWkrotce({ ...w, paymentState: 'PARTIAL' }, sroda, g(sroda))).toBe(false)
    expect(anulujeSieWkrotce({ ...w, paymentState: 'PAID' }, sroda, g(sroda))).toBe(false)
    expect(anulujeSieWkrotce({ ...w, status: 'DO_WYJASNIENIA' }, sroda, g(sroda))).toBe(false)
    expect(anulujeSieWkrotce(w, sroda, null)).toBe(false)
  })

  it('termin minął przed chwilą (w zapasie automatu): dalej na liście; po zapasie przechodzi do „termin minął”', () => {
    const w = { status: 'NOWE', paymentState: 'UNPAID' as const, reservationDeadline: new Date(sroda.getTime() - 10 * 60_000) }
    expect(anulujeSieWkrotce(w, sroda, g(sroda))).toBe(true)
    const po = { ...w, reservationDeadline: new Date(sroda.getTime() - ZAPAS_PO_TERMINIE_MS) }
    expect(anulujeSieWkrotce(po, sroda, g(sroda))).toBe(false)
    expect(powodNieoplaconego(po, sroda, g(sroda))).toMatch(/termin płatności minął/)
  })

  it('warunki Prisma: z granicą „do decyzji” obejmuje próg, „czekające” to dopełnienie; bez granicy jak dotąd', () => {
    const gr = g(sroda)
    expect(warunekNieoplaconychDoDecyzji(sroda, null)).toEqual(warunekNieoplaconychDoDecyzji(sroda))
    expect(warunekNieoplaconychCzekajacych(sroda, null)).toEqual(warunekNieoplaconychCzekajacych(sroda))
    const doDecyzji = warunekNieoplaconychDoDecyzji(sroda, gr)
    expect(doDecyzji.OR).toContainEqual({ paymentState: 'UNPAID', stockReleasedAt: null, reservationDeadline: { gt: new Date(sroda.getTime() - ZAPAS_PO_TERMINIE_MS), lte: gr } })
    expect(warunekAnulujaSieWkrotce(sroda, gr)).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID', stockReleasedAt: null })
    expect(warunekNieoplaconychCzekajacych(sroda, gr).OR).toEqual([{ reservationDeadline: { gt: gr } }, { stockReleasedAt: { not: null } }])
  })
})
