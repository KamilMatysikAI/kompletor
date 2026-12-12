// odczyt WZ z wFirmy na nagranych odpowiedziach (tests/nagrania/wfirma-wz, bez danych nabywcy).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { elementyKopiiWfirmy, parseWz, warsawStamp } from './wz-wfirmy'

const NAGRANIA = path.join(__dirname, '..', '..', 'tests', 'nagrania', 'wfirma-wz')
const nagranie = (f: string) => JSON.parse(readFileSync(path.join(NAGRANIA, f), 'utf8')) as Record<string, unknown>
const pierwszy = (f: string) => elementyKopiiWfirmy(nagranie(f)['warehouse_documents'], 'warehouse_document')[0]!

describe('WZ z wFirmy: parsowanie nagranych odpowiedzi', () => {
  it('WZ 142/4/11/26 (90002): numer, data, faktura, magazyn i trzy pozycje po 1 szt.', () => {
    expect(parseWz(pierwszy('wz-142-4-11-26.json'))).toEqual({
      docId: '900000070',
      numer: 'WZ 142/4/11/26',
      data: '2026-11-04',
      utworzono: '2026-11-04 12:51:24',
      magazyn: '900014',
      invoiceId: '900000217',
      opis: '',
      pozycje: [
        { wfirmaGoodId: '90000077', count: 1 },
        { wfirmaGoodId: '90000049', count: 1 },
        { wfirmaGoodId: '90000056', count: 1 },
      ],
    })
  })

  it('WZ 130/4/11/26 i 154/4/11/26 (90001): po 1 szt. towaru 90000021 do faktur SD 130/4/11/26 i SD 154/4/11/26', () => {
    const a = parseWz(pierwszy('wz-130-4-11-26.json'))!
    const b = parseWz(pierwszy('wz-154-4-11-26.json'))!
    expect(a.pozycje.find((l) => l.wfirmaGoodId === '90000021')).toEqual({ wfirmaGoodId: '90000021', count: 1 })
    expect(b.pozycje).toEqual([{ wfirmaGoodId: '90000021', count: 1 }])
    expect([a.invoiceId, b.invoiceId]).toEqual(['900000189', '900000252'])
  })

  it('WZ do faktury SD 127/26/10/26 nie ma towaru 90004 (90000175)', () => {
    const d = parseWz(pierwszy('wz-do-faktury-sd-127-26-10-26.json'))!
    expect(d.numer).toBe('WZ 127/26/10/26')
    expect(d.pozycje.map((l) => l.wfirmaGoodId)).not.toContain('90000175')
  })

  it('pozycja bez towaru albo ilości to błąd (nie 0); dokument bez numeru → null', () => {
    const raw = pierwszy('wz-154-4-11-26.json')
    const bad = JSON.parse(JSON.stringify(raw)) as Record<string, any>
    bad['warehouse_document_contents']['0']['warehouse_document_content']['count'] = ''
    expect(() => parseWz(bad)).toThrow(/nieczytelna pozycja WZ 154\/4\/11\/26/)
    expect(parseWz({ ...raw, fullnumber: '' })).toBeNull()
  })

  it('czas założenia z wFirmy (Warszawa) → UTC, także po zmianie czasu', () => {
    expect(warsawStamp('2026-11-04 13:29:32').toISOString()).toBe('2026-11-04T12:29:32.000Z')
    expect(warsawStamp('2026-10-24 10:00:00').toISOString()).toBe('2026-10-24T08:00:00.000Z')
  })
})
