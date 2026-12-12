// Stany i ceny z Fakturowni dla wybranego zakresu produktów.
//
// Reguły:
//   - produkt Kompletora = towar Fakturowni o tym samym kodzie (`code` = SKU, bez wielkości liter); kod, który
//     w Fakturowni ma kilka towarów, jest pomijany i logowany (nie wiadomo, który stan jest właściwy);
//   - stan z listy `products.json?warehouse_id=` (`warehouse_quantity`); towar nieobecny w liście = 0 (lista pomija
//     zerowe stany); towar na wagę: Fakturownia liczy w kg, Kompletor w gramach;
//   - przy lokalnym rozliczaniu stanu rezerwacja blokuje zapis. W trybie ZK pobieramy stan po rezerwacjach.
//   - cena brutto z cennika PLN (`price_lists/<id>.json`, pozycje `priceable_type = Product`); brak ceny albo kilka
//     różnych cen = bez zmiany;
//   - ta sama wartość = bez zapisu (idempotentne); suchy przebieg = sam plan.
// Zapis stanu idzie przez rdzeń (`korektaStanu`: blokada, ruch OWN_CORRECTION, outbox do kanałów).
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { korektaStanu } from '../kanaly/korekta-stanu'
import { availableOf, DEFAULT_WAREHOUSE } from '../rdzen/stan'
import { stanFakturowni } from './zrodlo-stanu'
import type { KlientFakturowni } from './klient'
import { FAKTUROWNIA_KEY, identyfikatorFakturowni, normalizujSku, type UstawieniaFakturowni } from './ustawienia'

const flaga = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true' || v === 'yes'

export type PowodPominiecia = 'BRAK_W_FAKTUROWNI' | 'DUBLET_KODU' | 'BRAK_PRODUKTU' | 'NIE_TOWAR' | 'REZERWACJA' | 'BRAK_CENY' | 'KONFLIKT_CENY' | 'ZLA_ILOSC'

export interface Pominiecie {
  sku: string
  powod: PowodPominiecia
}

export interface TowarFakturowni {
  id: number
  code: string
}

/** Indeks towarów po kodzie. Kod z kilkoma towarami trafia do `dublety` (pomijany). */
export function indeksTowarow(rows: readonly Record<string, unknown>[]): { poKodzie: Map<string, number>; dublety: Set<string> } {
  const wszystkie = new Map<string, Set<number>>()
  for (const r of rows) {
    const kod = normalizujSku(r['code'])
    const id = identyfikatorFakturowni(r['id'])
    if (!kod || !id) continue
    wszystkie.set(kod, (wszystkie.get(kod) ?? new Set()).add(id))
  }
  const poKodzie = new Map<string, number>()
  const dublety = new Set<string>()
  const nieTowary = new Set(rows.filter((r) => flaga(r['service']) || flaga(r['package'])).map((r) => identyfikatorFakturowni(r['id'])))
  for (const [kod, ids] of wszystkie) {
    const [id] = ids
    if (ids.size > 1) dublety.add(kod)
    else if (id && !nieTowary.has(id)) poKodzie.set(kod, id)
  }
  return { poKodzie, dublety }
}

/** Stany z listy magazynu: id towaru → ilość w jednostce Fakturowni. Towar spoza listy = 0 (wołający). */
export function stanyZMagazynu(rows: readonly Record<string, unknown>[]): Map<number, number> {
  const out = new Map<number, number>()
  for (const r of rows) {
    const id = identyfikatorFakturowni(r['id'])
    const ilosc = r['warehouse_quantity']
    const q = typeof ilosc === 'number' || (typeof ilosc === 'string' && /^-?\d+(?:\.\d+)?$/.test(ilosc.trim())) ? Number(ilosc) : NaN
    if (!id) throw new Error('Fakturownia: pozycja magazynu bez identyfikatora towaru')
    out.set(id, q)
  }
  return out
}

