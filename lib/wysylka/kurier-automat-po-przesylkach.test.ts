// Automat modułów po przesyłkach (Wysyłam z Allegro) i stan paczki dla automatu podjazdu na dzień: funkcje czyste,
// dane fikcyjne, czas polski w zimie (UTC+1).
import { describe, expect, it } from 'vitest'
import {
  LIMIT_ZAMOWIEN_DOMYSLNY,
  MAX_ODMOW_PO_PRZESYLKACH,
  OKNO_ZBIERANIA_MIN,
  STAN_AUTOMATU_PUSTY,
  START_DNIA_MIN,
  limitZamowien,
  ocenAutomatuPoPrzesylkach,
  ocenPrzesylkePoOdmowach,
  odstepPonowieniaMin,
  paczkiCzekajace,
  przewoznicyBezOdbioruNaDzien,
  przewoznicyZZalegloscia,
  statusAutomatu,
  wydzielPojedyncze,
  type WejscieAutomatuPoPrzesylkach,
  type WierszOdbioru,
} from './kurier-regula'
import { MIN_OKNO_DZIS_MIN, zamkniecieDnia } from './podjazd'

const DZIS = '2026-12-02'
const WCZORAJ = '2026-12-01'
/** Chwila dnia DZIS w czasie polskim (zima, UTC+1). */
const o = (hm: string, dzien = DZIS) => Date.parse(`${dzien}T${hm}:00+01:00`)
const min = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))

const wejscie = (teraz: string, w: Partial<WejscieAutomatuPoPrzesylkach> = {}): WejscieAutomatuPoPrzesylkach => ({
  dzien: DZIS,
  dzis: DZIS,
  terazMs: o(teraz),
  terazMin: min(teraz),
  dzienRoboczy: true,
  granicaMin: min('15:00'),
  startMin: START_DNIA_MIN,
  polnocDzisMs: o('00:00'),
  przesylki: [],
  zamowienia: [],
  limit: LIMIT_ZAMOWIEN_DOMYSLNY,
  stan: STAN_AUTOMATU_PUSTY,
  ...w,
})
let nr = 0
const przes = (...hm: string[]) => hm.map((h) => ({ ref: `P${++nr}`, utworzonaMs: o(h), sprawdzonaMs: null, wylaczona: false }))
const zam = (stan: string, klik: string, z: Partial<WierszOdbioru> = {}): WierszOdbioru => ({
  stan,
  dzien: DZIS,
  refs: [],
  rodzaj: stan === 'BLAD' ? 'TRWALY' : null,
  automat: false,
  klikMs: o(klik),
  wynikMs: o(klik) + 30_000,
  powod: null,
  ...z,
})

