// Raport „Ceny w kanałach” (docs/ceny.md): dla każdej aktywnej oferty cena w kanale (ostatni odczyt „Pobierz
// oferty”), cena wg Kompletora (reguła konta + cennik albo cena ręczna) i różnica. Sam odczyt bazy firmy: nic nie idzie
// do kanałów ani do wFirmy. Ten sam wynik zasila ekran i eksport XLSX.
import type { Channel, PrismaClient } from '@prisma/client'
import { accountKey, accounts } from '../panel/dane'
import { cenaOczekiwana, naGrosze, type RegulaKonta, REGULA_DOMYSLNA, statusCeny, type StatusCeny, STATUSY, type ZrodloOczekiwanej } from './cena'

/** Górna granica ofert w jednym raporcie (zabezpieczenie pamięci; sklep z większą liczbą filtruje po koncie). */
export const RAPORT_MAKS_OFERT = 20_000

export interface CennikInfo {
  id: string
  key: string
  name: string
  source: 'WFIRMA' | 'KOMPLETOR'
  wfirmaPriceName: string | null
  currency: string
  lastReadAt: Date | null
  cen: number
}

export interface KontoCen {
  key: string
  channel: Channel
  channelAccountId: string
  nazwa: string
  regula: RegulaKonta
  priceListId: string | null
  cennik: string | null
  /** waluty cen widziane w ostatnim odczycie ofert konta (kody ISO); pusta = kanał nie podaje waluty */
  waluty: string[]
  /** opis źródła ceny po ludzku, np. „cennik Hurtowy +10%” albo „kanał ma własne ceny” */
  opis: string
}

export interface WierszRaportu {
  offerId: string
  konto: string
  kontoNazwa: string
  externalId: string
  sku: string
  produkt: string
  productId: string
  cenaKanaluGr: number | null
  /** waluta ceny w kanale (null = kanał jej nie podał) */
  walutaKanalu: string | null
  promocjaGr: number | null
  promocjaDo: Date | null
  kanalOdczytAt: Date | null
  oczekiwanaGr: number | null
  zrodlo: ZrodloOczekiwanej | null
  zrodloOpis: string
  /** kiedy cennik ostatnio odczytał tę cenę ze źródła (wFirma) albo kiedy ją wpisano ręcznie */
  cenaOdczytAt: Date | null
  cenaZmianaAt: Date | null
  status: StatusCeny
  roznicaGr: number | null
  roznicaProc: number | null
  promocja: boolean
}

export interface RaportCen {
  cenniki: CennikInfo[]
  konta: KontoCen[]
  wiersze: WierszRaportu[]
  podsumowanie: Record<StatusCeny, number> & { promocje: number; wszystkie: number }
  obcieto: boolean
}

export interface ZapytanieRaportu {
  /** klucz konta `CHANNEL:id`; puste = wszystkie konta */
  konto?: string | null
  /** tylko wiersze ze statusem ROZNICA */
  tylkoRoznice?: boolean
  /** tylko wiersze z tym statusem */
  status?: StatusCeny | null
  /** szukanie po nazwie produktu, SKU albo numerze oferty (bez wielkości liter) */
  szukaj?: string | null
  /** tylko oferty z ceną ręczną */
  tylkoReczne?: boolean
}

function opisReguly(r: RegulaKonta, cennik: string | null): string {
  if (r.tryb === 'NIE_RUSZAJ') return 'kanał ma własne ceny'
  const base = `cennik ${cennik ?? '?'}`
  if (r.regula === 'NARZUT' && r.narzutProc !== null && r.narzutProc !== 0) return `${base} ${r.narzutProc > 0 ? '+' : ''}${String(r.narzutProc).replace('.', ',')}%`
  return base
}