export class BladCennika extends Error {}

/** Ceny brutto z cennika: id towaru → cena (zł) albo `null` przy kilku różnych cenach (konflikt). */
export function cenyZCennika(cennik: unknown, cennikId: number): Map<number, number | null> {
  const c = cennik as Record<string, unknown> | null
  if (!c || typeof c !== 'object' || Number(c['id']) !== cennikId) throw new BladCennika(`cennik ${cennikId}: odpowiedź nie dotyczy tego cennika`)
  if (c['currency'] !== 'PLN') throw new BladCennika(`cennik ${cennikId}: waluta ${String(c['currency'])}, oczekiwana PLN`)
  const rows = c['price_list_positions']
  if (!Array.isArray(rows)) throw new BladCennika(`cennik ${cennikId}: brak pozycji`)
  const out = new Map<number, number | null>()
  const procentowe = new Set<number>()
  const widziane = new Set<number>()
  for (const r of rows as Record<string, unknown>[]) {
    if (!r || r['priceable_type'] !== 'Product') continue
    const id = identyfikatorFakturowni(r['priceable_id'])
    if (!id) continue
    if (flaga(r['use_percentage'])) procentowe.add(id)
    const brutto = r['price_gross']
    const cena = typeof brutto === 'number' || (typeof brutto === 'string' && /^\d+(?:\.\d+)?$/.test(brutto.trim())) ? Number(brutto) : NaN
    if (widziane.has(id)) out.set(id, null)
    else if (Number.isFinite(cena) && cena > 0) out.set(id, Math.round(cena * 100) / 100)
    widziane.add(id)
  }
  for (const id of procentowe) out.delete(id)
  return out
}

export interface ProduktKatalogu {
  id: string
  sku: string
  kind: string
  unit: 'SZT' | 'KG'
  /** Stan przed synchronizacją w Kompletorze (jednostka bazowa). */
  stan: number
  wyzerujRezerwacje?: boolean
  zajety: boolean
  /** Cena w docelowym cenniku Kompletora (zł) albo null. */
  cena: number | null
}

export interface PlanKatalogu {
  stany: { productId: string; sku: string; z: number; na: number }[]
  ceny: { productId: string; sku: string; z: number | null; na: number }[]
  pominiete: Pominiecie[]
}

/** Ilość Fakturowni → jednostka bazowa Kompletora (gramy przy KG). null = nie da się zapisać (ułamek sztuki, ujemna). */
export function naJednostkeBazowa(ilosc: number, unit: 'SZT' | 'KG'): number | null {
  if (!Number.isFinite(ilosc) || ilosc < 0) return null
  const v = unit === 'KG' ? ilosc * 1000 : ilosc
  const bazowa = Math.round(v)
  return Math.abs(v - bazowa) < 1e-8 && bazowa <= 10_000_000 ? bazowa : null
}

