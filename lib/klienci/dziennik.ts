// Zapis wpisu dziennika podglądów danych klienta (`KLIENT_PODGLAD`): jedna funkcja dla karty zamówienia, PDF faktury,
// szukania po kliencie i kolumny „Klient” na liście. Zasada bez zmian: dane klienta wychodzą dopiero po zapisanym wpisie.
//
// Firma z zawieszonym kontem hostingu czyta klientem tylko do odczytu (`prismaForOrgReadOnly`), więc zapis
// wpisu tym klientem odrzuca Postgres i ekran z danymi klienta padał. Wpis dziennika nie jest zmianą danych firmy, tylko
// śladem odczytu, więc przy kliencie tylko do odczytu zapisujemy go klientem systemowym, z trzema ograniczeniami:
//  - firma zawsze z klienta firmy (`organizationIdOf(db)`, rejestr klientów z sesji panelu), nigdy z parametru, więc
//    wywołujący nie zapisze wpisu w cudzej firmie;
//  - autor: osoba z aktywnym członkostwem w tej firmie (odczyt przez klienta firmy, RLS) albo moduł `system:<moduł>`
//    wołany w tym samym żądaniu panelu (np. nabywca do PDF faktury KSeF: `system:ksef`; worker ma zwykłego klienta, więc
//    tu nie trafia); klucz API (`api:`), inny prefiks albo obca osoba = `ZapisWstrzymanyError`, czyli dane nie wychodzą;
//  - konto hostingu w stanie `suspended` (świeży odczyt klientem firmy); `closed` i każdy inny stan = odmowa.
// Firma bez konta hostingu (self-host) i każdy klient spoza rejestru (transakcja, worker, atrapa w teście) idą
// zwykłą drogą: jeden `auditLog.create` klientem `db`, bez dodatkowych zapytań.
import type { Prisma, PrismaClient } from '@prisma/client'
import { klientTylkoDoOdczytu, organizationIdOf, systemPrisma, ZapisWstrzymanyError } from '../db'
import { stanHostinguFirmy } from '../hosting/konto'

export const PODGLAD_AUDIT = 'KLIENT_PODGLAD'

/** Moduł systemu jako autor wpisu (`system:ksef`, `system:wysylka`); inne prefiksy (`api:`) odpadają. */
const SYSTEM_MODUL = /^system:[a-z0-9_-]{1,40}$/

export interface WpisPodgladu {
  /** Order.id albo `lista` / `wyszukiwanie`. */
  entityId: string
  /** User.id osoby z sesji albo `system:<moduł>` (tylko zwykła droga). */
  actorId: string
  /** `{ cel, zakres, … }` bez wartości danych klienta. */
  after: Prisma.InputJsonObject
}

/** Zapisuje wpis dziennika podglądów; błąd zapisu przerywa (dane klienta nie mogą wyjść bez wpisu). */
export async function zapiszWpisPodgladu(db: PrismaClient, wpis: WpisPodgladu, deps: { system?: () => PrismaClient } = {}): Promise<void> {
  const { entityId, actorId, after } = wpis
  if (!klientTylkoDoOdczytu(db)) {
    await db.auditLog.create({ data: { entity: PODGLAD_AUDIT, entityId, actorId, after } })
    return
  }
  const organizationId = organizationIdOf(db)
  if (typeof actorId !== 'string' || !actorId.trim()) throw new ZapisWstrzymanyError()
  if (actorId.includes(':')) {
    if (!SYSTEM_MODUL.test(actorId)) throw new ZapisWstrzymanyError()
  } else {
    const czlonek = await db.membership.findFirst({ where: { userId: actorId, active: true }, select: { userId: true } })
    if (!czlonek) throw new ZapisWstrzymanyError()
  }
  if ((await stanHostinguFirmy(db)) !== 'suspended') throw new ZapisWstrzymanyError()
  const system = (deps.system ?? systemPrisma)()
  await system.auditLog.create({ data: { organizationId, entity: PODGLAD_AUDIT, entityId, actorId, after } })
}
