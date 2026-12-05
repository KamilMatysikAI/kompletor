// Automatyczne wznawianie ofert zakończonych przez kanał z braku stanu: włączenie ustawienia ma zadziałać
// od razu także dla ofert, które już stoją zakończone przy stanie dodatnim. Sam przełącznik nie zmienia stanu, więc bez
// tego żaden zapis by nie poszedł (rejestr synchronizacji pomija treść jak w ostatnim zapisie, a nowego joba nie ma).
// Tu: wymuszone joby stanu (jak nocna pełna synchronizacja, lib/rdzen/propagacja.ts `fullSyncChannel`) dla ofert konta
// z dodatnim ostatnio wysłanym stanem. Adapter przy takim zapisie czyta publikację oferty i wznawia tylko ofertę
// zakończoną przez kanał z braku stanu. Noc i tak wymusza joby wszystkich aktywnych ofert, więc błąd tutaj tylko opóźnia
// wznowienie do nocy.
// Bez danych klientów: identyfikatory ofert i ilości.
import type { Prisma, PrismaClient } from '@prisma/client'
import { KLUCZ_WZNAWIANIE, limitWznowien, wznawianieOferty } from '../adaptery/stan-zerowy'
import type { ChannelAccount } from '../rdzen/propagacja'

type Db = PrismaClient | Prisma.TransactionClient

export class WznawianieError extends Error {}

/**
 * Wymusza zapis stanu ofert konta z dodatnim ostatnio wysłanym stanem, dla których wznawianie jest włączone (pole
 * oferty, a gdy puste, ustawienie konta z `config`). `offerIds` zawęża do wskazanych ofert. Istniejący job dostaje
 * `force` (termin i cel bez zmian, więc job odstawiony po błędzie nie rusza przed czasem), brakujący powstaje z bieżącym
 * `lastPushedQty`. Zwraca liczbę jobów.
 */
export async function wymusZapisWznawiania(db: Db, acc: ChannelAccount, o: { config: Record<string, unknown>; offerIds?: string[]; now?: Date }): Promise<number> {
  const now = o.now ?? new Date()
  const offers = await db.channelOffer.findMany({
    // produkty cyfrowe pomijane jak w pełnej synchronizacji (fullSyncChannel): ich stanów Kompletor nie wysyła
    where: { channel: acc.channel, channelAccountId: acc.channelAccountId, active: true, needsApproval: false, lastPushedQty: { gt: 0 }, product: { kind: { not: 'DIGITAL' } }, ...(o.offerIds ? { id: { in: o.offerIds } } : {}) },
    select: { id: true, lastPushedQty: true, autoResume: true },
  })
  const ids = offers.filter((x) => wznawianieOferty(x.autoResume, o.config)).map((x) => x.id)
  if (!ids.length) return 0
  const istniejace = new Set((await db.stockSyncJob.findMany({ where: { offerId: { in: ids } }, select: { offerId: true } })).map((j) => j.offerId))
  if (istniejace.size) await db.stockSyncJob.updateMany({ where: { offerId: { in: [...istniejace] } }, data: { force: true } })
  const brak = offers.filter((x) => ids.includes(x.id) && !istniejace.has(x.id))
  if (brak.length)
    await db.stockSyncJob.createMany({
      data: brak.map((x) => ({ offerId: x.id, channel: acc.channel, channelAccountId: acc.channelAccountId, targetQty: x.lastPushedQty!, sourceVersion: 0, computedAt: now, firstChangeAt: now, nextAttemptAt: now, force: true })),
      skipDuplicates: true,
    })
  return ids.length
}

/**
 * Ustawienie automatycznego wznawiania jednej oferty: true / false / null (= jak konto). Wpis w historii zmian oferty;
 * gdy po zmianie wznawianie jest włączone, wymuszony zapis stanu (oferta zakończona przy stanie dodatnim wraca od razu,
 * nie dopiero w nocy). Zmiana pola kasuje też skrót rejestru tej oferty (wyzwalacz w bazie). Ta sama wartość = bez zapisu.
 */
