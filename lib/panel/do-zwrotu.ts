// Lista Braki → „Do zwrotu” pogrupowana po zamówieniu: suma do zwrotu za całe zamówienie (ta sama kwota co przy
// wierszach, lib/zwroty/kwota-braku.ts) i to, czy przy wierszu ma sens przycisk „Wyszedł komplet”. Przycisk znika, gdy
// i tak by odmówił: faktura z BaseLinkera, dokument bez rozchodu (magazyn prowadzi Kompletor), faktura w toku, status
// spoza zakresu albo towaru nie ma na stanie (najpierw przyjęcie na stan i „Synchronizuj stany”). Stan liczy się jak w
// rdzeniu (`brakJednakWPaczceInTx`): na całą pozycję (wszystkie jej braki po spakowaniu, przy zestawie każdy składnik), a
// kolejne pozycje tego zamówienia biorą to, co zostało po poprzednich. Przycisk stoi przy pierwszym wierszu pozycji.
import { availableOf, DEFAULT_WAREHOUSE, type Db, loadCatalog, partsOf } from '../rdzen/stan'
import { fakturaZBl } from '../rdzen/faktura-bl'
import { PO_FAKTURZE_KOMPLET } from '../rdzen/brakuje'

export interface WierszDoZwrotu {
  id: string
  orderLineId: string
  productId: string
  qtyBase: number
  kwotaZwrotuGr: number | null
  order: { id: string; status: string; paymentMethod: string | null }
}

export interface GrupaDoZwrotu<W extends WierszDoZwrotu> {
  orderId: string
  wiersze: W[]
  /** Suma kwot wierszy w groszach; `niepelna` = co najmniej jeden wiersz bez kwoty (składnik zestawu). */
  sumaGr: number
  niepelna: boolean
  /** Numer faktury paczki, gdy wystawiona (Kompletor albo BL); null = bez faktury. */
  faktura: string | null
  /** Id braków, przy których „Wyszedł komplet” jest widoczne (pierwszy wiersz pozycji; akcja zamyka całą pozycję). */
  komplet: Set<string>
  /** Powód braku przycisku dla całej grupy (podpowiedź pod nagłówkiem); null = przycisk przy wierszach albo nic do powiedzenia. */
  powodBezKompletu: string | null
}

