// przeliczenie terminów nieopłaconego już złożonego zamówienia według bieżących zasad rezerwacji.
import { describe, expect, it } from 'vitest'
import { addBusinessDays } from './kalendarz'
import { DEFAULT_POLICY, type Policy } from './polityka'
import { przeliczTerminy, terminOdZlozenia, terminZapasu, type TerminyZamowienia } from './skrocenie-terminow'

// poniedziałek 30.11.2026, 10:00 czasu polskiego
const ZLOZONE = new Date('2026-11-30T09:00:00Z')
const PIEC: Policy = { ...DEFAULT_POLICY, normalReminderBusinessDays: 2, normalReleaseBusinessDays: 5 }
const TRZY: Policy = { ...PIEC, normalReminderBusinessDays: 1, normalReleaseBusinessDays: 3 }

/** Zamówienie przyjęte przy zasadach `p` (terminy jak przy przyjęciu). */
function zamowienie(p: Policy = PIEC, over: Partial<TerminyZamowienia> = {}): TerminyZamowienia {
  return {
    createdAtChannel: ZLOZONE,
    termsSeasonMode: p.seasonMode,
    remindAt: addBusinessDays(ZLOZONE, p.seasonMode ? p.seasonReminderBusinessDays : p.normalReminderBusinessDays),
    reminderSentAt: null,
    reservationDeadline: addBusinessDays(ZLOZONE, p.seasonMode ? p.seasonReleaseBusinessDays : p.normalReleaseBusinessDays),
    ...over,
  }
}

