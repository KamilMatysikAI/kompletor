// publiczne śledzenie InPost dla paczek z Base Courier: odczyt przez `SledzenieInpostPrzebiegu` z atrapą odpowiedzi
// InPost (numery zmyślone), zero połączeń z siecią.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Carrier } from '@prisma/client'
import { BASE_COURIER_ZAPIS_KEY } from '../adaptery/basecourier-zapis'
import { INPOST_SHIPX_ZAPIS_KEY } from '../adaptery/inpost-zapis'
import { INPOST_BLEDY_DO_WYLACZENIA, INPOST_MAKS_ODPOWIEDZI, INPOST_SLEDZENIE_URL, SledzenieInpostPrzebiegu } from './sledzenie-inpost'

const NUMER = '600000000000000000000001'
const paczka = (o: { adapterKey?: string; carrier?: Carrier; trackingNumber?: string | null } = {}) => ({
  adapterKey: BASE_COURIER_ZAPIS_KEY,
  carrier: 'PACZKOMATY' as Carrier,
  trackingNumber: NUMER as string | null,
  reference: 'ref-test',
  ...o,
})

/** Atrapa: kolejne odpowiedzi (ostatnia powtarzana), z zapisem żądań. */
function atrapa(...odpowiedzi: (() => Response | Promise<Response>)[]) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    return odpowiedzi[Math.min(calls.length, odpowiedzi.length) - 1]!()
  }
  return { calls, sledzenie: new SledzenieInpostPrzebiegu({ fetch, retry: { attempts: 1, baseDelayMs: 0 } }), fetch }
}
const json = (o: unknown, status = 200) => () => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })

/** Kształt odpowiedzi InPost: zdarzenia od najnowszego. */
const odpowiedz = (status: string, zdarzenia: [string, string][]) => ({
  tracking_number: NUMER,
  service: 'inpost_locker_standard',
  status,
  custom_attributes: { target_machine_id: 'TST01A' },
  tracking_details: zdarzenia.map(([s, datetime]) => ({ status: s, origin_status: 'XX', agency: 'ODDZIAL-TESTOWY', location: null, datetime })),
})

let log: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => log.mockRestore())

describe('odczyt paczki InPost z Base Courier', () => {
  it('returned_to_sender: przekazana na kontrakcie, zwrot na osi, czas najnowszego i pierwszego zdarzenia po nadaniu', async () => {
    const at = atrapa(
      json(
        odpowiedz('returned_to_sender', [
          ['returned_to_sender', '2026-12-05T10:15:00.000+01:00'],
          ['ready_to_pickup', '2026-11-28T09:00:00.000+01:00'],
          ['adopted_at_source_branch', '2026-11-26T20:00:00.000+01:00'],
          ['collected_from_sender', '2026-11-26T14:30:00.000+01:00'],
          ['confirmed', '2026-11-26T08:00:00.000+01:00'],
        ]),
      ),
    )
    const t = await at.sledzenie.odczyt(paczka())
    // dokładnie te pola: nic więcej z odpowiedzi (oddział, punkt) nie wychodzi
    expect(t).toEqual({
      stan: 'PRZEKAZANA',
      status: 'returned_to_sender',
      stanDrogi: 'ZWROT',
      kod: 'returned_to_sender',
      czas: '2026-12-05T10:15:00.000+01:00',
      przekazanaO: '2026-11-26T14:30:00.000+01:00',
    })
    expect(at.calls).toHaveLength(1)
    expect(at.calls[0]!.url).toBe(`${INPOST_SLEDZENIE_URL}/${NUMER}`)
    expect(at.calls[0]!.init).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(at.sledzenie.podsumowanieBledow()).toBeNull()
  })

  it('delivered (kurier InPost): doręczona z czasem doręczenia, także gdy zdarzenia nie idą od najnowszego', async () => {
    const at = atrapa(
      json(
        odpowiedz('delivered', [
          ['confirmed', '2026-12-01T08:00:00.000+01:00'],
          ['delivered', '2026-12-02T12:40:00.000+01:00'],
          ['out_for_delivery', '2026-12-02T07:10:00.000+01:00'],
        ]),
      ),
    )
    expect(await at.sledzenie.odczyt(paczka({ carrier: 'INPOST_KURIER' }))).toMatchObject({
      stan: 'DORECZONA',
      stanDrogi: 'DORECZONA',
      czas: '2026-12-02T12:40:00.000+01:00',
      przekazanaO: '2026-12-02T07:10:00.000+01:00',
    })
  })

  it('ready_to_pickup: w punkcie; undelivered_* jako pierwszy ślad po nadaniu liczy się do daty przekazania', async () => {
    const at = atrapa(json(odpowiedz('ready_to_pickup', [['ready_to_pickup', '2026-12-03T09:00:00.000+01:00'], ['undelivered_wrong_address', '2026-12-02T15:00:00.000+01:00']])))
    expect(await at.sledzenie.odczyt(paczka())).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'W_PUNKCIE', przekazanaO: '2026-12-02T15:00:00.000+01:00' })
  })

  it('confirmed bez zdarzeń po nadaniu: przed nadaniem, bez daty przekazania; brak albo zły tracking_details = bez czasów', async () => {
    const at = atrapa(json(odpowiedz('confirmed', [['confirmed', '2026-12-01T08:00:00.000+01:00']])), json({ status: 'delivered' }), json({ status: 'delivered', tracking_details: [null, { status: 'delivered', datetime: 'wczoraj' }] }))
    expect(await at.sledzenie.odczyt(paczka())).toMatchObject({ stan: 'PRZED_NADANIEM', stanDrogi: 'UTWORZONA', czas: '2026-12-01T08:00:00.000+01:00', przekazanaO: null })
    for (let i = 0; i < 2; i++) expect(await at.sledzenie.odczyt(paczka())).toMatchObject({ stan: 'DORECZONA', czas: null, przekazanaO: null })
  })
})

