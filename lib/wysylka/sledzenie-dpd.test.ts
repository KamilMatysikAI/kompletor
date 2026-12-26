// Śledzenie DPD w przebiegu (`SledzenieDpdPrzebiegu.odczyt`): przeadresowanie na nowy numer listu. Atrapa
// DPDInfoServices (tests/dpd-info-atrapa.ts) i minimalna atrapa bazy, dane fikcyjne, zero połączeń.
import type { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DPD_INFO_FID, DPD_INFO_HASLO, DPD_INFO_LOGIN, sledzenieAtrapa, type ZdarzenieAtrapy } from '@/tests/dpd-info-atrapa'
import { SledzenieDpdPrzebiegu } from './sledzenie-dpd'

vi.mock('../db', async (oryginal) => ({ ...(await oryginal<typeof import('../db')>()), organizationIdOf: () => 'org' }))

const A = '1000000000001U'
const B = '0000010000002L'
const C = '0000010000003L'

const db = {
  organization: { findFirst: async () => ({ settings: { przewoznicy: { ustawienia: { dpd: { srodowisko: 'produkcja', masterFid: DPD_INFO_FID, payerFid: DPD_INFO_FID } } } } }) },
  carrierRule: { findMany: async () => [] },
  integrationSecret: { findMany: async () => [] },
} as unknown as PrismaClient

const przeadresowana = (na: string, czas: string): ZdarzenieAtrapy => ({
  kod: '230402',
  opis: 'Przeadresowanie przesyłki zgodnie z dyspozycją',
  czas,
  dane: [{ kod: '01', opis: 'Numer nowej paczki', wartosc: na }],
})
const odebrana: ZdarzenieAtrapy = { kod: '040101', opis: 'Przesyłka odebrana przez Kuriera', czas: '2026-12-01T14:00:00' }

let at: ReturnType<typeof sledzenieAtrapa>
let logi: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  at = sledzenieAtrapa()
  logi = vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => logi.mockRestore())

const przebieg = () =>
  new SledzenieDpdPrzebiegu(db, { env: { DPD_LOGIN: DPD_INFO_LOGIN, DPD_PASSWORD: DPD_INFO_HASLO }, envFallback: true }, { fetch: at.fetchImpl, retry: { attempts: 1, baseDelayMs: 0 } })
const paczka = { carrier: 'DPD' as const, trackingNumber: A, reference: 'ref-1' }
const pytane = () => at.dpdCalls.map((c) => /<waybill>([^<]*)<\/waybill>/.exec(c.body)![1])

