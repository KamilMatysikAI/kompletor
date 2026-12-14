// Dane banera konta hostingu w layoucie panelu. Firma bez konta hostingu (OrgMembership.hosting null) =
// zero dodatkowych zapytań i brak banera, czyli panel jak dotąd. Klient firmy z sesji (RLS).
//
// Liczniki zużycia (zamówienia w miesiącu, osoby, konta sklepów) są potrzebne tylko przy ustawionym limicie i trzymane
// w pamięci procesu przez minutę na firmę: layout rysuje się przy każdym przejściu między ekranami, a przekroczenie
// limitu i tak niczego nie blokuje. Samo konto (stan, komunikat) czytane za każdym razem, jednym zapytaniem po kluczu.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '@/lib/db'
import { liczbaKontKanalow, parseOkres } from '@/lib/operator/zuzycie'
import { type Baner, banerHostingu, kontoHostinguFirmy, type LimityHostingu, type StanHostingu, type ZuzycieDoBanera } from './konto'

/** Czas życia liczników banera w pamięci procesu. */
export const LICZNIKI_TTL_MS = 60_000
const MAX_FIRM = 2_000
const pamiec = new Map<string, { at: number; klucz: string; z: ZuzycieDoBanera }>()

/** Tylko dla testów: czyści pamięć liczników. */
export function wyczyscLicznikiBanera(): void {
  pamiec.clear()
}

/**
 * Osoby z dostępem do firmy liczone w panelu: aktywne przynależności. Rola aplikacji nie czyta tabeli kont (`User`),
 * więc konto wyłączone dla całej instalacji (rzadkie, poleceniem administratora) liczy się tu, a w API operatora nie.
 */
export async function liczbaOsobFirmy(db: PrismaClient): Promise<number> {
  return db.membership.count({ where: { active: true } })
}

/** Zamówienia przyjęte w okresie (sam licznik, bez podziału na kanały), bez podzamówień „dośle później”. */
export async function liczbaZamowienWOkresie(db: PrismaClient, od: Date, doo: Date): Promise<number> {
  return db.order.count({ where: { createdAt: { gte: od, lt: doo }, parentOrderId: null } })
}

async function liczniki(db: PrismaClient, l: LimityHostingu, now: Date): Promise<ZuzycieDoBanera> {
  const okres = parseOkres(new URLSearchParams(), now)
  const [zamowieniaWMiesiacu, uzytkownicy, kontaKanalow] = await Promise.all([
    l.zamowieniaNaMiesiac === null ? Promise.resolve(0) : liczbaZamowienWOkresie(db, okres.od, okres.do),
    l.uzytkownicy === null ? Promise.resolve(0) : liczbaOsobFirmy(db),
    l.kontaKanalow === null ? Promise.resolve(0) : liczbaKontKanalow(db),
  ])
  return { zamowieniaWMiesiacu, uzytkownicy, kontaKanalow }
}

export async function banerPanelu(db: PrismaClient, stan: StanHostingu | null | undefined, now = new Date()): Promise<Baner | null> {
  if (!stan) return null
  const konto = await kontoHostinguFirmy(db)
  if (!konto) return null
  const l = konto.limity
  // liczniki tylko, gdy jest jakiś limit (inaczej nie ma czego przekroczyć)
  if (l.zamowieniaNaMiesiac === null && l.uzytkownicy === null && l.kontaKanalow === null) return banerHostingu(konto, null, now)
  const org = organizationIdOf(db)
  // klucz = które limity są ustawione i miesiąc: zmiana limitów albo nowy miesiąc liczy od nowa
  const klucz = `${l.zamowieniaNaMiesiac !== null}|${l.uzytkownicy !== null}|${l.kontaKanalow !== null}|${parseOkres(new URLSearchParams(), now).od.toISOString()}`
  const zapis = pamiec.get(org)
  let z: ZuzycieDoBanera
  if (zapis && zapis.klucz === klucz && now.getTime() - zapis.at < LICZNIKI_TTL_MS && now.getTime() >= zapis.at) z = zapis.z
  else {
    z = await liczniki(db, l, now)
    pamiec.delete(org)
    pamiec.set(org, { at: now.getTime(), klucz, z })
    if (pamiec.size > MAX_FIRM) pamiec.delete(pamiec.keys().next().value as string)
  }
  return banerHostingu(konto, z, now)
}