export async function raportCen(db: PrismaClient, q: ZapytanieRaportu = {}): Promise<RaportCen> {
  const [accs, lists, rules, counts, waluty] = await Promise.all([
    accounts(db),
    db.priceList.findMany({ orderBy: { name: 'asc' } }),
    db.channelPriceRule.findMany(),
    db.priceListEntry.groupBy({ by: ['priceListId'], _count: { _all: true } }),
    walutyKont(db),
  ])
  const ileCen = new Map(counts.map((c) => [c.priceListId, c._count._all]))
  const cenniki: CennikInfo[] = lists.map((l) => ({ id: l.id, key: l.key, name: l.name, source: l.source, wfirmaPriceName: l.wfirmaPriceName, currency: l.currency, lastReadAt: l.lastReadAt, cen: ileCen.get(l.id) ?? 0 }))
  const listName = new Map(lists.map((l) => [l.id, l.name]))
  const listOf = new Map(lists.map((l) => [l.id, l]))
  const ruleOf = new Map(rules.map((r) => [accountKey(r.channel, r.channelAccountId), r]))
  const sprzedaz = accs.filter((a) => a.channel !== 'RECZNE' && a.channel !== 'BL_INNE')
  const konta: KontoCen[] = sprzedaz.map((a) => {
    const key = accountKey(a.channel, a.channelAccountId)
    const r = ruleOf.get(key)
    const regula: RegulaKonta = r ? { tryb: r.mode, regula: r.rule, narzutProc: r.markupPct === null ? null : Number(r.markupPct.toString()) } : REGULA_DOMYSLNA
    const cennik = r?.priceListId ? (listName.get(r.priceListId) ?? null) : null
    return { key, channel: a.channel, channelAccountId: a.channelAccountId, nazwa: a.name, regula, priceListId: r?.mode === 'CENNIK' ? (r.priceListId ?? null) : null, cennik, waluty: waluty.get(key) ?? [], opis: opisReguly(regula, cennik) }
  })
  const wybrane = q.konto ? konta.filter((k) => k.key === q.konto) : konta
  const pusty = { ...(Object.fromEntries(STATUSY.map((x) => [x, 0])) as Record<StatusCeny, number>), promocje: 0, wszystkie: 0 }
  if (!wybrane.length) return { cenniki, konta, wiersze: [], podsumowanie: pusty, obcieto: false }

  const offers = await db.channelOffer.findMany({
    where: { active: true, needsApproval: false, OR: wybrane.map((k) => ({ channel: k.channel, channelAccountId: k.channelAccountId })) },
    select: { id: true, channel: true, channelAccountId: true, externalId: true, productId: true, qtyBasePerOffer: true, product: { select: { sku: true, title: true, unit: true } }, manualPrice: { select: { priceGross: true, setAt: true } } },
    orderBy: [{ channel: 'asc' }, { channelAccountId: 'asc' }, { externalId: 'asc' }],
    take: RAPORT_MAKS_OFERT + 1,
  })
  const obcieto = offers.length > RAPORT_MAKS_OFERT
  if (obcieto) offers.length = RAPORT_MAKS_OFERT
  const reads = await db.channelOfferRead.findMany({
    where: { OR: wybrane.map((k) => ({ channel: k.channel, channelAccountId: k.channelAccountId })) },
    select: { channel: true, channelAccountId: true, externalId: true, priceGross: true, promoPriceGross: true, promoUntil: true, currency: true, seenAt: true },
  })
  const readOf = new Map(reads.map((r) => [`${accountKey(r.channel, r.channelAccountId)}|${r.externalId}`, r]))
  const listIds = [...new Set(wybrane.flatMap((k) => (k.priceListId ? [k.priceListId] : [])))]
  const entries = listIds.length
    ? await db.priceListEntry.findMany({ where: { priceListId: { in: listIds }, productId: { in: [...new Set(offers.map((o) => o.productId))] } }, select: { priceListId: true, productId: true, priceGross: true, readAt: true, changedAt: true } })
    : []
  const entryOf = new Map(entries.map((e) => [`${e.priceListId}|${e.productId}`, e]))
  const kontoOf = new Map(wybrane.map((k) => [k.key, k]))
  const szukaj = q.szukaj?.trim().toLowerCase() || null

  const podsumowanie = { ...pusty }
  const wiersze: WierszRaportu[] = []
  for (const o of offers) {
    const key = accountKey(o.channel, o.channelAccountId)
    const k = kontoOf.get(key)!
    const read = readOf.get(`${key}|${o.externalId}`)
    const entry = k.priceListId ? entryOf.get(`${k.priceListId}|${o.productId}`) : undefined
    const reczna = naGrosze(o.manualPrice?.priceGross ?? null)
    const list = k.priceListId ? listOf.get(k.priceListId) : undefined
    const ocz = cenaOczekiwana({
      regula: k.regula,
      cenaRecznaGr: k.regula.tryb === 'CENNIK' ? reczna : null,
      cenaCennikaGr: naGrosze(entry?.priceGross ?? null),
      jednostekWOfercie: o.qtyBasePerOffer,
      jednostka: o.product.unit,
      cenaAktualna: !entry || !list || cenaAktualna(list, entry.readAt),
    })
    const cenaKanaluGr = naGrosze(read?.priceGross ?? null)
    const promocjaGr = naGrosze(read?.promoPriceGross ?? null)
    const walutaKanalu = read?.currency ?? null
    const s = statusCeny(ocz, cenaKanaluGr, promocjaGr, list ? { cennika: list.currency, kanalu: walutaKanalu } : null)
    podsumowanie[s.status]++
    if (s.promocja) podsumowanie.promocje++
    podsumowanie.wszystkie++
    if (q.tylkoRoznice && s.status !== 'ROZNICA') continue
    if (q.status && s.status !== q.status) continue
    if (q.tylkoReczne && !o.manualPrice) continue
    if (szukaj && ![o.product.title, o.product.sku, o.externalId].some((x) => x.toLowerCase().includes(szukaj))) continue
    const zrodlo = ocz.jest ? ocz.zrodlo : null
    wiersze.push({
      offerId: o.id,
      konto: key,
      kontoNazwa: k.nazwa,
      externalId: o.externalId,
      sku: o.product.sku,
      produkt: o.product.title,
      productId: o.productId,
      cenaKanaluGr,
      walutaKanalu,
      promocjaGr,
      promocjaDo: read?.promoUntil ?? null,
      kanalOdczytAt: read?.seenAt ?? null,
      oczekiwanaGr: ocz.jest ? ocz.gr : null,
      zrodlo,
      zrodloOpis: zrodlo === 'RECZNA' ? 'cena ręczna oferty' : k.opis,
      cenaOdczytAt: zrodlo === 'RECZNA' ? (o.manualPrice?.setAt ?? null) : (entry?.readAt ?? null),
      cenaZmianaAt: zrodlo === 'RECZNA' ? (o.manualPrice?.setAt ?? null) : (entry?.changedAt ?? null),
      ...s,
    })
  }
  return { cenniki, konta, wiersze, podsumowanie, obcieto }
}