describe('zwrot z historii', () => {
  it('delivered po returned_to_sender (paczka oddana nadawcy) = zwrot z kodem i czasem zdarzenia zwrotnego', async () => {
    const at = atrapa(
      json(
        odpowiedz('delivered', [
          ['delivered', '2026-12-08T12:00:00.000+01:00'],
          ['returned_to_sender', '2026-12-06T15:30:00.000+01:00'],
          ['pickup_time_expired', '2026-12-05T10:00:00.000+01:00'],
          ['ready_to_pickup', '2026-12-03T10:00:00.000+01:00'],
          ['collected_from_sender', '2026-12-02T14:00:00.000+01:00'],
        ]),
      ),
    )
    expect(await at.sledzenie.odczyt(paczka())).toEqual({
      stan: 'PRZEKAZANA',
      status: 'delivered',
      stanDrogi: 'ZWROT',
      kod: 'returned_to_sender',
      czas: '2026-12-06T15:30:00.000+01:00',
      przekazanaO: '2026-12-02T14:00:00.000+01:00',
    })
  })

  it('droga powrotna po przekroczeniu czasu odbioru (bieżący status zwykły) = zwrot; doręczenie bez zwrotu w historii = doręczona', async () => {
    const at = atrapa(
      json(odpowiedz('adopted_at_source_branch', [['adopted_at_source_branch', '2026-12-06T15:00:00.000+01:00'], ['pickup_time_expired', '2026-12-05T10:00:00.000+01:00'], ['ready_to_pickup', '2026-12-03T10:00:00.000+01:00']])),
      json(odpowiedz('delivered', [['delivered', '2026-12-04T12:00:00.000+01:00'], ['ready_to_pickup', '2026-12-03T10:00:00.000+01:00']])),
    )
    expect(await at.sledzenie.odczyt(paczka())).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'ZWROT', kod: 'pickup_time_expired' })
    expect(await at.sledzenie.odczyt(paczka())).toMatchObject({ stan: 'DORECZONA', stanDrogi: 'DORECZONA', kod: 'delivered' })
  })
})

describe('droga modułu (null)', () => {
  it('status o kształcie kodu, ale nieznany osi i kontraktowi: null bez błędu, kod w logu', async () => {
    const ostrzezenia = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const at = atrapa(json(odpowiedz('status_ktorego_nie_znamy', [['status_ktorego_nie_znamy', '2026-12-03T10:00:00.000+01:00']])))
    expect(await at.sledzenie.odczyt(paczka())).toBeNull()
    expect(at.sledzenie.nieudany(paczka())).toBe(false)
    expect(at.sledzenie.podsumowanieBledow()).toBeNull()
    expect(ostrzezenia.mock.calls).toEqual([['[sledzenie-inpost] ref-test: nieznany kod statusu: status_ktorego_nie_znamy']])
    ostrzezenia.mockRestore()
  })

  it('404, pusta albo nieczytelna treść, brak statusu, status spoza kształtu kodu: null bez błędu', async () => {
    const at = atrapa(json({ message: 'not found' }, 404), () => new Response(''), () => new Response('<html>'), json({}), json([]), json({ status: 'Jan Testowy, ul. Testowa 1' }))
    for (let i = 0; i < 6; i++) expect(await at.sledzenie.odczyt(paczka())).toBeNull()
    expect(at.calls).toHaveLength(6)
    expect(at.sledzenie.podsumowanieBledow()).toBeNull()
    expect(log).not.toHaveBeenCalled()
  })

  it('inny moduł, inny przewoźnik, zły numer: null bez żądania', async () => {
    const at = atrapa(json(odpowiedz('delivered', [])))
    for (const p of [paczka({ adapterKey: INPOST_SHIPX_ZAPIS_KEY }), paczka({ carrier: 'DPD' }), paczka({ trackingNumber: null }), paczka({ trackingNumber: NUMER.slice(1) }), paczka({ trackingNumber: `${NUMER.slice(2)}/x` })]) {
      expect(at.sledzenie.dotyczy(p)).toBe(false)
      expect(await at.sledzenie.odczyt(p)).toBeNull()
    }
    expect(at.calls).toHaveLength(0)
  })
})

