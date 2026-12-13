// Identyfikator importu stanów: długi (lista komend kanału) zapisany w całości do limitu, w alertach i na ekranie
// skrócony. Baza zastąpiona atrapą dwóch metod (findFirst, create).
import type { PrismaClient } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { idImportuKrotko, MAKS_ID_IMPORTU, PIERWSZY_ODCZYT_MS, zapiszPrzyjetyImport } from './importy-stanow'

function atrapaBazy() {
  const wiersze: Record<string, unknown>[] = []
  const db = {
    channelStockImport: {
      findFirst: async ({ where }: { where: { channel: string; channelAccountId: string; externalRef: string } }) =>
        wiersze.find((w) => w['channel'] === where.channel && w['channelAccountId'] === where.channelAccountId && w['externalRef'] === where.externalRef) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        wiersze.push(data)
        return data
      },
    },
  }
  return { db: db as unknown as PrismaClient, wiersze }
}

const ACC = { channel: 'INPOST_BUY' as const, channelAccountId: 'ib1' }
const NOW = new Date('2026-12-10T10:00:00Z')
const komendy = (n: number) => `IPB:${Array.from({ length: n }, (_, i) => i.toString(16).padStart(32, '0')).join('.')}`

describe('importy stanów: długi identyfikator importu', () => {
  it('lista 30 komend (ok. 1000 znaków) zapisana bez obcięcia; powtórka tej samej paczki bez drugiego wiersza', async () => {
    const { db, wiersze } = atrapaBazy()
    const ref = komendy(30)
    expect(ref.length).toBeGreaterThan(900)
    await zapiszPrzyjetyImport(db, ACC, { externalRef: ref, reference: 'r'.repeat(300), wierszy: 30 }, NOW)
    await zapiszPrzyjetyImport(db, ACC, { externalRef: ref, reference: 'r2', wierszy: 30 }, NOW)
    expect(wiersze).toHaveLength(1)
    expect(wiersze[0]).toMatchObject({ externalRef: ref, wierszy: 30, createdAt: NOW, nextCheckAt: new Date(NOW.getTime() + PIERWSZY_ODCZYT_MS) })
    expect(String(wiersze[0]!['reference'])).toHaveLength(200)
  })

  it('identyfikator dłuższy niż limit: zapisany do limitu', async () => {
    const { db, wiersze } = atrapaBazy()
    await zapiszPrzyjetyImport(db, ACC, { externalRef: 'x'.repeat(MAKS_ID_IMPORTU + 50), reference: 'r', wierszy: 1 }, NOW)
    expect(String(wiersze[0]!['externalRef'])).toHaveLength(MAKS_ID_IMPORTU)
  })

  it('w alertach i na ekranie: krótki bez zmian, długi skrócony do 45 znaków z wielokropkiem', () => {
    expect(idImportuKrotko('12345')).toBe('12345')
    expect(idImportuKrotko('a'.repeat(48))).toBe('a'.repeat(48))
    const k = idImportuKrotko(komendy(30))
    expect(k).toHaveLength(45)
    expect(k.endsWith('…')).toBe(true)
    expect(k.startsWith('IPB:')).toBe(true)
  })
})
