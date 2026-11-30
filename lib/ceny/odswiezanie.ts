// Odświeżanie cenników źródła WFIRMA z pełnego odczytu lustra stanów (lib/rdzen/kolejka-wfirmy.ts). Ceny przychodzą
// w tej samej odpowiedzi `goods/find`, z której lustro bierze stany, więc odświeżanie nie wysyła do wFirmy żadnego
// dodatkowego żądania i nie dokłada się do limitu klucza.
//
// Reguły:
//   - cennik WFIRMA bierze grupę cen o nazwie `wfirmaPriceName` (bez wielkości liter); cena brutto 0 albo pusta = brak
//     ceny w tej grupie (wFirma oddaje zera dla grup, w których towar nie ma ceny);
//   - zmieniona kwota → wpis z nowym `changedAt`; ta sama kwota → tylko `readAt` (widać, kiedy ostatnio sprawdzone);
//   - towar bez ceny w grupie (albo który zniknął z odczytu): wpis zostaje ze starym `readAt`, nic nie jest kasowane,
//     a raport pokazuje go jako „cena nieaktualna” (starszy niż początek ostatniego pełnego odczytu);
//   - tylko odczyt wFirmy: ten moduł niczego do wFirmy ani do kanałów nie wysyła.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import type { WfPrice } from '../import/normalizacja'

export interface CenyTowaru {
  wfirmaGoodId: string
  prices?: WfPrice[]
}

const dwa = (n: number | null) => (n === null ? null : n.toFixed(2))

/** Cena z grupy o nazwie (bez wielkości liter); brutto ≤ 0 albo puste = brak. */
export function cenaZGrupy(prices: WfPrice[] | undefined, nazwa: string): { gross: number; net: number | null } | null {
  const want = nazwa.trim().toLowerCase()
  const p = prices?.find((x) => x.name.trim().toLowerCase() === want)
  if (!p || p.gross === null || !(p.gross > 0)) return null
  return { gross: Math.round(p.gross * 100) / 100, net: p.net === null ? null : Math.round(p.net * 100) / 100 }
}

/**
 * Zapis cen jednej strony odczytu do cenników WFIRMA firmy. Zwraca liczbę zmienionych (albo nowych) wpisów.
 * Klient firmy (RLS); bez cenników WFIRMA nic nie robi (zero zapytań poza jednym odczytem listy cenników).
 */
export async function zapiszCenyZOdczytuWfirmy(db: PrismaClient, items: CenyTowaru[], readAt: Date): Promise<number> {
  const withPrices = items.filter((i) => i.prices?.length)
  if (!withPrices.length) return 0
  const lists = await db.priceList.findMany({ where: { source: 'WFIRMA', wfirmaPriceName: { not: null } }, select: { id: true, wfirmaPriceName: true } })
  if (!lists.length) return 0
  const products = await db.product.findMany({ where: { wfirmaGoodId: { in: withPrices.map((i) => i.wfirmaGoodId) } }, select: { id: true, wfirmaGoodId: true } })
  const productOf = new Map(products.map((p) => [p.wfirmaGoodId!, p.id]))
  const organizationId = organizationIdOf(db)
  let changed = 0
  for (const list of lists) {
    const wanted = withPrices.flatMap((i) => {
      const productId = productOf.get(i.wfirmaGoodId)
      const c = productId ? cenaZGrupy(i.prices, list.wfirmaPriceName!) : null
      return productId && c ? [{ productId, ...c }] : []
    })
    if (!wanted.length) continue
    const existing = await db.priceListEntry.findMany({
      where: { priceListId: list.id, productId: { in: wanted.map((w) => w.productId) } },
      select: { productId: true, priceGross: true, priceNet: true },
    })
    const old = new Map(existing.map((e) => [e.productId, e]))
    const same: string[] = []
    for (const w of wanted) {
      const e = old.get(w.productId)
      if (e && e.priceGross.toFixed(2) === dwa(w.gross) && (e.priceNet === null ? null : e.priceNet.toFixed(2)) === dwa(w.net)) {
        same.push(w.productId)
        continue
      }
      await db.priceListEntry.upsert({
        where: { organizationId_priceListId_productId: { organizationId, priceListId: list.id, productId: w.productId } },
        create: { priceListId: list.id, productId: w.productId, priceGross: dwa(w.gross)!, priceNet: dwa(w.net), source: 'WFIRMA', readAt, changedAt: readAt, changedBy: 'system:wfirma' },
        update: { priceGross: dwa(w.gross)!, priceNet: dwa(w.net), source: 'WFIRMA', readAt, changedAt: readAt, changedBy: 'system:wfirma' },
      })
      changed++
    }
    if (same.length) await db.priceListEntry.updateMany({ where: { priceListId: list.id, productId: { in: same } }, data: { readAt } })
  }
  return changed
}

/**
 * Koniec pełnego odczytu bez błędów zapisu cen: cenniki WFIRMA dostają datę POCZĄTKU tego odczytu (także gdy żadna
 * cena się nie zmieniła). Wpis z `readAt` wcześniejszym nie wrócił w tym odczycie, więc raport uzna go za nieaktualny.
 * Otwarty alert o błędzie cen zamyka się sam.
 */
export async function oznaczOdczytCennikow(db: PrismaClient, startedAt: Date, now: Date = new Date()): Promise<void> {
  await db.priceList.updateMany({ where: { source: 'WFIRMA' }, data: { lastReadAt: startedAt } })
  await db.alert.updateMany({ where: { kind: 'WFIRMA_CENY_BLAD', closedAt: null }, data: { dedupeKey: null, closedAt: now } })
}