describe('ocenAutomatuPoPrzesylkach: okno zbierania, start dnia i godzina graniczna', () => {
  it('bez przesyłek czeka na pierwszą', () => {
    expect(ocenAutomatuPoPrzesylkach(wejscie('09:00'))).toMatchObject({ decyzja: 'CZEKA', nowe: 0 })
  })

  it('pierwsza przesyłka dnia: czeka okno zbierania, potem zamawia bez „drugi”', () => {
    expect(ocenAutomatuPoPrzesylkach(wejscie('09:30', { przesylki: przes('09:00') }))).toMatchObject({ decyzja: 'CZEKA', nowe: 1, kiedyMin: min('10:00'), powod: '1 przesyłka czeka na kuriera: automat zamówi ją o 10:00' })
    expect(ocenAutomatuPoPrzesylkach(wejscie('10:00', { przesylki: przes('09:00', '09:50') }))).toMatchObject({ decyzja: 'ZAMOW', nowe: 2, drugi: false })
  })

  it(`ostatnie zamówienie pół godziny przed godziną graniczną, nawet gdy przesyłka czeka krócej niż ${OKNO_ZBIERANIA_MIN} min`, () => {
    expect(ocenAutomatuPoPrzesylkach(wejscie('14:20', { przesylki: przes('14:10') }))).toMatchObject({ decyzja: 'CZEKA', kiedyMin: min('14:30') })
    expect(ocenAutomatuPoPrzesylkach(wejscie('14:30', { przesylki: przes('14:10') }))).toMatchObject({ decyzja: 'ZAMOW' })
    expect(ocenAutomatuPoPrzesylkach(wejscie('14:40', { przesylki: przes('14:38') }))).toMatchObject({ decyzja: 'CZEKA', kiedyMin: min('14:43') })
    expect(ocenAutomatuPoPrzesylkach(wejscie('14:43', { przesylki: przes('14:38') }))).toMatchObject({ decyzja: 'ZAMOW' })
  })

  it('przesyłka tuż przed godziną graniczną: pasek nie podaje godziny po granicy, mówi „następny dzień odbioru”', () => {
    const d = ocenAutomatuPoPrzesylkach(wejscie('14:57', { przesylki: przes('14:57') }))
    expect(d).toMatchObject({ decyzja: 'CZEKA', kiedyMin: null })
    expect(d.decyzja === 'CZEKA' && d.powod).toContain('następnym dniu odbioru')
  })

  it('przesyłki po przyjętym odbiorze: zamówienie z „drugi”, opis „powstały po zamówieniu odbioru”', () => {
    const z = [zam('ZAMOWIONY', '11:03', { refs: ['X1'] })]
    const d = ocenAutomatuPoPrzesylkach(wejscie('12:45', { przesylki: przes('12:30', '12:40'), zamowienia: z }))
    expect(d).toMatchObject({ decyzja: 'CZEKA', nowe: 2, kiedyMin: min('13:30'), powod: '2 przesyłki powstały po zamówieniu odbioru: automat zamówi je o 13:30' })
    expect(ocenAutomatuPoPrzesylkach(wejscie('13:30', { przesylki: przes('12:30', '12:40'), zamowienia: z }))).toMatchObject({ decyzja: 'ZAMOW', nowe: 2, drugi: true })
  })

  it('przesyłka sprzed ostatniego zamówienia, ale spoza przyjętych odbiorów (etykieta ponowiona po błędzie) wchodzi do zamówienia', () => {
    // granica po przesyłkach: host podaje tylko przesyłki spoza przyjętych odbiorów, bez porównania z chwilą kliknięcia
    const z = [zam('ZAMOWIONY', '10:00', { refs: ['X1'], automat: true })]
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: przes('09:50'), zamowienia: z }))).toMatchObject({ decyzja: 'ZAMOW', nowe: 1, drugi: true })
  })

  it(`przed ${START_DNIA_MIN / 60}:00 nie zamawia, także przesyłek z wczoraj; o starcie zamawia je od razu`, () => {
    const wczoraj = [{ ref: 'W1', utworzonaMs: o('16:00', WCZORAJ), sprawdzonaMs: o('00:40'), wylaczona: false }]
    expect(ocenAutomatuPoPrzesylkach(wejscie('00:42', { przesylki: wczoraj }))).toMatchObject({ decyzja: 'CZEKA', kiedyMin: START_DNIA_MIN })
    const rano = [{ ...wczoraj[0]!, sprawdzonaMs: o('06:50') }]
    expect(ocenAutomatuPoPrzesylkach(wejscie('06:58', { przesylki: rano }))).toMatchObject({ decyzja: 'CZEKA', powod: '1 przesyłka czeka na kuriera: automat zamówi odbiór od 07:00' })
    expect(ocenAutomatuPoPrzesylkach(wejscie('07:00', { przesylki: rano }))).toMatchObject({ decyzja: 'ZAMOW', nowe: 1 })
  })

  it('przesyłki z wczoraj: liczą się tylko z udanym odczytem śledzenia z ostatnich 2 h', () => {
    const bez = [{ ref: 'W1', utworzonaMs: o('16:00', WCZORAJ), sprawdzonaMs: null, wylaczona: false }]
    expect(ocenAutomatuPoPrzesylkach(wejscie('08:00', { przesylki: bez }))).toMatchObject({ decyzja: 'CZEKA', nowe: 0, kiedyMin: null })
    const stary = [{ ...bez[0]!, sprawdzonaMs: o('05:30') }]
    expect(ocenAutomatuPoPrzesylkach(wejscie('08:00', { przesylki: stary }))).toMatchObject({ decyzja: 'CZEKA', nowe: 0 })
    const swiezy = [{ ...bez[0]!, sprawdzonaMs: o('07:40') }]
    expect(ocenAutomatuPoPrzesylkach(wejscie('08:00', { przesylki: swiezy }))).toMatchObject({ decyzja: 'ZAMOW', nowe: 1 })
  })

  it('dzień odbioru jutro (po godzinie granicznej albo po „Przyjechał”): czekają na start dnia odbioru', () => {
    const d = ocenAutomatuPoPrzesylkach(wejscie('16:30', { dzien: '2026-12-03', granicaMin: null, przesylki: przes('15:40', '16:00') }))
    expect(d).toMatchObject({ decyzja: 'CZEKA', nowe: 2, kiedyMin: null, powod: '2 przesyłki czekają na kuriera na 03.12: automat zamówi odbiór w dniu odbioru od 07:00' })
  })
})

