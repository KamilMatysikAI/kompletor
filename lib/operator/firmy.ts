// API operatora: to, co dotyczy firm jako całości i tabel bez firmy. Jedyny plik operatora z klientem
// systemowym (lista SYSTEM_CLIENT_ALLOWED w tests/organizacje-izolacja.integration.test.ts), bo operator działa ponad
// firmami: lista firm, osoby z kont panelu (tabela User ma politykę „nikt”) i zapis konta hostingu (rola aplikacji ma
// do niego tylko SELECT). Z tabel z danymi firmy czyta tu wyłącznie Organization, Membership i User — nigdy zamówień,
// klientów ani produktów (liczniki z danych firmy liczy lib/operator/zuzycie.ts klientem tej firmy, pod RLS).
import type { HostingAccount, Prisma, PrismaClient } from '@prisma/client'
import { ORG_ID_RE } from '@/lib/db'
import { parseProfilFirmy } from '@/lib/firma/profil'
import { modulyZUstawien } from '@/lib/operator/moduly'
import { apiZWiersza, daneZWiersza, type KontoHostinguApi, type KontoHostinguDane, takieSame, wierszZDanych } from '@/lib/hosting/konto'

export const AUDYT_HOSTINGU = 'Organization.hosting'

export interface FirmaRef {
  id: string
  slug: string
  name: string
  active: boolean
  createdAt: Date
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/

/** Firma po id albo slugu; nieprawidłowy kształt = null bez zapytania. */
export async function znajdzFirme(sys: PrismaClient, ref: string): Promise<FirmaRef | null> {
  let r: string
  try {
    r = decodeURIComponent(ref).trim().toLowerCase()
  } catch {
    return null // r2: niepoprawne „%” = 404, nie 500
  }
  if (!ORG_ID_RE.test(r) && !SLUG_RE.test(r)) return null
  const sel = { id: true, slug: true, name: true, active: true, createdAt: true } as const
  return (await sys.organization.findUnique({ where: { id: r }, select: sel })) ?? (await sys.organization.findUnique({ where: { slug: r }, select: sel }))
}

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null

async function ostatnieAktywnosci(sys: PrismaClient, ids: string[]): Promise<Map<string, Date | null>> {
  if (!ids.length) return new Map()
  const rows = await sys.membership.groupBy({ by: ['organizationId'], where: { organizationId: { in: ids } }, _max: { lastSeenAt: true } })
  return new Map(rows.map((r) => [r.organizationId, r._max.lastSeenAt]))
}

/** Aktywne osoby wielu firm jednym zapytaniem (ta sama definicja co liczbaUzytkownikow niżej). */
async function liczbyOsob(sys: PrismaClient, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map()
  const rows = await sys.membership.groupBy({ by: ['organizationId'], where: { organizationId: { in: ids }, active: true, user: { active: true } }, _count: { _all: true } })
  return new Map(rows.map((r) => [r.organizationId, r._count._all]))
}

export interface ListaFirmZapytanie {
  limit: number
  po: string | null
  aktywne: 'tak' | 'nie' | 'wszystkie'
  /** Kontrakt, zmiana 1: dołącz stan modułów każdej firmy (z ustawień firmy, bez zapytania na firmę). */
  moduly?: boolean
}

export async function listaFirm(sys: PrismaClient, q: ListaFirmZapytanie) {
  const where: Prisma.OrganizationWhereInput = {
    ...(q.po ? { id: { gt: q.po } } : {}),
    ...(q.aktywne === 'wszystkie' ? {} : { active: q.aktywne === 'tak' }),
  }
  const rows = await sys.organization.findMany({
    where,
    orderBy: { id: 'asc' },
    take: q.limit + 1,
    select: {
      id: true,
      slug: true,
      name: true,
      active: true,
      createdAt: true,
      hostingAccount: { select: { stan: true, pakiet: true } },
      ...(q.moduly ? { settings: true } : {}),
    },
  })
  const strona = rows.slice(0, q.limit)
  const ids = strona.map((r) => r.id)
  const [akt, osoby] = await Promise.all([ostatnieAktywnosci(sys, ids), liczbyOsob(sys, ids)])
  return {
    firmy: strona.map((r) => ({
      id: r.id,
      slug: r.slug,
      nazwa: r.name,
      aktywna: r.active,
      zalozona: r.createdAt.toISOString(),
      ostatniaAktywnosc: iso(akt.get(r.id)),
      hosting: r.hostingAccount ? { stan: r.hostingAccount.stan, pakiet: r.hostingAccount.pakiet } : null,
      osoby: osoby.get(r.id) ?? 0,
      ...(q.moduly ? { moduly: modulyZUstawien((r as { settings?: unknown }).settings) } : {}),
    })),
    nastepna: rows.length > q.limit ? strona[strona.length - 1]!.id : null,
  }
}

const KOLEJNOSC_ROL: Record<string, number> = { WLASCICIEL: 0, BIURO: 1, MAGAZYN: 2 }

export async function szczegolyFirmy(sys: PrismaClient, f: FirmaRef) {
  const [org, czlonkowie, hosting] = await Promise.all([
    sys.organization.findUniqueOrThrow({ where: { id: f.id }, select: { settings: true } }),
    sys.membership.findMany({
      where: { organizationId: f.id },
      select: { role: true, active: true, lastSeenAt: true, createdAt: true, user: { select: { email: true, name: true, active: true } } },
    }),
    sys.hostingAccount.findUnique({ where: { organizationId: f.id } }),
  ])
  const p = parseProfilFirmy(org.settings)
  const maProfil = !!(p.nazwa || p.nip || p.adres || p.email || p.telefon)
  const osoby = czlonkowie
    .map((m) => ({
      email: m.user.email,
      imie: m.user.name,
      rola: m.role,
      aktywna: m.active && m.user.active,
      ostatniaAktywnosc: iso(m.lastSeenAt),
      dolaczyla: m.createdAt.toISOString(),
    }))
    .sort((a, b) => (KOLEJNOSC_ROL[a.rola] ?? 9) - (KOLEJNOSC_ROL[b.rola] ?? 9) || a.email.localeCompare(b.email))
  const ostatnia = czlonkowie.reduce<Date | null>((acc, m) => (m.lastSeenAt && (!acc || m.lastSeenAt > acc) ? m.lastSeenAt : acc), null)
  return {
    id: f.id,
    slug: f.slug,
    nazwa: f.name,
    aktywna: f.active,
    zalozona: f.createdAt.toISOString(),
    ostatniaAktywnosc: iso(ostatnia),
    daneDoFaktury: maProfil
      ? {
          nazwa: p.nazwa,
          nip: p.nip,
          ulica: p.adres?.ulica ?? null,
          kodPocztowy: p.adres?.kodPocztowy ?? null,
          miasto: p.adres?.miasto ?? null,
          kodKraju: p.adres?.kodKraju ?? null,
          email: p.email,
          telefon: p.telefon,
        }
      : null,
    osoby,
    hosting: hosting ? apiZWiersza(hosting) : null,
  }
}

/** Aktywne konta z dostępem do firmy (przynależność i konto osoby aktywne), stan na teraz. */
export async function liczbaUzytkownikow(sys: PrismaClient, organizationId: string): Promise<number> {
  return sys.membership.count({ where: { organizationId, active: true, user: { active: true } } })
}

export async function kontoHostingu(sys: PrismaClient, organizationId: string): Promise<HostingAccount | null> {
  return sys.hostingAccount.findUnique({ where: { organizationId } })
}

/**
 * Zapis (PUT) albo usunięcie (null) konta hostingu w jednej transakcji z wpisem w historii firmy (AuditLog firmy,
 * `actorId` = operator). Identyczne z zapisanym = bez zapisu i bez wpisu. Wiersz firmy zablokowany na czas zapisu
 * (dwa równoległe PUT nie zgubią wpisu w historii).
 */
export async function zapiszKontoHostingu(
  sys: PrismaClient,
  organizationId: string,
  nowe: KontoHostinguDane | null,
  aktor: string,
): Promise<{ hosting: KontoHostinguApi | null; zmienione: boolean }> {
  return sys.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`
    const przedWiersz = await tx.hostingAccount.findUnique({ where: { organizationId } })
    const przed = przedWiersz ? daneZWiersza(przedWiersz) : null
    if (takieSame(przed, nowe)) return { hosting: przedWiersz ? apiZWiersza(przedWiersz) : null, zmienione: false }
    let po: HostingAccount | null = null
    if (nowe) {
      const dane = wierszZDanych(nowe)
      po = await tx.hostingAccount.upsert({ where: { organizationId }, create: { organizationId, ...dane }, update: dane })
    } else {
      await tx.hostingAccount.delete({ where: { organizationId } })
    }
    await tx.auditLog.create({
      data: {
        organizationId,
        entity: AUDYT_HOSTINGU,
        entityId: organizationId,
        actorId: aktor,
        before: (przed ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (nowe ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    })
    return { hosting: po ? apiZWiersza(po) : null, zmienione: true }
  })
}
