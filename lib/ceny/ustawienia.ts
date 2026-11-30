// Ustawienia cen firmy (docs/ceny.md): cenniki, źródło ceny konta kanału i ceny ręczne. Wszystko w klientcie firmy
// (RLS), każda zmiana z wpisem w AuditLog. Żadna funkcja tutaj nie wysyła niczego do kanałów ani do wFirmy.
import type { Channel, Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { firmaMaWfirme } from '../kanaly/firma'
import { requestFullRead } from '../rdzen/kolejka-wfirmy'
import { walutyKont } from './raport'

export class CenyError extends Error {}

const KLUCZ_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const WALUTA_RE = /^[A-Z]{3}$/

/** Odmowa cennika z wFirmy, gdy firma nie czyta stanów z wFirmy: bez pełnego odczytu lustra cennik nigdy się nie odświeży. */
export const BEZ_LUSTRA_WFIRMY =
  'Cennik z wFirmy odświeża się tylko przy pełnym odczycie stanów z wFirmy, a ta firma prowadzi stany w Kompletorze, więc ceny nigdy by się nie odczytały. Załóż cennik „wpisane w Kompletorze” albo przełącz „Kto prowadzi stan magazynu” na lustro wFirmy (Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży).'

function waluta(v: string | null | undefined): string {
  const w = (v ?? '').trim().toUpperCase() || 'PLN'
  if (!WALUTA_RE.test(w)) throw new CenyError('Waluta cennika: trzyliterowy kod, np. PLN albo EUR.')
  return w
}

/** Kwota z formularza („12,50”, „12.5”) → tekst z 2 miejscami; pusta, ujemna albo zero = błąd. */
export function kwotaZFormularza(v: unknown): string {
  const s = String(v ?? '').trim().replace(/\s/g, '').replace(',', '.')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) throw new CenyError('Podaj kwotę brutto, np. 19,90.')
  const n = Number(s)
  if (!(n > 0)) throw new CenyError('Cena musi być większa od zera.')
  return n.toFixed(2)
}

/** Narzut z formularza w procentach (−90…500, dwa miejsca); pusty = null. */
export function narzutZFormularza(v: unknown): number | null {
  const s = String(v ?? '').trim().replace(',', '.').replace('%', '')
  if (s === '') return null
  if (!/^-?\d{1,3}(\.\d{1,2})?$/.test(s)) throw new CenyError('Narzut podaj w procentach, np. 12 albo -5.')
  const n = Number(s)
  if (n < -90 || n > 500) throw new CenyError('Narzut poza zakresem −90% … 500%.')
  return n
}

async function audit(db: PrismaClient, entity: string, entityId: string, actorId: string, before: unknown, after: unknown): Promise<void> {
  await db.auditLog.create({ data: { entity, entityId, actorId, before: (before ?? undefined) as Prisma.InputJsonValue | undefined, after: (after ?? undefined) as Prisma.InputJsonValue | undefined } })
}

export interface NowyCennik {
  key: string
  name: string
  source: 'WFIRMA' | 'KOMPLETOR'
  /** przy WFIRMA: nazwa grupy cen w wFirmie */
  wfirmaPriceName?: string | null
  /** waluta cen (kod ISO, domyślnie PLN); cennik z wFirmy jest zawsze w PLN */
  currency?: string | null
}

/** Nowy cennik. Cennik WFIRMA potrzebuje nazwy grupy cen; dwa cenniki nie mogą czytać tej samej grupy. */
export async function utworzCennik(db: PrismaClient, c: NowyCennik, actorId: string): Promise<string> {
  const key = c.key.trim().toLowerCase()
  if (!KLUCZ_RE.test(key)) throw new CenyError('Klucz cennika: małe litery, cyfry i myślniki (np. hurtowy).')
  const name = c.name.trim()
  if (!name || name.length > 80) throw new CenyError('Podaj nazwę cennika (do 80 znaków).')
  const grupa = c.source === 'WFIRMA' ? (c.wfirmaPriceName ?? '').trim() : null
  if (c.source === 'WFIRMA' && !grupa) throw new CenyError('Podaj nazwę grupy cen w wFirmie (np. detaliczna).')
  if (c.source === 'WFIRMA' && c.currency && waluta(c.currency) !== 'PLN') throw new CenyError('Ceny z wFirmy są w PLN: cennik w innej walucie załóż jako „wpisane w Kompletorze”.')
  const currency = c.source === 'WFIRMA' ? 'PLN' : waluta(c.currency)
  if (c.source === 'WFIRMA' && !(await firmaMaWfirme(db))) throw new CenyError(BEZ_LUSTRA_WFIRMY)
  if (await db.priceList.findFirst({ where: { key } })) throw new CenyError(`Cennik o kluczu „${key}” już jest.`)
  if (grupa) await grupaWolna(db, grupa, null)
  const row = await db.priceList.create({ data: { key, name, source: c.source, wfirmaPriceName: grupa, currency } })
  await audit(db, 'PriceList', row.id, actorId, null, { key, name, source: c.source, wfirmaPriceName: grupa, currency })
  return row.id
}