describe('ocenAutomatuPoPrzesylkach: limit przyjętych zamówień', () => {
  const przyjete = (n: number) => Array.from({ length: n }, (_, i) => zam('ZAMOWIONY', `0${8 + i}:00`.slice(-5), { automat: true, refs: [`Z${i}`] }))
  it('przed ostatnim zamówieniem dnia ostatnie miejsce w limicie czeka na godzinę ostatniego zamówienia', () => {
    const d = ocenAutomatuPoPrzesylkach(wejscie('12:00', { przesylki: przes('10:30'), zamowienia: przyjete(2) }))
    expect(d).toMatchObject({ decyzja: 'CZEKA', kiedyMin: min('14:30') })
    expect(d.decyzja === 'CZEKA' && d.powod).toContain('ostatnie zamówienie dnia, limit 3')
    expect(ocenAutomatuPoPrzesylkach(wejscie('14:30', { przesylki: przes('10:30'), zamowienia: przyjete(2) }))).toMatchObject({ decyzja: 'ZAMOW' })
  })
  it('po limicie: bez zamówienia, pasek mówi o następnym dniu albo ręcznym zamówieniu', () => {
    const d = ocenAutomatuPoPrzesylkach(wejscie('14:40', { przesylki: przes('14:00'), zamowienia: przyjete(3) }))
    expect(d).toMatchObject({ decyzja: 'STOP', alert: false, zatrzymany: false })
    expect(d.decyzja === 'STOP' && d.powod).toContain('limit konta')
  })
  it('ręczne zamówienia nie zużywają limitu automatu; pole konta: 1–20, inaczej domyślny', () => {
    const reczne = [zam('ZAMOWIONY', '08:00', { refs: ['R1'] }), zam('ZAMOWIONY', '09:00', { refs: ['R2'] }), zam('ZAMOWIONY', '10:00', { refs: ['R3'] })]
    expect(ocenAutomatuPoPrzesylkach(wejscie('12:00', { przesylki: przes('10:30'), zamowienia: reczne }))).toMatchObject({ decyzja: 'ZAMOW' })
    expect([limitZamowien(5), limitZamowien('2'), limitZamowien(0), limitZamowien(''), limitZamowien(undefined), limitZamowien(2.5)]).toEqual([5, 2, 3, 3, 3, 3])
  })
})