/**
 * Czy wpis cennika jest aktualny. Cennik z wFirmy: wpis musi pochodzić z ostatniego pełnego odczytu bez błędów
 * (`readAt` ≥ `lastReadAt`, czyli początek tego odczytu); cennik bez żadnego pełnego odczytu nie ma aktualnych cen.
 * Cennik wpisywany w Kompletorze jest zawsze aktualny.
 */
export function cenaAktualna(list: { source: 'WFIRMA' | 'KOMPLETOR'; lastReadAt: Date | null }, readAt: Date): boolean {
  if (list.source !== 'WFIRMA') return true
  return list.lastReadAt !== null && readAt.getTime() >= list.lastReadAt.getTime()
}

/** Waluty cen z ostatniego odczytu ofert, per konto (`CHANNEL:id`). Jedno zapytanie grupujące. */
export async function walutyKont(db: PrismaClient): Promise<Map<string, string[]>> {
  const rows = await db.channelOfferRead.groupBy({ by: ['channel', 'channelAccountId', 'currency'], where: { currency: { not: null } } })
  const out = new Map<string, string[]>()
  for (const r of rows) {
    const key = accountKey(r.channel, r.channelAccountId)
    out.set(key, [...(out.get(key) ?? []), r.currency!])
  }
  return out
}