/** Plan zapisu (czysty): które stany i ceny się zmieniają, co pominięte i dlaczego. */
export function planKatalogu(w: {
  produkty: readonly ProduktKatalogu[]
  podzbior: readonly string[]
  indeks: ReturnType<typeof indeksTowarow>
  stany: Map<number, number> | null
  ceny: Map<number, number | null> | null
}): PlanKatalogu {
  const plan: PlanKatalogu = { stany: [], ceny: [], pominiete: [] }
  const poSku = new Map<string, ProduktKatalogu | null>()
  for (const p of w.produkty) {
    const sku = normalizujSku(p.sku)
    poSku.set(sku, poSku.has(sku) ? null : p)
  }
  for (const sku of w.podzbior) {
    const p = poSku.get(sku)
    if (p === undefined) {
      plan.pominiete.push({ sku, powod: 'BRAK_PRODUKTU' })
      continue
    }
    if (p === null || w.indeks.dublety.has(sku)) {
      plan.pominiete.push({ sku, powod: 'DUBLET_KODU' })
      continue
    }
    const towar = w.indeks.poKodzie.get(sku)
    if (!towar) {
      plan.pominiete.push({ sku, powod: 'BRAK_W_FAKTUROWNI' })
      continue
    }
    if (w.stany) {
      if (p.kind !== 'STOCKED') plan.pominiete.push({ sku, powod: 'NIE_TOWAR' })
      else if (p.zajety) plan.pominiete.push({ sku, powod: 'REZERWACJA' })
      else {
        const na = naJednostkeBazowa(w.stany.get(towar) ?? 0, p.unit)
        if (na === null) plan.pominiete.push({ sku, powod: 'ZLA_ILOSC' })
        else if (na !== p.stan || p.wyzerujRezerwacje) plan.stany.push({ productId: p.id, sku: p.sku, z: p.stan, na })
      }
    }
    if (w.ceny) {
      const c = w.ceny.get(towar)
      if (c === undefined) plan.pominiete.push({ sku, powod: 'BRAK_CENY' })
      else if (c === null) plan.pominiete.push({ sku, powod: 'KONFLIKT_CENY' })
      else if (c !== p.cena) plan.ceny.push({ productId: p.id, sku: p.sku, z: p.cena, na: c })
    }
  }
  return plan
}

export interface WynikKatalogu extends PlanKatalogu {
  zapisane: { stany: number; ceny: number }
  suchy: boolean
}

/**
 * Przebieg katalogu: odczyt Fakturowni, plan, zapis (poza suchym przebiegiem). Klient firmy (RLS). Cennik Kompletora
 * o kluczu `cennikKlucz` musi istnieć (zakłada go człowiek w Ustawieniach → Cenniki); brak = ceny pominięte z błędem.
 */