describe('ocenAutomatuPoPrzesylkach: odmowy i błędy przejściowe', () => {
  it('błąd przejściowy: ponowienie z rosnącym odstępem, bez liczenia do limitu odmów', () => {
    const p = przes('08:00')
    const stan = { ...STAN_AUTOMATU_PUSTY, przejsciowe: 2, ostatniaMs: o('10:00') }
    expect(odstepPonowieniaMin(1)).toBe(5)
    expect(odstepPonowieniaMin(2)).toBe(10)
    expect(odstepPonowieniaMin(9)).toBe(30)
    const d = ocenAutomatuPoPrzesylkach(wejscie('10:05', { przesylki: p, stan }))
    expect(d).toMatchObject({ decyzja: 'CZEKA', kiedyMin: min('10:10') })
    expect(d.decyzja === 'CZEKA' && d.powod).toContain('automat ponowi o 10:10')
    // przejściowe odmowy zleceń nie zatrzymują automatu
    const z = [zam('BLAD', '09:00', { automat: true, rodzaj: 'PRZEJSCIOWY' }), zam('BLAD', '09:30', { automat: true, rodzaj: 'PRZEJSCIOWY' })]
    expect(ocenAutomatuPoPrzesylkach(wejscie('10:10', { przesylki: p, stan, zamowienia: z }))).toMatchObject({ decyzja: 'ZAMOW' })
  })

  it(`${MAX_ODMOW_PO_PRZESYLKACH} kliknięcia automatu z samymi pewnymi odmowami = automat zatrzymany dziś z alertem; innego dnia od nowa`, () => {
    const z = [zam('BLAD', '08:00', { automat: true, refs: ['A'] }), zam('BLAD', '09:00', { automat: true, refs: ['B'] })]
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: przes('09:30'), zamowienia: z }))).toMatchObject({ decyzja: 'STOP', alert: true, zatrzymany: true })
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: przes('09:30'), zamowienia: z.map((x) => ({ ...x, dzien: WCZORAJ })) }))).toMatchObject({ decyzja: 'ZAMOW' })
  })

  it('kliknięcie z przyjętym odbiorem albo odmowa wyjaśniona wyłączoną przesyłką nie liczy się do limitu odmów', () => {
    const z = [zam('BLAD', '08:00', { automat: true, refs: ['A', 'ZLA'] }), zam('BLAD', '09:00', { automat: true, refs: ['ZLA'] }), zam('ZAMOWIONY', '09:00', { automat: true, refs: ['A'] })]
    const p = [...przes('09:30'), { ref: 'ZLA', utworzonaMs: o('07:30'), sprawdzonaMs: null, wylaczona: true }]
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: p, zamowienia: z }))).toMatchObject({ decyzja: 'ZAMOW', nowe: 1 })
  })

  it('kilku przewoźników: powtarzalna odmowa grupy jednego przewoźnika wyłącza tylko jego paczki, automat zamawia dalej pozostałe', () => {
    const przewoznicy = new Map([['A1', 'ALLEGRO'], ['A2', 'ALLEGRO'], ['I1', 'INPOST'], ['I2', 'INPOST'], ['I3', 'INPOST']])
    // każda nowa paczka INPOST odrzucona raz, w osobnych kliknięciach (żadna nie dochodzi do wyłączenia przesyłki)
    const z = [
      zam('ZAMOWIONY', '08:00', { automat: true, refs: ['A1'] }),
      zam('BLAD', '08:00', { automat: true, refs: ['I1'] }),
      zam('BLAD', '09:00', { automat: true, refs: ['I2'] }),
      zam('BLAD', '10:00', { automat: true, refs: ['I3'] }),
    ]
    expect(przewoznicyBezOdbioruNaDzien(z, DZIS, przewoznicy)).toEqual(new Set(['INPOST']))
    // jedno kliknięcie z odmową = jeszcze nie; inny dzień, odmowa przejściowa, mieszana grupa i nieznany przewoźnik się nie liczą
    expect(przewoznicyBezOdbioruNaDzien(z.slice(0, 2), DZIS, przewoznicy).size).toBe(0)
    expect(przewoznicyBezOdbioruNaDzien(z, WCZORAJ, przewoznicy).size).toBe(0)
    expect(przewoznicyBezOdbioruNaDzien(z, null, przewoznicy).size).toBe(0)
    expect(przewoznicyBezOdbioruNaDzien(z.map((x) => ({ ...x, rodzaj: 'PRZEJSCIOWY' })), DZIS, przewoznicy).size).toBe(0)
    expect(przewoznicyBezOdbioruNaDzien([zam('BLAD', '08:00', { automat: true, refs: ['I1', 'A2'] }), zam('BLAD', '09:00', { automat: true, refs: ['I2', 'A2'] })], DZIS, przewoznicy).size).toBe(0)
    expect(przewoznicyBezOdbioruNaDzien([zam('BLAD', '08:00', { automat: true, refs: ['Q1'] }), zam('BLAD', '09:00', { automat: true, refs: ['Q2'] })], DZIS, przewoznicy).size).toBe(0)
    expect(przewoznicyBezOdbioruNaDzien([zam('BLAD', '08:00', { refs: ['I1'] }), zam('BLAD', '09:00', { refs: ['I2'] })], DZIS, przewoznicy).size).toBe(0)
    // bez blokady przewoźnika dwie odmowy zatrzymałyby automat dla całego konta (też dla nowej paczki ALLEGRO)
    const p = (wylaczoneInpost: boolean) => [
      { ref: 'I1', utworzonaMs: o('07:30'), sprawdzonaMs: null, wylaczona: wylaczoneInpost },
      { ref: 'I2', utworzonaMs: o('08:30'), sprawdzonaMs: null, wylaczona: wylaczoneInpost },
      { ref: 'I3', utworzonaMs: o('09:40'), sprawdzonaMs: null, wylaczona: wylaczoneInpost },
      { ref: 'A2', utworzonaMs: o('09:30'), sprawdzonaMs: null, wylaczona: false },
    ]
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: p(false), zamowienia: z }))).toMatchObject({ decyzja: 'STOP', zatrzymany: true })
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: p(true), zamowienia: z }))).toMatchObject({ decyzja: 'ZAMOW', nowe: 1 })
  })

  it('zaległość u przewoźnika: pierwsza odmowa wyłącza go na dzień, zwykła odmowa dalej wymaga dwóch, następny dzień od nowa', () => {
    const przewoznicy = new Map([['A1', 'ALLEGRO'], ['I1', 'INPOST'], ['I2', 'INPOST'], ['I3', 'INPOST']])
    const dlug = 'zamówienie kuriera Wysyłam z Allegro: przewoźnik wstrzymał odbiory, zaległość na koncie u przewoźnika (PICKUP_INPOST_DEBT_COLLECTION); nic nie zamówiono'
    const z = [zam('ZAMOWIONY', '08:00', { automat: true, refs: ['A1'] }), zam('BLAD', '08:00', { automat: true, refs: ['I1', 'I2'], powod: dlug })]
    expect(przewoznicyZZalegloscia(z, DZIS, przewoznicy)).toEqual(new Set(['INPOST']))
    expect(przewoznicyBezOdbioruNaDzien(z, DZIS, przewoznicy)).toEqual(new Set(['INPOST']))
    // mieszana grupa: przewoźnik z kodu odmowy; kod z przewoźnikiem spoza grupy = wspólny przewoźnik grupy
    expect(przewoznicyZZalegloscia([zam('BLAD', '08:00', { automat: true, refs: ['I1', 'A1'], powod: dlug })], DZIS, przewoznicy)).toEqual(new Set(['INPOST']))
    expect(przewoznicyZZalegloscia([zam('BLAD', '08:00', { automat: true, refs: ['A1'], powod: dlug.replace('INPOST', 'DPD') })], DZIS, przewoznicy)).toEqual(new Set(['ALLEGRO']))
    // następny dzień, odmowa ręczna i przejściowa: bez wyłączenia
    expect(przewoznicyZZalegloscia(z, WCZORAJ, przewoznicy).size).toBe(0)
    expect(przewoznicyZZalegloscia([{ ...z[1]!, automat: false }], DZIS, przewoznicy).size).toBe(0)
    expect(przewoznicyZZalegloscia([{ ...z[1]!, rodzaj: 'PRZEJSCIOWY' }], DZIS, przewoznicy).size).toBe(0)
    // regresja: jedna zwykła odmowa trwała nie wyłącza przewoźnika
    expect(przewoznicyBezOdbioruNaDzien([zam('BLAD', '08:00', { automat: true, refs: ['I1'], powod: 'Allegro odrzuciło zamówienie odbioru (PICKUP_TIME_NOT_AVAILABLE)' })], DZIS, przewoznicy).size).toBe(0)
    // odmowa z zaległością nie mówi nic o przesyłce: bez podziału na pojedyncze i bez wyłączenia, także po dwóch dniach
    expect(ocenPrzesylkePoOdmowach('I1', z, null)).toMatchObject({ pojedynczo: false, wylaczona: false, odmowa: null })
    expect(ocenPrzesylkePoOdmowach('I1', [...z, { ...z[1]!, dzien: WCZORAJ, klikMs: o('08:00') - 86_400_000, wynikMs: o('08:00') - 86_400_000 + 30_000 }], null)).toMatchObject({ pojedynczo: false, wylaczona: false })
    // przesyłki odrzuconego zlecenia zeszły z listy czekających: przewoźnik z kodu odmowy dalej wyłączony
    expect(przewoznicyZZalegloscia([z[1]!], DZIS, new Map())).toEqual(new Set(['INPOST']))
    // ręczne zamówienie przyjęte po odmowie (zaległość spłacona) zdejmuje blokadę
    const reczne = zam('ZAMOWIONY', '09:00', { refs: ['I1', 'I2'] })
    expect(przewoznicyZZalegloscia([...z, reczne], DZIS, przewoznicy).size).toBe(0)
    expect(przewoznicyZZalegloscia([...z, { ...reczne, refs: ['A1'] }], DZIS, przewoznicy)).toEqual(new Set(['INPOST']))
    // odmowy z zaległością nie liczą się do limitu odmów dnia (konto nie staje)
    const dwieZal = [zam('BLAD', '08:00', { automat: true, refs: ['I1'], powod: dlug }), zam('BLAD', '09:00', { automat: true, refs: ['I2'], powod: dlug })]
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: [{ ref: 'A2', utworzonaMs: o('09:30'), sprawdzonaMs: null, wylaczona: false }], zamowienia: dwieZal }))).toMatchObject({ decyzja: 'ZAMOW' })
    // przesyłka odmowy dalej czeka niewyłączona (przewoźnik nieznany, blokada jej nie obejmuje): dwie odmowy zatrzymują konto
    const czekaNieznana = [{ ref: 'I1', utworzonaMs: o('07:30'), sprawdzonaMs: null, wylaczona: false }]
    const dwieZalTaSama = [zam('BLAD', '08:00', { automat: true, refs: ['I1'], powod: dlug }), zam('BLAD', '09:00', { automat: true, refs: ['I1'], powod: dlug })]
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: czekaNieznana, zamowienia: dwieZalTaSama }))).toMatchObject({ decyzja: 'STOP', zatrzymany: true })
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: czekaNieznana, zamowienia: dwieZalTaSama.slice(0, 1) })).decyzja).not.toBe('STOP')
    // wyłączone paczki InPost nie zatrzymują konta: automat zamawia nową paczkę ALLEGRO
    const p = [
      { ref: 'I1', utworzonaMs: o('07:30'), sprawdzonaMs: null, wylaczona: true },
      { ref: 'I2', utworzonaMs: o('07:40'), sprawdzonaMs: null, wylaczona: true },
      { ref: 'I3', utworzonaMs: o('08:30'), sprawdzonaMs: null, wylaczona: true },
      { ref: 'A2', utworzonaMs: o('09:30'), sprawdzonaMs: null, wylaczona: false },
    ]
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:00', { przesylki: p, zamowienia: z }))).toMatchObject({ decyzja: 'ZAMOW', nowe: 1 })
  })

  it('pewna odmowa bez wysłania: ta sama lista nie wraca, nowa przesyłka daje próbę; druga taka odmowa = zatrzymany', () => {
    const p = przes('08:00')
    const z = ocenAutomatuPoPrzesylkach(wejscie('10:00', { przesylki: p }))
    expect(z).toMatchObject({ decyzja: 'ZAMOW' })
    const lista = z.decyzja === 'ZAMOW' ? z.lista : ''
    const stan = { ...STAN_AUTOMATU_PUSTY, bezWyslania: 1, lista, powod: 'przesyłka innego przewoźnika' }
    const d = ocenAutomatuPoPrzesylkach(wejscie('10:02', { przesylki: p, stan }))
    expect(d).toMatchObject({ decyzja: 'CZEKA', kiedyMin: null })
    expect(d.decyzja === 'CZEKA' && d.powod).toContain('poprzednia próba dla tych przesyłek nic nie zamówiła (przesyłka innego przewoźnika)')
    expect(ocenAutomatuPoPrzesylkach(wejscie('11:30', { przesylki: [...p, ...przes('10:20')], stan }))).toMatchObject({ decyzja: 'ZAMOW' })
    const dwie = ocenAutomatuPoPrzesylkach(wejscie('11:30', { przesylki: [...p, ...przes('10:20')], stan: { ...stan, bezWyslania: 2 } }))
    expect(dwie).toMatchObject({ decyzja: 'STOP', alert: true, zatrzymany: true })
  })
})