async function grupaWolna(db: PrismaClient, grupa: string, poza: string | null): Promise<void> {
  const all = await db.priceList.findMany({ where: { source: 'WFIRMA' }, select: { id: true, wfirmaPriceName: true } })
  if (all.some((l) => l.id !== poza && (l.wfirmaPriceName ?? '').toLowerCase() === grupa.toLowerCase())) throw new CenyError(`Grupę cen „${grupa}” czyta już inny cennik.`)
}

export interface ZmianaCennika {
  name: string
  /** przy WFIRMA: nowa nazwa grupy cen (np. poprawiona literówka) */
  wfirmaPriceName?: string | null
  /** przy KOMPLETOR: waluta cen */
  currency?: string | null
}

/**
 * Poprawka cennika: nazwa, grupa cen wFirmy (po zmianie grupy dotychczasowe ceny są nieaktualne do kolejnego pełnego
 * odczytu) albo waluta cennika wpisywanego w Kompletorze (odmowa, gdy wskazuje go konto w innej walucie).
 */
export async function zmienCennik(db: PrismaClient, id: string, z: ZmianaCennika, actorId: string): Promise<void> {
  const before = await db.priceList.findFirst({ where: { id } })
  if (!before) throw new CenyError('Nie ma takiego cennika.')
  const name = z.name.trim()
  if (!name || name.length > 80) throw new CenyError('Podaj nazwę cennika (do 80 znaków).')
  const data: Prisma.PriceListUpdateManyMutationInput = { name }
  if (before.source === 'WFIRMA') {
    const grupa = (z.wfirmaPriceName ?? before.wfirmaPriceName ?? '').trim()
    if (!grupa) throw new CenyError('Podaj nazwę grupy cen w wFirmie (np. detaliczna).')
    if (grupa.toLowerCase() !== (before.wfirmaPriceName ?? '').toLowerCase()) {
      await grupaWolna(db, grupa, id)
      data.lastReadAt = null
    }
    data.wfirmaPriceName = grupa
  } else {
    const currency = waluta(z.currency ?? before.currency)
    if (currency !== before.currency) await walutaZgodnaZKontami(db, id, currency)
    data.currency = currency
  }
  await db.priceList.updateMany({ where: { id }, data })
  await audit(db, 'PriceList', id, actorId, { name: before.name, wfirmaPriceName: before.wfirmaPriceName, currency: before.currency }, { name, wfirmaPriceName: data.wfirmaPriceName ?? null, currency: data.currency ?? before.currency })
}

/** Usunięcie cennika razem z jego cenami. Odmowa, gdy konto kanału wskazuje ten cennik. */
export async function usunCennik(db: PrismaClient, id: string, actorId: string): Promise<void> {
  const before = await db.priceList.findFirst({ where: { id } })
  if (!before) throw new CenyError('Nie ma takiego cennika.')
  const uzywa = await db.channelPriceRule.count({ where: { priceListId: id } })
  if (uzywa) throw new CenyError(`Cennik „${before.name}” wskazuje ${uzywa === 1 ? 'konto kanału' : `${uzywa} kont kanałów`}: najpierw zmień źródło ceny tych kont.`)
  const cen = await db.priceListEntry.count({ where: { priceListId: id } })
  await db.priceList.deleteMany({ where: { id } })
  await audit(db, 'PriceList', id, actorId, { key: before.key, name: before.name, source: before.source, wfirmaPriceName: before.wfirmaPriceName, currency: before.currency, cen }, null)
}

/** Konta wskazujące cennik nie mogą mieć znanej waluty innej niż waluta cennika. */
async function walutaZgodnaZKontami(db: PrismaClient, priceListId: string, currency: string): Promise<void> {
  const rules = await db.channelPriceRule.findMany({ where: { priceListId, mode: 'CENNIK' }, select: { channel: true, channelAccountId: true } })
  if (!rules.length) return
  const waluty = await walutyKont(db)
  for (const r of rules) {
    const inne = (waluty.get(`${r.channel}:${r.channelAccountId}`) ?? []).filter((w) => w !== currency)
    if (inne.length) throw new CenyError(`Konto kanału wskazujące ten cennik ma ceny w ${inne.join(', ')}: waluta cennika musi być taka sama.`)
  }
}

export interface UstawienieKonta {
  channel: Channel
  channelAccountId: string
  mode: 'NIE_RUSZAJ' | 'CENNIK'
  priceListId?: string | null
  rule?: 'BEZ_ZMIANY' | 'NARZUT'
  markupPct?: number | null
}

