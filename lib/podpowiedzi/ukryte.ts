// podpowiedzi ukryte przyciskiem „Nie pokazuj” na ekranie Raporty. Per firma (nie per osoba), w
// Organization.settings.podpowiedzi.ukryte (bez migracji, wzorzec lib/stanowisko/ustawienia.ts): id podpowiedzi →
// dzień ukrycia i kto ukrył. Ukrycie trwa DNI_UKRYCIA dni (sygnał wraca, jeśli po miesiącu dalej jest prawdziwy,
// np. szczyt za rok), a „Przywróć” zdejmuje je od razu. API i MCP zwracają wszystkie podpowiedzi z polem `ukryta`.
import type { Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '@/lib/db'
import { addDays, toWarsaw, type IsoDay } from '@/lib/rdzen/kalendarz'

export const DNI_UKRYCIA = 30
/** Najwięcej zapisanych ukryć na firmę (najstarsze wypadają). */
export const MAKS_UKRYTYCH = 300
/**
 * id podpowiedzi z silnika: `rodzaj:SKU` albo `spadek:kategoria:<id>`; bez znaków sterujących, rozsądna długość. SKU
 * może mieć spację w środku (lib/produkty/walidacja.ts: 1–64 znaki po `trim`), więc spacja jest dozwolona.
 */
export const ID_PODPOWIEDZI_RE = /^(spadek|szczyt|wzrost|brak_towaru):[^\u0000-\u001f\u007f]{1,160}$/

export interface Ukrycie {
  od: IsoDay
  kto: string
}
export type UkrytePodpowiedzi = Record<string, Ukrycie>

const DZIEN_RE = /^\d{4}-\d{2}-\d{2}$/

function obiekt(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** Ukrycia z ustawień firmy (śmieci pomijane). Czysta. */
export function parseUkryte(settings: Prisma.JsonValue | null | undefined): UkrytePodpowiedzi {
  const out: UkrytePodpowiedzi = {}
  for (const [id, v] of Object.entries(obiekt(obiekt(obiekt(settings)['podpowiedzi'])['ukryte']))) {
    const u = obiekt(v)
    if (ID_PODPOWIEDZI_RE.test(id) && typeof u['od'] === 'string' && DZIEN_RE.test(u['od'])) out[id] = { od: u['od'] as IsoDay, kto: typeof u['kto'] === 'string' ? u['kto'].slice(0, 60) : '' }
  }
  return out
}

/** Czy ukrycie z dnia `od` obowiązuje w dniu `dzis` (DNI_UKRYCIA dni, licząc dzień ukrycia). Czysta. */
export function ukrycieAktywne(u: Ukrycie, dzis: IsoDay): boolean {
  return dzis < addDays(u.od, DNI_UKRYCIA)
}

/** Aktywne ukrycia firmy klienta `db` (RLS) na dzień `now`. */
export async function ukrytePodpowiedzi(db: Pick<PrismaClient, 'organization'>, now = new Date(), organizationId?: string): Promise<UkrytePodpowiedzi> {
  const id = organizationId ?? organizationIdOf(db)
  const org = await db.organization.findUnique({ where: { id }, select: { settings: true } })
  const dzis = toWarsaw(now).day
  return Object.fromEntries(Object.entries(parseUkryte(org?.settings)).filter(([, u]) => ukrycieAktywne(u, dzis)))
}

/**
 * Ukrycie (`ukryj = true`) albo przywrócenie podpowiedzi. Blokada wiersza firmy jak lib/firma/zapis.ts, wygasłe
 * ukrycia sprzątane przy zapisie, ślad w AuditLog. Idempotentne: ponowne ukrycie nie przesuwa daty.
 */
export async function zapiszUkrycie(db: PrismaClient, idPodpowiedzi: string, ukryj: boolean, actorId: string, now = new Date()): Promise<void> {
  if (!ID_PODPOWIEDZI_RE.test(idPodpowiedzi)) throw new Error('Nieprawidłowe id podpowiedzi')
  const id = organizationIdOf(db)
  const dzis = toWarsaw(now).day
  await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`SELECT settings FROM "Organization" WHERE id = ${id} FOR UPDATE`
    if (!rows[0]) throw new Error('Brak firmy klienta')
    const o = obiekt(rows[0].settings) as Record<string, Prisma.JsonValue>
    const przed = parseUkryte(rows[0].settings)
    const aktywne = Object.entries(przed).filter(([, u]) => ukrycieAktywne(u, dzis))
    const bylo = aktywne.some(([k]) => k === idPodpowiedzi)
    if (bylo === ukryj && aktywne.length === Object.keys(przed).length) return
    let nowe = aktywne.filter(([k]) => k !== idPodpowiedzi)
    if (ukryj) nowe.push([idPodpowiedzi, bylo ? przed[idPodpowiedzi]! : { od: dzis, kto: actorId.slice(0, 60) }])
    if (nowe.length > MAKS_UKRYTYCH) nowe = nowe.sort((x, y) => x[1].od.localeCompare(y[1].od)).slice(-MAKS_UKRYTYCH)
    const podpowiedzi = { ...obiekt(o['podpowiedzi']), ukryte: Object.fromEntries(nowe) } as unknown as Prisma.JsonObject
    await tx.organization.update({ where: { id }, data: { settings: { ...o, podpowiedzi } as Prisma.InputJsonValue } })
    if (bylo !== ukryj) {
      await tx.auditLog.create({ data: { entity: 'Organization.podpowiedzi', entityId: id, actorId, before: { id: idPodpowiedzi, ukryta: bylo }, after: { id: idPodpowiedzi, ukryta: ukryj } } })
    }
  })
}