describe('ocenAutomatuPoPrzesylkach: bezpieczniki', () => {
  const p = przes('08:00')
  it('zamówienie w toku = STOP bez zatrzymania; niewiadoma = zatrzymany bez drugiego alertu', () => {
    expect(ocenAutomatuPoPrzesylkach(wejscie('10:00', { przesylki: p, zamowienia: [zam('TWORZENIE', '09:59')] }))).toMatchObject({ decyzja: 'STOP', alert: false, zatrzymany: false })
    expect(ocenAutomatuPoPrzesylkach(wejscie('10:00', { przesylki: p, zamowienia: [zam('NIEJEDNOZNACZNY', '07:00', { dzien: '2026-12-03' })] }))).toMatchObject({ decyzja: 'STOP', alert: false, zatrzymany: true })
  })
  it('ręczne „nie przyjął” na ten dzień = zatrzymany', () => {
    expect(ocenAutomatuPoPrzesylkach(wejscie('10:00', { przesylki: przes('08:00', '09:00'), zamowienia: [zam('BLAD', '07:00', { rodzaj: 'RECZNE' })] }))).toMatchObject({ decyzja: 'STOP', zatrzymany: true })
  })
  it('brak harmonogramu i dzień wolny = STOP bez alertu', () => {
    expect(ocenAutomatuPoPrzesylkach(wejscie('10:00', { dzien: null, przesylki: p }))).toMatchObject({ decyzja: 'STOP', alert: false })
    expect(ocenAutomatuPoPrzesylkach(wejscie('10:00', { dzienRoboczy: false, przesylki: p }))).toMatchObject({ decyzja: 'STOP', alert: false })
  })
  it('przesyłka wyłączona nie uruchamia automatu', () => {
    expect(ocenAutomatuPoPrzesylkach(wejscie('10:00', { przesylki: [{ ref: 'Z', utworzonaMs: o('08:00'), sprawdzonaMs: null, wylaczona: true }] }))).toMatchObject({ decyzja: 'CZEKA', nowe: 0 })
  })
})