/** Źródło ceny konta kanału. CENNIK wymaga cennika firmy; NARZUT wymaga narzutu. */
export async function ustawRegulaKonta(db: PrismaClient, u: UstawienieKonta, actorId: string): Promise<void> {
  const konto = await db.channelConfig.findFirst({ where: { channel: u.channel, channelAccountId: u.channelAccountId }, select: { channel: true } })
  if (!konto) throw new CenyError('Nie ma takiego konta kanału.')
  const rule = u.mode === 'CENNIK' ? (u.rule ?? 'BEZ_ZMIANY') : 'BEZ_ZMIANY'
  let priceListId: string | null = null
  if (u.mode === 'CENNIK') {
    const list = u.priceListId ? await db.priceList.findFirst({ where: { id: u.priceListId }, select: { id: true, name: true, currency: true } }) : null
    if (!list) throw new CenyError('Wybierz cennik konta.')
    // bez przeliczania kursem: konto z cenami w innej walucie nie porównuje się z tym cennikiem
    const inne = ((await walutyKont(db)).get(`${u.channel}:${u.channelAccountId}`) ?? []).filter((w) => w !== list.currency)
    if (inne.length) throw new CenyError(`To konto ma ceny w ${inne.join(', ')}, a cennik „${list.name}” w ${list.currency}. Kompletor nie przelicza kursów: wybierz cennik w tej samej walucie albo zostaw „nie ruszaj”.`)
    priceListId = list.id
    if (rule === 'NARZUT' && (u.markupPct === null || u.markupPct === undefined)) throw new CenyError('Podaj narzut w procentach.')
  }
  const markupPct = rule === 'NARZUT' ? u.markupPct!.toFixed(2) : null
  const where = { channel: u.channel, channelAccountId: u.channelAccountId }
  const before = await db.channelPriceRule.findFirst({ where })
  const data = { mode: u.mode, priceListId, rule, markupPct, updatedBy: actorId }
  // upsert: dwa zapisy naraz nie dają błędu klucza
  await db.channelPriceRule.upsert({ where: { organizationId_channel_channelAccountId: { organizationId: organizationIdOf(db), ...where } }, create: { ...where, ...data }, update: data })
  await audit(db, 'ChannelPriceRule', `${u.channel}:${u.channelAccountId}`, actorId, before ? { mode: before.mode, priceListId: before.priceListId, rule: before.rule, markupPct: before.markupPct?.toString() ?? null } : null, data)
}

/** Cena ręczna oferty (null = usuń, wraca reguła konta). */
export async function ustawCeneOferty(db: PrismaClient, channelOfferId: string, cena: string | null, actorId: string): Promise<void> {
  const offer = await db.channelOffer.findFirst({ where: { id: channelOfferId }, select: { id: true } })
  if (!offer) throw new CenyError('Nie ma takiej oferty.')
  if (cena !== null && !(Number(cena) > 0)) throw new CenyError('Cena musi być większa od zera.')
  const before = await db.channelOfferPrice.findFirst({ where: { channelOfferId } })
  if (cena === null) {
    if (before) await db.channelOfferPrice.deleteMany({ where: { channelOfferId } })
  } else if (before) {
    await db.channelOfferPrice.updateMany({ where: { channelOfferId }, data: { priceGross: cena, setBy: actorId, setAt: new Date() } })
  } else {
    await db.channelOfferPrice.create({ data: { channelOfferId, priceGross: cena, setBy: actorId } })
  }
  await audit(db, 'ChannelOfferPrice', channelOfferId, actorId, before ? { priceGross: before.priceGross.toString() } : null, cena === null ? null : { priceGross: cena })
}

/** Cena produktu w cenniku KOMPLETOR (null = usuń). Cennik WFIRMA jest tylko do odczytu („zmień w wFirmie”). */
export async function ustawCeneWCenniku(db: PrismaClient, priceListId: string, productId: string, cena: string | null, actorId: string, now = new Date()): Promise<void> {
  const list = await db.priceList.findFirst({ where: { id: priceListId }, select: { source: true } })
  if (!list) throw new CenyError('Nie ma takiego cennika.')
  if (list.source !== 'KOMPLETOR') throw new CenyError('Ten cennik czyta ceny z wFirmy: zmień cenę w wFirmie.')
  if (cena !== null && !(Number(cena) > 0)) throw new CenyError('Cena musi być większa od zera.')
  if (!(await db.product.findFirst({ where: { id: productId }, select: { id: true } }))) throw new CenyError('Nie ma takiego produktu.')
  const where = { priceListId, productId }
  const before = await db.priceListEntry.findFirst({ where })
  if (cena === null) {
    if (before) await db.priceListEntry.deleteMany({ where })
  } else if (before) {
    await db.priceListEntry.updateMany({ where, data: { priceGross: cena, priceNet: null, source: 'RECZNE', readAt: now, changedAt: before.priceGross.toFixed(2) === cena ? before.changedAt : now, changedBy: actorId } })
  } else {
    await db.priceListEntry.create({ data: { ...where, priceGross: cena, source: 'RECZNE', readAt: now, changedAt: now, changedBy: actorId } })
  }
  await audit(db, 'PriceListEntry', `${priceListId}:${productId}`, actorId, before ? { priceGross: before.priceGross.toString() } : null, cena === null ? null : { priceGross: cena })
}

/** „Odśwież z wFirmy”: zleca pełny odczyt lustra (stany i ceny), ten sam co nocny. Tylko odczyt wFirmy. */
export async function zlecOdswiezenieCen(db: PrismaClient, now = new Date()): Promise<void> {
  if (!(await firmaMaWfirme(db))) throw new CenyError(BEZ_LUSTRA_WFIRMY)
  await requestFullRead(db, { now })
}
