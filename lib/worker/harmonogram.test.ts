import { describe, expect, it } from 'vitest'
import { FEED_JOB } from '../produkty/zdjecia-feed'
import { cienOdczytZEnv, HARMONOGRAM_RDZENIA, harmonogramPoStarcie, harmonogramZEnv, ostatniUdanyImport, START_WYLACZNYCH_MS } from './harmonogram'

describe('harmonogram workera z env', () => {
  it('bez zmiennych: sam rdzeń, bez importu katalogu', () => {
    expect(harmonogramZEnv({})).toEqual(HARMONOGRAM_RDZENIA)
    expect(harmonogramZEnv({ KATALOG_IMPORT_CO_GODZIN: '0' })).toEqual(HARMONOGRAM_RDZENIA)
  })

  it('import co N godzin, domyślnie bez sprzedaży (salesDays 0 = bez zamówień BL)', () => {
    const imp = harmonogramZEnv({ KATALOG_IMPORT_CO_GODZIN: '24' }).find((h) => h.kind === 'import-katalogu')
    expect(imp).toEqual({ kind: 'import-katalogu', everyMs: 24 * 3600_000, payload: { salesDays: 0 }, ostatniUdany: ostatniUdanyImport })
    const z90 = harmonogramZEnv({ KATALOG_IMPORT_CO_GODZIN: '6', KATALOG_IMPORT_DNI_SPRZEDAZY: '90' }).at(-1)
    expect(z90?.payload).toEqual({ salesDays: 90 })
  })

  it('zła wartość = błąd na starcie', () => {
    expect(() => harmonogramZEnv({ KATALOG_IMPORT_CO_GODZIN: 'raz' })).toThrow(/KATALOG_IMPORT_CO_GODZIN/)
    expect(() => harmonogramZEnv({ KATALOG_IMPORT_CO_GODZIN: '0.5' })).toThrow(/KATALOG_IMPORT_CO_GODZIN/)
    expect(() => harmonogramZEnv({ KATALOG_IMPORT_CO_GODZIN: '24', KATALOG_IMPORT_DNI_SPRZEDAZY: '-1' })).toThrow(/DNI_SPRZEDAZY/)
    expect(() => harmonogramZEnv({ KATALOG_IMPORT_CO_GODZIN: '24', KATALOG_IMPORT_DNI_SPRZEDAZY: '1.5' })).toThrow(/DNI_SPRZEDAZY/)
  })

  // CIEN_ODCZYT=0 wyłącza odczyt zamówień z kanałów i porównanie z BL (dane osobowe) na serwerze
  it('CIEN_ODCZYT: puste/1 = cień w harmonogramie, 0 = bez cien-*, reszta rdzenia zostaje', () => {
    const kinds = (env: Record<string, string | undefined>) => harmonogramZEnv(env).map((h) => h.kind)
    for (const on of [{}, { CIEN_ODCZYT: '' }, { CIEN_ODCZYT: '1' }, { CIEN_ODCZYT: ' 1 ' }]) {
      expect(kinds(on)).toContain('cien-zamowienia-planuj')
      expect(kinds(on)).toContain('cien-bl-porownanie')
    }
    const off = kinds({ CIEN_ODCZYT: '0' })
    expect(off.filter((k) => k.startsWith('cien-'))).toEqual([])
    expect(off).toContain('rdzen-propagacja-cien') // propagacja stanów to rdzeń, nie odczyt zamówień
    expect(off).toEqual(HARMONOGRAM_RDZENIA.map((h) => h.kind).filter((k) => !k.startsWith('cien-')))
    expect(kinds({ CIEN_ODCZYT: '0', KATALOG_IMPORT_CO_GODZIN: '24' })).toContain('import-katalogu')
  })

  it('CIEN_ODCZYT: zła wartość = błąd na starcie', () => {
    expect(() => harmonogramZEnv({ CIEN_ODCZYT: 'nie' })).toThrow(/CIEN_ODCZYT/)
    expect(() => cienOdczytZEnv({ CIEN_ODCZYT: 'false' })).toThrow(/CIEN_ODCZYT/)
    expect(cienOdczytZEnv({ CIEN_ODCZYT: '0' })).toBe(false)
    expect(cienOdczytZEnv({})).toBe(true)
  })
})

describe('harmonogram tuż po starcie workera', () => {
  it('zadania długie (import katalogu, zdjęcia z feedu) dopiero po kilku minutach od startu (przy wdrożeniu nie bierze ich odchodzący kontener), krótkie od razu', () => {
    const pelny = harmonogramZEnv({ KATALOG_IMPORT_CO_GODZIN: '24' })
    const krotkie = HARMONOGRAM_RDZENIA.filter((h) => h.kind !== FEED_JOB)
    expect(START_WYLACZNYCH_MS).toBeGreaterThanOrEqual(2 * 60_000)
    expect(pelny.map((h) => h.kind)).toEqual(expect.arrayContaining(['import-katalogu', FEED_JOB]))
    expect(harmonogramPoStarcie(pelny, 0)).toEqual(krotkie)
    expect(harmonogramPoStarcie(pelny, START_WYLACZNYCH_MS - 1)).toEqual(krotkie)
    expect(harmonogramPoStarcie(pelny, START_WYLACZNYCH_MS)).toEqual(pelny)
  })
})