describe('ocenPrzesylkePoOdmowach i wydzielPojedyncze', () => {
  it('odmowa wskazująca przesyłkę wyłącza ją od razu; jedna odmowa grupy bez wskazania = osobno; dwie = wyłączona', () => {
    const wsk = [zam('BLAD', '09:00', { automat: true, refs: ['A1', 'B2'], powod: 'Allegro odrzuciło (HTTP 422 B2 is already in another pickup)' })]
    expect(ocenPrzesylkePoOdmowach('B2', wsk, null)).toMatchObject({ wylaczona: true })
    expect(ocenPrzesylkePoOdmowach('A1', wsk, null)).toMatchObject({ wylaczona: false, pojedynczo: true })
    const dwie = [zam('BLAD', '09:00', { automat: true, refs: ['A1', 'B2'] }), zam('BLAD', '09:10', { automat: true, refs: ['B2'] })]
    expect(ocenPrzesylkePoOdmowach('B2', dwie, null)).toMatchObject({ wylaczona: true, pojedynczo: false })
    // odmowa przejściowa się nie liczy
    expect(ocenPrzesylkePoOdmowach('B2', [zam('BLAD', '09:00', { automat: true, refs: ['B2'], rodzaj: 'PRZEJSCIOWY' }), zam('BLAD', '09:10', { automat: true, refs: ['B2'], rodzaj: 'PRZEJSCIOWY' })], null)).toMatchObject({ wylaczona: false })
  })
  it('zmiana stanu przesyłki albo ręczne zamówienie z jej udziałem zdejmuje wyłączenie', () => {
    const dwie = [zam('BLAD', '09:00', { automat: true, refs: ['B2'] }), zam('BLAD', '09:10', { automat: true, refs: ['B2'] })]
    expect(ocenPrzesylkePoOdmowach('B2', dwie, o('09:30'))).toMatchObject({ wylaczona: false })
    expect(ocenPrzesylkePoOdmowach('B2', [...dwie, zam('NIEJEDNOZNACZNY', '09:40', { refs: ['B2'] })], null)).toMatchObject({ wylaczona: false })
  })
  it('wydzielPojedyncze: przesyłki z jedną odmową idą osobno, reszta grupy zostaje razem', () => {
    const g = wydzielPojedyncze([{ klucz: 'ORLEN', opis: 'ORLEN', przesylki: ['A', 'B', 'C'], dni: [] }], new Set(['B', 'C']))
    expect(g.map((x) => [x.klucz, x.przesylki])).toEqual([['ORLEN', ['A']], ['ORLEN.j1', ['B']], ['ORLEN.j2', ['C']]])
  })
})