export async function przebiegKatalogu(db: PrismaClient, api: KlientFakturowni, u: UstawieniaFakturowni, opts: { now?: Date; warehouseId?: string; signal?: AbortSignal } = {}): Promise<WynikKatalogu> {
  const now = opts.now ?? new Date()
  const wh = opts.warehouseId ?? DEFAULT_WAREHOUSE
  if (!u.magazynId) throw new Error('Fakturownia: brak magazynu w ustawieniach')
  const zCenami = u.ceny && !!u.cennikId && !!u.cennikKlucz
  const cennik = zCenami ? await db.priceList.findFirst({ where: { key: u.cennikKlucz!, source: 'KOMPLETOR' }, select: { id: true, currency: true } }) : null
  if (zCenami && !cennik) throw new Error(`Fakturownia: nie ma cennika Kompletora o kluczu „${u.cennikKlucz}”`)
  if (cennik && cennik.currency !== 'PLN') throw new Error(`Fakturownia: cennik „${u.cennikKlucz}” nie jest w PLN`)

  const rows = await db.product.findMany({
    ...(u.pelnyKatalog ? { where: { kind: 'STOCKED' as const } } : {}),
    select: { id: true, sku: true, kind: true, unit: true },
  })
  const podzbior = new Set(u.pelnyKatalog ? rows.map((p) => normalizujSku(p.sku)).filter(Boolean) : u.produkty)
  const wPodzbiorze = rows.filter((p) => podzbior.has(normalizujSku(p.sku)))
  const poId = u.pelnyKatalog ? {} : { productId: { in: wPodzbiorze.map((p) => p.id) } }
  const poProdukcie = u.pelnyKatalog ? { product: { kind: 'STOCKED' as const } } : poId
  const zewnetrzny = u.stany && wh === DEFAULT_WAREHOUSE && await stanFakturowni(db)
  const sprawdzRezerwacje = u.stany && !zewnetrzny
  const zajeteId = async () => (await db.reservation.findMany({
    where: { ...poId, warehouseId: wh, OR: [
      { state: { in: ['ACTIVE', 'CONSUMING'] } },
      { order: { fakturowniaRezerwacje: { some: { OR: [
        { stan: { not: 'ZWOLNIONA' } },
        { stan: 'ZWOLNIONA', order: { status: { not: 'ANULOWANE' }, OR: [{ fakturowniaDokument: { is: null } }, { fakturowniaDokument: { is: { completedAt: null } } }] } },
      ] } } } },
      { order: { invoices: { some: { program: FAKTUROWNIA_KEY, state: { in: ['SENDING', 'UNKNOWN'] } } } } },
    ] },
    select: { productId: true }, distinct: ['productId'],
  })).map((r) => r.productId)
  const [stock, zajetePrzed, wpisy] = await Promise.all([
    u.stany ? db.stock.findMany({ where: { ...poProdukcie, warehouseId: wh }, select: { productId: true, physical: true, reserved: true, pendingDelta: true, version: true } }) : [],
    sprawdzRezerwacje ? zajeteId() : [],
    cennik ? db.priceListEntry.findMany({ where: { ...poProdukcie, priceListId: cennik.id }, select: { productId: true, priceGross: true } }) : [],
  ])
  const indeks = indeksTowarow(await api.wszystkie('/products.json'))
  const stany = u.stany ? stanyZMagazynu(await api.wszystkie('/products.json', { warehouse_id: u.magazynId })) : null
  const ceny = cennik ? cenyZCennika(await api.odczyt(`/price_lists/${u.cennikId}.json`), u.cennikId!) : null
  const stanOf = new Map(stock.map((s) => [s.productId, s]))
  const zajety = new Set([...zajetePrzed, ...(sprawdzRezerwacje ? await zajeteId() : [])])
  const cenaOf = new Map(wpisy.map((e) => [e.productId, Number(e.priceGross)]))
  const produkty: ProduktKatalogu[] = wPodzbiorze.map((p) => {
    const s = stanOf.get(p.id)
    return {
      id: p.id, sku: p.sku, kind: p.kind, unit: p.unit,
      stan: zewnetrzny && s ? availableOf(s) : s?.physical ?? 0,
      wyzerujRezerwacje: zewnetrzny && (s?.reserved ?? 0) > 0,
      zajety: zajety.has(p.id) || (!zewnetrzny && (s?.pendingDelta ?? 0) !== 0), cena: cenaOf.get(p.id) ?? null,
    }
  })
  const plan = planKatalogu({ produkty, podzbior: [...podzbior], indeks, stany, ceny })
  const wynik: WynikKatalogu = { ...plan, zapisane: { stany: 0, ceny: 0 }, suchy: u.suchyPrzebieg }
  if (u.suchyPrzebieg) return wynik

  for (const s of plan.stany) {
    opts.signal?.throwIfAborted()
    const r = await korektaStanu(db, { productId: s.productId, physicalAfter: s.na, reason: 'stan z magazynu Fakturowni' }, { actorId: 'system:fakturownia', now, warehouseId: wh, wolnyStanPrzed: s.z, wersjaStanuPrzed: stanOf.get(s.productId)?.version ?? 0 })
    if (r.delta || r.wyzerowanoRezerwacje) wynik.zapisane.stany++
  }
  if (cennik && plan.ceny.length) {
    const organizationId = organizationIdOf(db)
    for (const c of plan.ceny) {
      opts.signal?.throwIfAborted()
      const kwota = c.na.toFixed(2)
      await db.priceListEntry.upsert({
        where: { organizationId_priceListId_productId: { organizationId, priceListId: cennik.id, productId: c.productId } },
        create: { priceListId: cennik.id, productId: c.productId, priceGross: kwota, priceNet: null, source: 'FAKTUROWNIA', readAt: now, changedAt: now, changedBy: 'system:fakturownia' },
        update: { priceGross: kwota, priceNet: null, source: 'FAKTUROWNIA', readAt: now, changedAt: now, changedBy: 'system:fakturownia' },
      })
      wynik.zapisane.ceny++
    }
  }
  return wynik
}
