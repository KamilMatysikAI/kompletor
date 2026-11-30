import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAKS_DNI_PRZEGLADU, dniOdPrzegladu, ocen, wczytajWyjatki, zgloszeniaZAudytu, type Wyjatek } from './audyt-zaleznosci.mjs'

// Wynik `npm audit --json` (lockfile v3) w skrócie: porada źródłowa w `via` pakietu, pakiety nad nią dziedziczą ją nazwą.
const audyt = {
  auditReportVersion: 2,
  vulnerabilities: {
    narzedzie: { name: 'narzedzie', severity: 'high', isDirect: true, via: ['konfiguracja'] },
    konfiguracja: { name: 'konfiguracja', severity: 'high', isDirect: false, via: ['silnik'] },
    silnik: {
      name: 'silnik',
      severity: 'high',
      isDirect: false,
      via: [{ source: 1, name: 'silnik', title: 'Wyciek pamięci', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', severity: 'high' }],
    },
    parser: {
      name: 'parser',
      severity: 'critical',
      isDirect: true,
      via: [{ source: 2, name: 'parser', title: 'Wykonanie kodu', url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff', severity: 'critical' }],
    },
    drobiazg: {
      name: 'drobiazg',
      severity: 'moderate',
      isDirect: true,
      via: [{ source: 3, name: 'drobiazg', title: 'ReDoS', url: 'https://github.com/advisories/GHSA-1111-2222-3333', severity: 'moderate' }],
    },
  },
}

const wyjatek = (w: Partial<Wyjatek> = {}): Wyjatek => ({ zgloszenie: 'GHSA-aaaa-bbbb-cccc', pakiet: 'silnik', powod: 'czeka na wydanie', przeglad: '2026-11-30', ...w })
const DZIS = new Date('2026-12-10T12:00:00Z')

describe('audyt zależności w CI', () => {
  it('bierze tylko porady źródłowe od progu „high”, bez pakietów, które je dziedziczą', () => {
    expect(zgloszeniaZAudytu(audyt).map((z) => `${z.id} ${z.pakiet} ${z.waga}`)).toEqual([
      'GHSA-aaaa-bbbb-cccc silnik high',
      'GHSA-dddd-eeee-ffff parser critical',
    ])
    expect(zgloszeniaZAudytu({ vulnerabilities: {} })).toEqual([])
    expect(() => zgloszeniaZAudytu({ error: { summary: 'brak sieci' } })).toThrow(/brak sieci/)
    expect(() => zgloszeniaZAudytu({})).toThrow(/vulnerabilities/)
  })

  it('zgłoszenie z ważnym wyjątkiem przechodzi, nowe czerwieni', () => {
    const o = ocen(zgloszeniaZAudytu(audyt), [wyjatek()], '.', DZIS)
    expect(o.objete.map((z) => z.pakiet)).toEqual(['silnik'])
    expect(o.nowe.map((z) => z.id)).toEqual(['GHSA-dddd-eeee-ffff'])
    expect(o.poTerminie).toEqual([])
  })

  it('wyjątek pasuje po zgłoszeniu i pakiecie, w swoich katalogach', () => {
    const z = zgloszeniaZAudytu(audyt).filter((x) => x.pakiet === 'silnik')
    expect(ocen(z, [wyjatek({ pakiet: 'inny' })], '.', DZIS).nowe).toHaveLength(1)
    expect(ocen(z, [wyjatek({ katalogi: ['docker/migrator'] })], '.', DZIS).nowe).toHaveLength(1)
    expect(ocen(z, [wyjatek({ katalogi: ['docker/migrator'] })], 'docker/migrator', DZIS).objete).toHaveLength(1)
    expect(ocen(z, [wyjatek({ zgloszenie: 'ghsa-AAAA-bbbb-cccc' })], '.', DZIS).objete).toHaveLength(1)
  })

  it(`przegląd starszy niż ${MAKS_DNI_PRZEGLADU} dni albo z przyszłości czerwieni; nieużyty wyjątek tylko zgłasza`, () => {
    const z = zgloszeniaZAudytu(audyt).filter((x) => x.pakiet === 'silnik')
    expect(dniOdPrzegladu('2026-11-30', new Date('2026-12-30T23:59:00Z'))).toBe(30)
    expect(ocen(z, [wyjatek()], '.', new Date('2026-12-30T23:59:00Z')).poTerminie).toEqual([])
    const po = ocen(z, [wyjatek()], '.', new Date('2026-12-31T00:00:00Z'))
    expect(po.poTerminie.map((p) => p.dni)).toEqual([31])
    expect(po.objete).toEqual([])
    expect(ocen(z, [wyjatek({ przeglad: '2027-01-05' })], '.', DZIS).poTerminie).toHaveLength(1)
    const nieuzyty = wyjatek({ zgloszenie: 'GHSA-zzzz-zzzz-zzzz' })
    expect(ocen([], [nieuzyty], '.', DZIS)).toEqual({ nowe: [], objete: [], poTerminie: [], nieuzyte: [nieuzyty] })
  })

  it('plik wyjątków: wymagane pola i data, jawne błędy', () => {
    expect(() => wczytajWyjatki('{}')).toThrow(/wyjatki/)
    expect(() => wczytajWyjatki(JSON.stringify({ wyjatki: [{ zgloszenie: 'GHSA-x', pakiet: 'p', przeglad: '2026-11-30' }] }))).toThrow(/powod/)
    expect(() => wczytajWyjatki(JSON.stringify({ wyjatki: [wyjatek({ przeglad: '30.11.2026' })] }))).toThrow(/RRRR-MM-DD/)
    expect(() => wczytajWyjatki(JSON.stringify({ wyjatki: [{ ...wyjatek(), katalogi: '.' }] }))).toThrow(/katalogi/)
  })

  it('lista wyjątków w repo jest poprawna, a każdy wpis ma powód i datę przeglądu', () => {
    const w = wczytajWyjatki(readFileSync(path.join(__dirname, 'audyt-zaleznosci-wyjatki.json'), 'utf8'))
    for (const x of w) {
      expect(x.zgloszenie).toMatch(/^GHSA-[\w-]+$/)
      expect(x.powod.length).toBeGreaterThan(40)
    }
  })
})
