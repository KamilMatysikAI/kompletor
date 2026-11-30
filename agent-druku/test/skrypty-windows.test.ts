// Skrypty PowerShell agenta: kompilacja pomocnika RAW raz (biblioteka w dane\, nie csc.exe przy każdej etykiecie)
// i przerwanie instalacji, gdy nie da się zawęzić uprawnień folderu z tokenem stanowiska.
import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const SKRYPTY = join(__dirname, '..', 'skrypty')
const run = promisify(execFile)

async function drukRaw(katalog: string): Promise<{ kod: number; stderr: string }> {
  try {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(katalog, 'skrypty', 'druk-raw.ps1')], {
      env: { ...process.env, KOMPLETOR_DRUKARKA: `Kompletor test brak drukarki ${process.pid}`, KOMPLETOR_PLIK: join(katalog, 'e.zpl'), KOMPLETOR_KOPIE: '1' },
      timeout: 60_000,
    })
    return { kod: 0, stderr: '' }
  } catch (e) {
    const x = e as { code?: number; stderr?: string }
    return { kod: Number(x.code ?? -1), stderr: String(x.stderr ?? '') }
  }
}

describe('druk-raw.ps1', () => {
  it.skipIf(process.platform !== 'win32')('pomocnik RAW kompilowany raz do dane\, kolejne wywołanie używa tej samej biblioteki', async () => {
    const k = mkdtempSync(join(tmpdir(), 'kompletor-druk-'))
    mkdirSync(join(k, 'skrypty'))
    mkdirSync(join(k, 'dane'))
    copyFileSync(join(SKRYPTY, 'druk-raw.ps1'), join(k, 'skrypty', 'druk-raw.ps1'))
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(k, 'e.zpl'), '^XA^XZ')
    const r1 = await drukRaw(k)
    // drukarki nie ma: błąd z OpenPrinter (pomocnik się skompilował i zadziałał)
    expect(r1.kod).toBe(1)
    expect(r1.stderr).toMatch(/OpenPrinter/)
    const dll = readdirSync(join(k, 'dane')).filter((f) => /^KompletorRaw-[0-9a-f]{16}\.dll$/.test(f))
    expect(dll).toHaveLength(1)
    const r2 = await drukRaw(k)
    expect(r2.stderr).toMatch(/OpenPrinter/)
    expect(readdirSync(join(k, 'dane')).filter((f) => f.endsWith('.dll'))).toEqual(dll)
  }, 120_000)

  it('parametry wyłącznie ze zmiennych środowiska (bez param() i bez Invoke-Expression)', () => {
    const s = readFileSync(join(SKRYPTY, 'druk-raw.ps1'), 'utf8')
    expect(s).not.toMatch(/^\s*param\s*\(/im)
    expect(s).not.toMatch(/Invoke-Expression|\biex\b/i)
    expect(s).toMatch(/\$env:KOMPLETOR_DRUKARKA/)
  })
})

describe('instaluj.ps1: uprawnienia folderu', () => {
  it('nieudane icacls przerywa instalację (Stop-ZBledem), nie tylko ostrzega', () => {
    const s = readFileSync(join(SKRYPTY, 'instaluj.ps1'), 'utf8')
    const f = s.slice(s.indexOf('function Zawez-Uprawnienia'), s.indexOf('$pelneZrodlo ='))
    expect(f).toMatch(/icacls\.exe/)
    expect(f).toMatch(/Stop-ZBledem/)
    expect(f).not.toMatch(/Uwaga "nie udało się zawęzić/)
  })
})