describe('SledzenieDpdPrzebiegu.odczyt: przeadresowanie', () => {
  it('łańcuch dwóch przeadresowań zakończony doręczeniem pod trzecim numerem = DORECZONA', async () => {
    at.zdarzenia.set(A, [odebrana, przeadresowana(B, '2026-12-02T09:00:00')])
    at.zdarzenia.set(B, [{ kod: '330135', czas: '2026-12-02T18:00:00' }, przeadresowana(C, '2026-12-03T09:00:00')])
    at.zdarzenia.set(C, [{ kod: '170101', czas: '2026-12-04T07:00:00' }, { kod: '190101', opis: 'Przesyłka doręczona', czas: '2026-12-04T11:00:00' }])
    const p = przebieg()
    expect(await p.odczyt(paczka)).toEqual({
      stan: 'DORECZONA',
      status: '190101',
      opis: 'Przesyłka doręczona',
      czas: '2026-12-04T11:00:00',
      stanDrogi: 'DORECZONA',
      kod: '190101',
      przekazanaO: odebrana.czas,
    })
    expect(pytane()).toEqual([A, B, C])
    expect(p.podsumowanieBledow()).toBeNull()
  })

  it('pętla A → B → A kończy się po dwóch zapytaniach; numer wskazujący na siebie nie jest pytany drugi raz', async () => {
    at.zdarzenia.set(A, [odebrana, przeadresowana(B, '2026-12-02T09:00:00')])
    at.zdarzenia.set(B, [przeadresowana(A, '2026-12-03T09:00:00')])
    expect(await przebieg().odczyt(paczka)).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'W_DRODZE', kod: '230402', czas: '2026-12-03T09:00:00' })
    expect(pytane()).toEqual([A, B])
    at.dpdCalls.length = 0
    at.zdarzenia.set(A, [odebrana, przeadresowana(A, '2026-12-02T09:00:00')])
    expect(await przebieg().odczyt(paczka)).toMatchObject({ stanDrogi: 'W_DRODZE' })
    expect(pytane()).toEqual([A])
  })

  it('najwyżej trzy nowe numery w łańcuchu', async () => {
    const numery = [A, B, C, '0000010000004L', '0000010000005L']
    numery.forEach((n, i) => at.zdarzenia.set(n, [i === 4 ? { kod: '190101', czas: '2026-12-09T09:00:00' } : przeadresowana(numery[i + 1]!, `2026-12-0${i + 2}T09:00:00`)]))
    expect(await przebieg().odczyt(paczka)).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'W_DRODZE' })
    expect(pytane()).toEqual(numery.slice(0, 4))
  })

  it('kilka przeadresowań pod jednym numerem: liczy się najnowsze wg czasu', async () => {
    at.zdarzenia.set(A, [odebrana, przeadresowana(B, '2026-12-02T09:00:00'), przeadresowana(C, '2026-12-03T09:00:00')])
    at.zdarzenia.set(C, [{ kod: '190101', czas: '2026-12-04T11:00:00' }])
    expect(await przebieg().odczyt(paczka)).toMatchObject({ stan: 'DORECZONA' })
    expect(pytane()).toEqual([A, C])
  })

  it('brak zdarzeń przy nowym numerze = wynik ze starego numeru, bez błędu', async () => {
    at.zdarzenia.set(A, [odebrana, przeadresowana(B, '2026-12-02T09:00:00')])
    const p = przebieg()
    expect(await p.odczyt(paczka)).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'W_DRODZE', kod: '230402', czas: '2026-12-02T09:00:00' })
    expect(p.podsumowanieBledow()).toBeNull()
    expect(logi).not.toHaveBeenCalled()
  })

  it('błąd HTTP przy nowym numerze = nieudany odczyt (bez wyniku ze starego numeru), liczony w podsumowaniu', async () => {
    at.zdarzenia.set(A, [odebrana, przeadresowana(B, '2026-12-02T09:00:00')])
    const psuje: typeof at.fetchImpl = async (url, init) => (String(init?.body).includes(`<waybill>${B}</waybill>`) ? new Response('', { status: 503 }) : at.fetchImpl(url, init))
    const zly = new SledzenieDpdPrzebiegu(db, { env: { DPD_LOGIN: DPD_INFO_LOGIN, DPD_PASSWORD: DPD_INFO_HASLO }, envFallback: true }, { fetch: psuje, retry: { attempts: 1, baseDelayMs: 0 } })
    expect(await zly.odczyt(paczka)).toBeNull()
    expect(zly.podsumowanieBledow()).toMatch(/1 odczyt nieudany.*503/)
    // jeden błąd nie wyłącza DPD w przebiegu
    expect(await zly.dotyczy(paczka)).toBe(true)
    expect(String(logi.mock.calls[0]![0])).toMatch(/^\[sledzenie-dpd\] ref-1: .*503/)
  })

  it('najnowsze przeadresowanie bez czytelnego numeru nie zasłania starszego z numerem', async () => {
    at.zdarzenia.set(A, [odebrana, przeadresowana(B, '2026-12-02T09:00:00'), { kod: '230402', czas: '2026-12-03T09:00:00' }])
    at.zdarzenia.set(B, [{ kod: '190101', czas: '2026-12-04T11:00:00' }])
    expect(await przebieg().odczyt(paczka)).toMatchObject({ stan: 'DORECZONA' })
  })

  it('błąd przy pierwszym numerze jak dotąd: brak wyniku i linia w podsumowaniu', async () => {
    at.awarie.push({ status: 503, body: '' })
    const p = przebieg()
    expect(await p.odczyt(paczka)).toBeNull()
    expect(p.podsumowanieBledow()).toMatch(/1 odczyt nieudany/)
  })

  it('sama rejestracja danych nowego numeru nie cofa paczki do „jeszcze nie nadana”', async () => {
    at.zdarzenia.set(A, [odebrana, przeadresowana(B, '2026-12-02T09:00:00')])
    at.zdarzenia.set(B, [{ kod: '030103', czas: '2026-12-02T09:05:00' }])
    expect(await przebieg().odczyt(paczka)).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'W_DRODZE', status: '230402' })
  })
})
