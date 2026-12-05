// Diagnoza surowej odpowiedzi getJournalList — sama struktura, bez numerów zamówień i treści. Dane fikcyjne.
import { describe, expect, it } from 'vitest'
import { diagnozaDziennika, kodBledu, opisDiagnozy, strukturaOdpowiedzi, wywolaniaDiagnozy } from './dziennik-diagnoza'

const D = 1_793_000_000

describe('wywolaniaDiagnozy', () => {
  it('trzy warianty: jak dziś, bez filtra typów, od 1 bez filtra; kursor 0 → od 1', () => {
    expect(wywolaniaDiagnozy(0n).map((w) => w.parametry)).toEqual([{ last_log_id: 1, logs_types: [18] }, { last_log_id: 1 }, { last_log_id: 1 }])
    expect(wywolaniaDiagnozy(500n).map((w) => w.parametry)).toEqual([{ last_log_id: 500, logs_types: [18] }, { last_log_id: 500 }, { last_log_id: 1 }])
  })
})

describe('strukturaOdpowiedzi', () => {
  const w = wywolaniaDiagnozy(0n)[1]!
  it('tablica: klucze, liczba wpisów, pola pierwszego, zakres id, histogram typów, zakres dat; bez wartości numerów zamówień', () => {
    const s = strukturaOdpowiedzi(w, {
      status: 'SUCCESS',
      logs: [
        { log_id: 11, log_type: 18, order_id: 987654, object_id: 3, date: D },
        { log_id: '15', log_type: '7', order_id: 987655, object_id: 1, date: String(D + 3600) },
        { log_type: 18, order_id: 987656 },
      ],
    })
    expect(s).toMatchObject({ klucze: ['logs', 'status'], status: 'SUCCESS', typLogs: 'tablica', wpisow: 3, polaPierwszego: ['date', 'log_id', 'log_type', 'object_id', 'order_id'] })
    expect(s.logId).toEqual({ min: '11', max: '15', bezId: 1 })
    expect(s.logType).toEqual({ '18': 2, '7': 1 })
    expect(s.date).toEqual({ min: new Date(D * 1000).toISOString(), max: new Date((D + 3600) * 1000).toISOString() })
    expect(s.parser).toMatchObject({ zdarzen: 1, innyTyp: 1, zle: 1, nieznanyKsztalt: null })
    const txt = opisDiagnozy('firma-testowa', { lastLogId: '0', lastReadAt: null, lastEventAt: null }, [s], new Date(D * 1000))
    expect(txt).not.toMatch(/98765/)
    expect(txt).toContain('logs: tablica; wpisów: 3')
  })

  it('obiekt-mapa: typ „obiekt”, klucze liczbowe, wartości czytane', () => {
    const s = strukturaOdpowiedzi(w, { status: 'SUCCESS', logs: { '21': { id: 21, log_type: 18, order_id: 5, object_id: 2, date: D } } })
    expect(s).toMatchObject({ typLogs: 'obiekt', kluczeLogsLiczbowe: true, wpisow: 1, polaPierwszego: ['date', 'id', 'log_type', 'object_id', 'order_id'] })
    expect(s.parser?.zdarzen).toBe(1)
  })

  it('brak pola, null, zły typ, odpowiedź nie-obiekt', () => {
    expect(strukturaOdpowiedzi(w, { status: 'SUCCESS' })).toMatchObject({ typLogs: 'brak', wpisow: 0 })
    expect(strukturaOdpowiedzi(w, { status: 'SUCCESS', logs: null }).typLogs).toBe('null')
    expect(strukturaOdpowiedzi(w, { status: 'SUCCESS', logs: 'Jan Kowalski' }).typLogs).toBe('inny: string')
    expect(strukturaOdpowiedzi(w, null).typLogs).toBe('inny: odpowiedź null')
    // treść pola nigdy w opisie
    expect(opisDiagnozy('firma-testowa', null, [strukturaOdpowiedzi(w, { status: 'SUCCESS', logs: 'Jan Kowalski' })], new Date())).not.toMatch(/Kowalski/)
  })
})

describe('diagnozaDziennika', () => {
  it('najwyżej trzy wywołania getJournalList; błąd jednego = sam kod, bez treści komunikatu, reszta idzie', async () => {
    const calls: Record<string, unknown>[] = []
    const bl = {
      async call(method: string, params: Record<string, unknown>) {
        expect(method).toBe('getJournalList')
        calls.push(params)
        if (calls.length === 2) throw new Error('BL getJournalList: ERROR_BAD_PARAMETERS zamówienie 12345 klienta Jan')
        return { status: 'SUCCESS', logs: [] }
      },
    }
    const r = await diagnozaDziennika(bl, 0n)
    expect(calls).toHaveLength(3)
    expect(r.map((x) => x.blad)).toEqual([null, 'ERROR_BAD_PARAMETERS', null])
    expect(opisDiagnozy('firma-testowa', null, r, new Date())).not.toMatch(/12345|Jan/)
  })

  it('kodBledu: HTTP albo inny błąd bez treści', () => {
    expect(kodBledu(new Error('BL getJournalList: HTTP 503'))).toBe('HTTP 503')
    expect(kodBledu(new TypeError('fetch failed: tajne'))).toBe('inny błąd (TypeError)')
  })
})
