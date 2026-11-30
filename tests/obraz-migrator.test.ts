// Etap `migrator` obrazu (CLI Prismy do `migrate deploy` przy starcie kontenera) instaluje zamrożone drzewo
// zależności: własny plik blokady i `npm ci`, bez skryptów instalacyjnych pobranych paczek. Wersje prisma i dotenv
// w blokadzie etapu muszą być te same co w głównym package-lock.json (ta sama Prisma co w developmencie).
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..')

function etap(docker: string, nazwa: string): string {
  const start = docker.search(new RegExp(`^FROM [^\\s]+ AS ${nazwa}$`, 'm'))
  expect(start, `etap ${nazwa}`).toBeGreaterThanOrEqual(0)
  const reszta = docker.slice(start + 1)
  const koniec = reszta.search(/^FROM /m)
  return koniec < 0 ? docker.slice(start) : docker.slice(start, start + 1 + koniec)
}

describe('obraz: etap migrator', () => {
  const docker = readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8').replace(/\r\n/g, '\n')
  const migrator = etap(docker, 'migrator')

  it('instaluje przez npm ci z blokadą etapu i bez skryptów instalacyjnych (żadnego npm install)', () => {
    expect(migrator).not.toMatch(/npm (install|i)\b/)
    expect(migrator).toMatch(/npm ci\b[^\n]*--ignore-scripts/)
    expect(migrator).toMatch(/^COPY docker\/migrator\/package\.json docker\/migrator\/package-lock\.json /m)
  })

  it('blokada etapu: te same wersje prisma i dotenv co główny package-lock.json, pakiety z sumą kontrolną', () => {
    const plik = path.join(ROOT, 'docker', 'migrator', 'package-lock.json')
    expect(existsSync(plik)).toBe(true)
    const glowny = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> }
    const lock = JSON.parse(readFileSync(plik, 'utf8')) as { packages: Record<string, { version?: string; integrity?: string; link?: boolean }> }
    for (const p of ['prisma', 'dotenv']) expect(lock.packages[`node_modules/${p}`]?.version, p).toBe(glowny.packages[`node_modules/${p}`]?.version)
    const bezSumy = Object.entries(lock.packages).filter(([k, v]) => k && !v.link && !v.integrity)
    expect(bezSumy.map(([k]) => k)).toEqual([])
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'docker', 'migrator', 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    for (const [n, v] of Object.entries(pkg.dependencies)) expect(v, `${n} przypięty dokładnie`).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