/** Grupy w kolejności pierwszego wiersza (lista jest posortowana po dacie spakowania). */
export async function grupyDoZwrotu<W extends WierszDoZwrotu>(db: Db, wiersze: readonly W[]): Promise<GrupaDoZwrotu<W>[]> {
  const kolejnosc: string[] = []
  const poZam = new Map<string, W[]>()
  for (const w of wiersze) {
    if (!poZam.has(w.order.id)) kolejnosc.push(w.order.id)
    poZam.set(w.order.id, [...(poZam.get(w.order.id) ?? []), w])
  }
  if (!kolejnosc.length) return []
  const lineIds = [...new Set(wiersze.map((w) => w.orderLineId))]
  const [zamowienia, proby, linie, braki, naPolce] = await Promise.all([
    db.order.findMany({ where: { id: { in: kolejnosc } }, select: { id: true, packageNo: true, blOrderId: true, parentOrderId: true } }),
    db.invoiceAttempt.findMany({ where: { orderId: { in: kolejnosc }, state: { in: ['ISSUED', 'SENDING', 'UNKNOWN'] } }, select: { orderId: true, packageNo: true, state: true, number: true, wfirmaDocId: true, documentOnly: true } }),
    db.orderLine.findMany({ where: { id: { in: lineIds } }, select: { id: true, productId: true, removed: true } }),
    // te same braki co w rdzeniu po spakowaniu (czekające na zwrot i pomniejszone pobranie), także spoza widocznej strony
    db.shortage.findMany({ where: { orderLineId: { in: lineIds }, state: { in: ['REFUND_PENDING', 'COD_REDUCED'] } }, select: { orderLineId: true, productId: true, qtyBase: true } }),
    // „nie ma na półce” niezatwierdzone przez biuro: rdzeń cofa je przed sprawdzeniem stanu (towar jednak był)
    db.pendingMovement.findMany({ where: { orderId: { in: kolejnosc }, type: 'STOCK_MISSING', state: 'MANUAL', idempotencyKey: { startsWith: 'brak-na-polce:' } }, select: { productId: true, delta: true, idempotencyKey: true } }),
  ])
  const katalog = await loadCatalog(db, linie.flatMap((l) => (l.productId ? [l.productId] : [])))
  const czesci = new Map(linie.map((l) => [l.id, !l.removed && l.productId && katalog.get(l.productId) ? partsOf(katalog.get(l.productId)!) : []]))
  const stany = await db.stock.findMany({ where: { warehouseId: DEFAULT_WAREHOUSE, productId: { in: [...new Set([...czesci.values()].flat().map((p) => p.productId))] } } })
  const dostepne = new Map(stany.map((s) => [s.productId, availableOf(s)]))
  // stan dzielony po kolei między pozycje całej listy (zamówienia i pozycje w kolejności wyświetlania)
  const zostaje = new Map(dostepne)
  /** Pozycje zamówienia, które przejdą „Wyszedł komplet”, przy stanie, który został po wcześniejszych pozycjach. */
  const pozycjeDoKompletu = (ws: readonly W[]): Set<string> => {
    const ok = new Set<string>()
    for (const lineId of [...new Set(ws.map((w) => w.orderLineId))]) {
      const parts = czesci.get(lineId) ?? []
      for (const m of naPolce.filter((x) => x.idempotencyKey.startsWith(`brak-na-polce:${lineId}:`))) zostaje.set(m.productId, (zostaje.get(m.productId) ?? 0) - m.delta)
      let units = parts.length ? Infinity : 0
      for (const p of parts) units = Math.min(units, Math.floor(braki.filter((b) => b.orderLineId === lineId && b.productId === p.productId).reduce((a, b) => a + b.qtyBase, 0) / p.perUnit))
      if (!Number.isFinite(units) || units <= 0) continue
      if (parts.some((p) => (zostaje.get(p.productId) ?? 0) < units * p.perUnit)) continue
      for (const p of parts) zostaje.set(p.productId, (zostaje.get(p.productId) ?? 0) - units * p.perUnit)
      ok.add(lineId)
    }
    return ok
  }
  const out: GrupaDoZwrotu<W>[] = []
  for (const id of kolejnosc) {
    const ws = poZam.get(id)!
    const o = zamowienia.find((x) => x.id === id)
    const paczki = proby.filter((p) => p.orderId === id && p.packageNo === (o?.packageNo ?? 1))
    const wyst = paczki.find((p) => p.state === 'ISSUED') ?? null
    const bl = o ? await fakturaZBl(db, o) : null
    const status = ws[0]!.order.status
    let powod: string | null = null
    if (bl !== null) powod = `Faktura z BaseLinkera (${bl}): ilości popraw tam`
    else if (wyst?.documentOnly) powod = 'Faktura bez rozchodu (magazyn prowadzi Kompletor): gdy towar jednak wyszedł, dofakturuj go ręcznie'
    else if (!wyst && paczki.length) powod = 'Faktura w toku: „Wyszedł komplet” po jej wyniku'
    else if (!wyst && status !== 'SPAKOWANE') powod = 'Paczka wyszła bez faktury z Kompletora: brak zamknij zwrotem'
    const mozna = bl === null && !wyst?.documentOnly && (wyst ? (PO_FAKTURZE_KOMPLET as readonly string[]).includes(status) : status === 'SPAKOWANE' && !paczki.length)
    const komplet = new Set<string>()
    // stan liczony tylko dla zamówień, przy których przycisk w ogóle może być (inaczej zabierałyby go innym)
    if (mozna) {
      const ok = pozycjeDoKompletu(ws)
      const przyPozycji = new Set<string>()
      for (const w of ws) if (ok.has(w.orderLineId) && !przyPozycji.has(w.orderLineId)) {
        przyPozycji.add(w.orderLineId)
        komplet.add(w.id)
      }
    }
    if (mozna && !komplet.size) powod = 'Towaru nie ma na stanie: gdy jednak wyszedł, najpierw przyjmij go na stan i kliknij „Synchronizuj stany” (Produkty)'
    out.push({
      orderId: id,
      wiersze: ws,
      sumaGr: ws.reduce((s, w) => s + (w.kwotaZwrotuGr ?? 0), 0),
      niepelna: ws.some((w) => w.kwotaZwrotuGr === null),
      faktura: bl ?? wyst?.number ?? wyst?.wfirmaDocId ?? null,
      komplet,
      powodBezKompletu: powod,
    })
  }
  return out
}