describe('zamkniecieDnia: godzina graniczna jak w harmonogramie', () => {
  it('„wyślemy dziś do” albo koniec okna minus zapas, co wcześniej', () => {
    expect(zamkniecieDnia(min('13:00'), { doMin: min('16:00') })).toBe(min('13:00'))
    expect(zamkniecieDnia(min('17:00'), { doMin: min('16:00') })).toBe(min('16:00') - MIN_OKNO_DZIS_MIN)
  })
})

describe('statusAutomatu: stan drogi z bazy zamiast surowego kodu przewoźnika', () => {
  it('przesyłka czekająca: ze stanem drogi = „czeka”, bez śledzenia = null', () => {
    expect(statusAutomatu({ trackState: 'UTWORZONA' })).toBe('PRZED_NADANIEM')
    expect(statusAutomatu({ trackState: 'NIEZNANY' })).toBe('PRZED_NADANIEM')
    expect(statusAutomatu({ trackState: null })).toBeNull()
  })
  it('paczka DPD sprawdzona przez śledzenie liczy się do progu automatu (wcześniej kod liczbowy dawał „niepewną”)', () => {
    const teraz = o('10:00')
    const paczka = { wagaKg: 2, utworzonaMs: o('09:00'), status: statusAutomatu({ trackState: 'UTWORZONA' }), sprawdzonaMs: o('09:30') }
    expect(paczkiCzekajace([paczka], [], teraz, o('00:00'))).toMatchObject({ liczba: 1, niepewne: 0 })
    expect(paczkiCzekajace([{ ...paczka, status: '030103' }], [], teraz, o('00:00'))).toMatchObject({ liczba: 0, niepewne: 1 })
  })
  it('DPD: paczki z wczorajszego wieczoru po końcu wczorajszego okna liczą się do zamówienia na dziś', () => {
    const odbiory = [{ dzien: WCZORAJ, koniecMs: o('17:00', WCZORAJ), przyjazdMs: null }]
    const wieczor = { wagaKg: 3, utworzonaMs: o('18:30', WCZORAJ), status: statusAutomatu({ trackState: 'UTWORZONA' }), sprawdzonaMs: o('07:30') }
    const zabrana = { wagaKg: 1, utworzonaMs: o('12:00', WCZORAJ), status: 'PRZED_NADANIEM', sprawdzonaMs: o('07:30') }
    expect(paczkiCzekajace([wieczor, zabrana], odbiory, o('08:00'), o('00:00'))).toMatchObject({ liczba: 1, wagaKg: 3, niepewne: 1 })
  })
})