export async function ustawWznawianieOferty(db: PrismaClient, offerId: string, wartosc: boolean | null, o: { actorId: string; now?: Date }): Promise<'ZMIENIONO' | 'BEZ_ZMIAN'> {
  const oferta = await db.channelOffer.findFirst({ where: { id: offerId }, select: { id: true, channel: true, channelAccountId: true, externalId: true, autoResume: true } })
  if (!oferta) throw new WznawianieError('Nie ma takiej oferty')
  if (oferta.autoResume === wartosc) return 'BEZ_ZMIAN'
  const acc: ChannelAccount = { channel: oferta.channel, channelAccountId: oferta.channelAccountId }
  await db.$transaction(async (tx) => {
    await tx.channelOffer.update({ where: { id: offerId }, data: { autoResume: wartosc } })
    await tx.auditLog.create({ data: { entity: 'ChannelOffer', entityId: offerId, actorId: o.actorId, before: { autoResume: oferta.autoResume }, after: { autoResume: wartosc, oferta: oferta.externalId } } })
  })
  try {
    const cfg = await db.channelConfig.findFirst({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId }, select: { config: true } })
    const config = cfg?.config && typeof cfg.config === 'object' && !Array.isArray(cfg.config) ? (cfg.config as Record<string, unknown>) : {}
    await wymusZapisWznawiania(db, acc, { config, offerIds: [offerId], ...(o.now ? { now: o.now } : {}) })
  } catch (e) {
    // ustawienie zapisane; zapis stanu dogoni nocna pełna synchronizacja
    console.warn(`[wznawianie] ${acc.channel}/${acc.channelAccountId} oferta ${oferta.externalId}: wymuszenie zapisu nieudane (${e instanceof Error ? e.message.slice(0, 300) : String(e)})`)
  }
  return 'ZMIENIONO'
}

export interface PodgladWznawiania {
  /**
   * najwyżej tyle ofert wróci do sprzedaży po włączeniu: powiązane i aktywne w Kompletorze, z dodatnim ostatnio wysłanym
   * stanem, z wznawianiem włączonym (pole oferty albo konto po włączeniu) i według ostatniego odczytu ofert konta
   * nieaktywne w kanale, bez znacznika „zakończona przez Kompletor” i bez zapamiętanego werdyktu „nie wznawiać”.
   * Górna granica: powód zakończenia (`endedBy`) zna tylko kanał, więc wrócą z nich jedynie oferty zakończone z braku stanu.
   */
  najwyzej: number
  /** dobowy limit automatycznych wznowień konta: tyle najwyżej wróci w ciągu 24 h, reszta w kolejnych dobach. */
  limitDoby: number
}

/**
 * Podgląd przed włączeniem automatycznego wznawiania na koncie (panel konta): liczba ofert, które mogą wrócić, policzona
 * z danych lokalnych, bez pytania kanału. `config` = konfiguracja konta; liczone tak, jakby ustawienie konta było
 * włączone (pole oferty `false` dalej wyłącza). Oferta bez odczytu w kanale (brak wiersza ChannelOfferRead) nie jest liczona.
 */
export async function podgladWznawiania(db: Db, acc: ChannelAccount, o: { config: Record<string, unknown> }): Promise<PodgladWznawiania> {
  const wlaczone = { ...o.config, [KLUCZ_WZNAWIANIE]: true }
  const [oferty, odczyty] = await Promise.all([
    db.channelOffer.findMany({
      where: { channel: acc.channel, channelAccountId: acc.channelAccountId, active: true, needsApproval: false, lastPushedQty: { gt: 0 }, endedByZeroStockAt: null, autoResumeSkipEndedAt: null, product: { kind: { not: 'DIGITAL' } } },
      select: { externalId: true, autoResume: true },
    }),
    db.channelOfferRead.findMany({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId, active: false }, select: { externalId: true } }),
  ])
  const nieaktywne = new Set(odczyty.map((r) => r.externalId))
  const najwyzej = oferty.filter((x) => nieaktywne.has(x.externalId) && wznawianieOferty(x.autoResume, wlaczone)).length
  return { najwyzej, limitDoby: limitWznowien(o.config) }
}