describe('błędy InPost', () => {
  it('trzy razy 500: InPost wyłączony do końca przebiegu, jedna linia podsumowania', async () => {
    const at = atrapa(() => new Response('dane odbiorcy', { status: 500 }))
    for (let i = 0; i < INPOST_BLEDY_DO_WYLACZENIA; i++) expect(await at.sledzenie.odczyt(paczka())).toBeNull()
    expect(at.sledzenie.dotyczy(paczka())).toBe(false)
    expect(await at.sledzenie.odczyt(paczka())).toBeNull()
    // wyłączony InPost: paczka niepytana też jest „bez wyniku przez błąd”
    expect(at.sledzenie.nieudany(paczka())).toBe(true)
    expect(at.calls).toHaveLength(3)
    expect(at.sledzenie.podsumowanieBledow()).toBe('Śledzenie InPost: 3 odczyty nieudane, InPost pominięty do końca przebiegu; paczki przekazane czekają do następnego przebiegu, pozostałe poszły drogą modułu (pierwszy błąd: HTTP 500)')
    expect(log.mock.calls.flat().join(' ')).not.toContain('odbiorcy')
  })

  it('429, błąd sieci i za duża odpowiedź liczą się jak błąd; jeden błąd nie wyłącza', async () => {
    const at = atrapa(
      () => new Response('', { status: 429 }),
      () => Promise.reject(new Error('fetch failed')),
      () => new Response(' '.repeat(INPOST_MAKS_ODPOWIEDZI + 1)),
    )
    expect(await at.sledzenie.odczyt(paczka())).toBeNull()
    expect(at.sledzenie.dotyczy(paczka())).toBe(true)
    // błąd ostatniego odczytu, ale tylko dla paczek pytanych w InPost
    expect(at.sledzenie.nieudany(paczka())).toBe(true)
    expect(at.sledzenie.nieudany(paczka({ carrier: 'DPD' }))).toBe(false)
    expect(at.sledzenie.podsumowanieBledow()).toBe('Śledzenie InPost: 1 odczyt nieudany; paczki przekazane czekają do następnego przebiegu, pozostałe poszły drogą modułu (pierwszy błąd: HTTP 429)')
    for (let i = 0; i < 2; i++) expect(await at.sledzenie.odczyt(paczka())).toBeNull()
    expect(at.sledzenie.dotyczy(paczka())).toBe(false)
    expect(log.mock.calls.flat().join(' ')).toMatch(/błąd sieci: fetch failed.*odpowiedź większa niż 1 MB/)
  })

  it('ponowienie w ramach jednego odczytu: 503, potem wynik = bez błędu', async () => {
    const at = atrapa(() => new Response('', { status: 503 }), json(odpowiedz('delivered', [])))
    const s = new SledzenieInpostPrzebiegu({ fetch: at.fetch, retry: { attempts: 2, baseDelayMs: 0 } })
    expect(await s.odczyt(paczka())).toMatchObject({ stan: 'DORECZONA' })
    expect(at.calls).toHaveLength(2)
    expect(s.podsumowanieBledow()).toBeNull()
  })
})

describe('adres usługi', () => {
  it('tylko https w domenie easypack24.net albo inpost.pl', () => {
    for (const url of [INPOST_SLEDZENIE_URL, 'https://sandbox-api-shipx-pl.easypack24.net/v1/tracking/', 'https://api.inpost.pl/v1/tracking']) expect(() => new SledzenieInpostPrzebiegu({ url })).not.toThrow()
    for (const url of ['http://api-shipx-pl.easypack24.net/v1/tracking', 'https://zly.example.invalid/v1/tracking', 'https://zlyinpost.pl/v1', 'https://inpost.pl.example.invalid/v1', 'https://inpost.pl@example.invalid/v1', 'https://inpost.pl/v1?x=1'])
      expect(() => new SledzenieInpostPrzebiegu({ url })).toThrow(/Zły adres śledzenia InPost/)
  })
})