describe('przeliczTerminy', () => {
  it('skraca termin anulowania i przypomnienie do bieżących zasad', () => {
    const now = new Date('2026-12-01T11:00:00Z') // wtorek 12:00
    const r = przeliczTerminy(zamowienie(), TRZY, now)
    expect(r).toEqual({
      zmiana: true,
      reservationDeadline: new Date('2026-12-03T09:00:00Z'), // czwartek 10:00 (złożenie + 3 dni robocze)
      remindAt: new Date('2026-12-01T09:00:00Z'), // wtorek 10:00 (złożenie + 1 dzień roboczy)
      seasonMode: false,
      poTerminie: false,
      zapas: false,
    })
  })

  it('termin z zasad już minął: jeden dzień roboczy zapasu od chwili zastosowania i oznaczenie „po terminie”', () => {
    const now = new Date('2026-12-03T14:00:00Z') // czwartek 15:00, po nowym terminie (czwartek 10:00)
    const r = przeliczTerminy(zamowienie(), TRZY, now)
    expect(r).toMatchObject({ zmiana: true, poTerminie: true, zapas: true })
    if (!r.zmiana) throw new Error('oczekiwana zmiana')
    expect(r.reservationDeadline).toEqual(new Date('2026-12-04T14:00:00Z')) // piątek 15:00
    expect(r.reservationDeadline).toEqual(terminZapasu(now))
  })

  it('zapas w weekend: liczony od najbliższego dnia roboczego', () => {
    const now = new Date('2026-12-05T10:00:00Z') // sobota
    expect(terminZapasu(now)).toEqual(new Date('2026-12-07T23:00:00Z')) // od poniedziałku 0:00 + 1 dzień = wtorek 0:00
  })

  it('zapas nigdy nie wydłuża dotychczasowego terminu', () => {
    const now = new Date('2026-12-04T14:00:00Z') // piątek 15:00: zapas = poniedziałek 15:00, stary termin poniedziałek 10:00
    expect(przeliczTerminy(zamowienie(), TRZY, now)).toEqual({ zmiana: false, powod: 'nie-krotszy' })
  })

  it('dłuższe zasady nie wydłużają terminu', () => {
    const dluzej: Policy = { ...PIEC, normalReleaseBusinessDays: 8 }
    expect(przeliczTerminy(zamowienie(), dluzej, new Date('2026-12-01T11:00:00Z'))).toEqual({ zmiana: false, powod: 'nie-krotszy' })
    // te same zasady: nic do zmiany (ponowne zastosowanie jest bezpieczne)
    expect(przeliczTerminy(zamowienie(), PIEC, new Date('2026-12-01T11:00:00Z'))).toEqual({ zmiana: false, powod: 'nie-krotszy' })
  })

  it('ponowne przeliczenie już skróconego zamówienia nic nie zmienia', () => {
    const now = new Date('2026-12-01T11:00:00Z')
    const r = przeliczTerminy(zamowienie(), TRZY, now)
    if (!r.zmiana) throw new Error('oczekiwana zmiana')
    const po = zamowienie(PIEC, { remindAt: r.remindAt, reservationDeadline: r.reservationDeadline })
    expect(przeliczTerminy(po, TRZY, now)).toEqual({ zmiana: false, powod: 'nie-krotszy' })
  })

  it('termin liczony od innej chwili (np. przywrócenie po anulowaniu) zostaje', () => {
    const przywrocone = new Date('2026-12-01T13:37:00Z')
    const o = zamowienie(PIEC, { reservationDeadline: addBusinessDays(przywrocone, 5), remindAt: addBusinessDays(przywrocone, 2) })
    expect(przeliczTerminy(o, TRZY, new Date('2026-12-02T11:00:00Z'))).toEqual({ zmiana: false, powod: 'inna-podstawa' })
  })

  it('bez terminu anulowania: bez zmian', () => {
    expect(przeliczTerminy(zamowienie(PIEC, { reservationDeadline: null }), TRZY, ZLOZONE)).toEqual({ zmiana: false, powod: 'brak-terminu' })
  })

  it('bieżący tryb: po przełączeniu na tryb dużego ruchu z krótszym zwolnieniem starsze zamówienia też się skracają', () => {
    const o = zamowienie(PIEC) // przyjęte w trybie zwykłym, 5 dni
    const sezon: Policy = { ...PIEC, seasonMode: true, seasonReminderBusinessDays: 1, seasonReleaseBusinessDays: 3 }
    const r = przeliczTerminy(o, sezon, new Date('2026-12-01T11:00:00Z'))
    expect(r).toMatchObject({ zmiana: true, seasonMode: true, reservationDeadline: new Date('2026-12-03T09:00:00Z'), remindAt: new Date('2026-12-01T09:00:00Z') })
  })

  it('bieżący tryb: wyłączenie trybu dużego ruchu niczego nie wydłuża, a skrócenie trybu nieaktywnego nic nie zmienia', () => {
    const sezon: Policy = { ...PIEC, seasonMode: true, seasonReminderBusinessDays: 1, seasonReleaseBusinessDays: 3 }
    const o = zamowienie(sezon)
    const now = new Date('2026-11-30T12:00:00Z')
    expect(przeliczTerminy(o, { ...sezon, seasonMode: false }, now)).toEqual({ zmiana: false, powod: 'nie-krotszy' })
    expect(przeliczTerminy(o, { ...sezon, seasonMode: false, seasonReleaseBusinessDays: 2 }, now)).toEqual({ zmiana: false, powod: 'nie-krotszy' })
    // tryb zwykły skrócony poniżej sezonowego: zamówienie sezonowe też dostaje krótszy termin, już w trybie zwykłym
    expect(przeliczTerminy(o, { ...sezon, seasonMode: false, normalReminderBusinessDays: 1, normalReleaseBusinessDays: 2 }, now)).toMatchObject({
      zmiana: true,
      seasonMode: false,
      reservationDeadline: new Date('2026-12-02T09:00:00Z'),
    })
  })

  it('nieudana płatność online: poranne przypomnienie nie przyspiesza się na dowolną porę', () => {
    // przypomnienie zaplanowane na środę 8:00 (rano), zasady 0 dni przypomnienia, teraz poniedziałek 23:00
    const rano = new Date('2026-12-02T07:00:00Z')
    const o = zamowienie(PIEC, { nieudanaPlatnoscOnline: true, remindAt: rano })
    const r = przeliczTerminy(o, { ...TRZY, normalReminderBusinessDays: 0 }, new Date('2026-11-30T22:00:00Z'))
    expect(r).toMatchObject({ zmiana: true, remindAt: rano, reservationDeadline: new Date('2026-12-03T09:00:00Z') })
  })

  it('nieudana płatność online: przypomnienie po nowym terminie liczone na poranek przed terminem', () => {
    const o = zamowienie(PIEC, { nieudanaPlatnoscOnline: true, remindAt: new Date('2026-12-04T07:00:00Z') })
    const now = new Date('2026-12-01T21:30:00Z') // wtorek 22:30
    const r = przeliczTerminy(o, { ...TRZY, normalReminderBusinessDays: 0 }, now)
    if (!r.zmiana) throw new Error('oczekiwana zmiana')
    expect(r.reservationDeadline).toEqual(new Date('2026-12-03T09:00:00Z'))
    // poranek po złożeniu + 1 dzień już minął, więc najbliższy poranek po `now`: środa rano, przed terminem
    expect(r.remindAt!.getTime()).toBeGreaterThan(now.getTime())
    expect(r.remindAt!.getTime()).toBeLessThan(r.reservationDeadline.getTime())
    expect(new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', hourCycle: 'h23' }).format(r.remindAt!)).not.toBe('22')
  })

  it('przypomnienie już wysłane zostaje', () => {
    const wyslane = new Date('2026-12-02T09:05:00Z')
    const o = zamowienie(PIEC, { reminderSentAt: wyslane })
    const r = przeliczTerminy(o, TRZY, new Date('2026-12-02T11:00:00Z'))
    expect(r).toMatchObject({ zmiana: true, remindAt: o.remindAt })
  })

  it('przypomnienie nie wypada po nowym terminie anulowania (np. przy zasadach z przypomnieniem równym zwolnieniu)', () => {
    const r = przeliczTerminy(zamowienie(), { ...PIEC, normalReminderBusinessDays: 2, normalReleaseBusinessDays: 2 }, new Date('2026-11-30T12:00:00Z'))
    if (!r.zmiana) throw new Error('oczekiwana zmiana')
    expect(r.remindAt).toEqual(r.reservationDeadline)
    // brak zaplanowanego przypomnienia zostaje brakiem
    const bez = przeliczTerminy(zamowienie(PIEC, { remindAt: null }), TRZY, new Date('2026-12-01T11:00:00Z'))
    expect(bez).toMatchObject({ zmiana: true, remindAt: null })
  })
})

describe('terminOdZlozenia', () => {
  it('rozpoznaje złożenie + N dni roboczych z godziną złożenia', () => {
    expect(terminOdZlozenia(ZLOZONE, ZLOZONE)).toBe(true)
    expect(terminOdZlozenia(ZLOZONE, addBusinessDays(ZLOZONE, 30))).toBe(true)
    expect(terminOdZlozenia(ZLOZONE, new Date(addBusinessDays(ZLOZONE, 3).getTime() + 60_000))).toBe(false)
    expect(terminOdZlozenia(ZLOZONE, addBusinessDays(ZLOZONE, 31))).toBe(false)
  })

  it('złożenie w weekend: dni liczone od poniedziałku 0:00 (jak termsFor)', () => {
    const sobota = new Date('2026-12-05T15:00:00Z')
    expect(terminOdZlozenia(sobota, addBusinessDays(sobota, 3))).toBe(true)
  })
})
