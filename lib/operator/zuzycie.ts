// Liczniki zużycia firmy dla API operatora. Wyłącznie klient TEJ firmy (RLS) i wyłącznie liczby: żadnego
// wiersza zamówienia, klienta ani produktu nie zwracamy. Ten sam licznik zamówień w miesiącu czyta baner panelu
// (przekroczony limit pakietu, lib/hosting/konto.ts).
import type { PrismaClient } from '@prisma/client'
import { ApiInputError } from '@/lib/api/odpowiedzi'
import { fromWarsaw, toWarsaw } from '@/lib/rdzen/kalendarz'

export interface Okres {
  od: Date
  do: Date
  pelnyMiesiac: boolean
}

const MAX_DNI = 366
const ISO_RE = /^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/

/** Granice miesiąca kalendarzowego w strefie Europe/Warsaw (RRRR-MM) jako chwile UTC. */
export function miesiacWarszawa(rok: number, miesiac: number): { od: Date; do: Date } {
  const pad = (n: number) => String(n).padStart(2, '0')
  const nast = miesiac === 12 ? { r: rok + 1, m: 1 } : { r: rok, m: miesiac + 1 }
  return { od: fromWarsaw(`${rok}-${pad(miesiac)}-01`, 0), do: fromWarsaw(`${nast.r}-${pad(nast.m)}-01`, 0) }
}

/** Okres z zapytania (kontrakt 4.3): `miesiac` albo `od`+`do`, domyślnie bieżący miesiąc w Polsce. */
export function parseOkres(q: URLSearchParams, now: Date): Okres {
  const m = q.get('miesiac')
  const od = q.get('od')
  const doo = q.get('do')
  if (m !== null) {
    if (od !== null || doo !== null) throw new ApiInputError('Podaj albo miesiac, albo od i do', 'miesiac')
    const x = /^(\d{4})-(\d{2})$/.exec(m)
    const mies = x ? Number(x[2]) : 0
    if (!x || mies < 1 || mies > 12) throw new ApiInputError('miesiac w formacie RRRR-MM', 'miesiac')
    return { ...miesiacWarszawa(Number(x[1]), mies), pelnyMiesiac: true }
  }
  if (od !== null || doo !== null) {
    // r2: tylko ISO (jak daty konta hostingu); `new Date` sam przyjąłby też „2026” albo „1 Jan 2026”
    const a = od && ISO_RE.test(od) ? new Date(od) : null
    const b = doo && ISO_RE.test(doo) ? new Date(doo) : null
    if (!a || Number.isNaN(a.getTime())) throw new ApiInputError('od musi być datą ISO', 'od')
    if (!b || Number.isNaN(b.getTime())) throw new ApiInputError('do musi być datą ISO', 'do')
    if (b <= a) throw new ApiInputError('do musi być po od', 'do')
    if (b.getTime() - a.getTime() > MAX_DNI * 86_400_000) throw new ApiInputError(`Okres najwyżej ${MAX_DNI} dni`, 'do')
    return { od: a, do: b, pelnyMiesiac: false }
  }
  const [rok, mies] = toWarsaw(now).day.split('-').map(Number) as [number, number]
  return { ...miesiacWarszawa(rok, mies), pelnyMiesiac: true }
}

export interface ZuzycieFirmy {
  zamowienia: { razem: number; wgKanalu: Record<string, number> }
  ai: { wywolania: number; tokenyWejscie: number; tokenyWyjscie: number; kosztGrosze: number }
  kontaKanalow: number
}

/** Zamówienia przyjęte w okresie (chwila przyjęcia do Kompletora), bez podzamówień „dośle później”. */
export async function zamowieniaWOkresie(db: PrismaClient, od: Date, doo: Date): Promise<{ razem: number; wgKanalu: Record<string, number> }> {
  const rows = await db.order.groupBy({ by: ['channel'], where: { createdAt: { gte: od, lt: doo }, parentOrderId: null }, _count: { _all: true } })
  const wgKanalu: Record<string, number> = {}
  let razem = 0
  for (const r of rows) {
    if (!r._count._all) continue
    wgKanalu[r.channel] = r._count._all
    razem += r._count._all
  }
  return { razem, wgKanalu }
}

/** Aktywne konta kanałów sprzedaży (bez dostawców AI). */
export async function liczbaKontKanalow(db: PrismaClient): Promise<number> {
  return db.channelConfig.count({ where: { active: true, channel: { not: 'AI' } } })
}

export async function zuzycieFirmy(db: PrismaClient, okres: Okres): Promise<ZuzycieFirmy> {
  const [zamowienia, ai, kontaKanalow] = await Promise.all([
    zamowieniaWOkresie(db, okres.od, okres.do),
    db.aiUsage.aggregate({ where: { createdAt: { gte: okres.od, lt: okres.do } }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true, costGrosze: true } }),
    liczbaKontKanalow(db),
  ])
  return {
    zamowienia,
    ai: { wywolania: ai._count._all, tokenyWejscie: ai._sum.inputTokens ?? 0, tokenyWyjscie: ai._sum.outputTokens ?? 0, kosztGrosze: ai._sum.costGrosze ?? 0 },
    kontaKanalow,
  }
}
