import { createHash } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { kluczBlokadyPrzesylki } from '../rdzen/brakuje'
import { lockOrder } from '../rdzen/przejscia'
import { advisoryLock, runTx, type Tx } from '../rdzen/stan'
import { kluczKontaFakturowni, type KlientFakturowni } from './klient'
import { mapujPozycjeZk, stanObieguZk } from './obieg-zk'
import { odczytajGotowosc } from './oczekiwanie-na-dokument'
import { pozycjePelnejPaczki } from './pelna-paczka'

export async function zapiszOczekiwanieNaDokument(db: PrismaClient, api: KlientFakturowni, orderId: string, magazynId: number, dopuszczoneSku: readonly string[] | null, towary: ReadonlyMap<string, number>): Promise<boolean> {
  const organizationId = organizationIdOf(db)
  const providerAccountKey = kluczKontaFakturowni(api)
  const pobierz = async (tx: Tx) => {
    await advisoryLock(tx, kluczBlokadyPrzesylki(orderId))
    if (!await tx.order.findFirst({ where: { id: orderId, organizationId }, select: { id: true } })) return null
    const o = await lockOrder(tx, orderId)
    if (o.status === 'ANULOWANE' || await tx.fakturowniaDokument.findFirst({ where: { organizationId, orderId }, select: { id: true } })) return null
    const zk = await stanObieguZk(tx, orderId)
    if (zk && (zk.stan !== 'POTWIERDZONA' || o.status !== 'SPAKOWANE')) return null
    const [rez, przesylka, linie, dzieci] = await Promise.all([
      tx.fakturowniaRezerwacja.findUnique({ where: { organizationId_orderId: { organizationId, orderId } } }),
      tx.shipment.findFirst({ where: { organizationId, orderId, packageNo: o.packageNo, extraNo: 0, state: 'UTWORZONA' } }),
      tx.orderLine.findMany({ where: { orderId }, select: { id: true, productId: true, qty: true, qtyRejected: true, removed: true } }),
      tx.order.count({ where: { parentOrderId: orderId } }),
    ])
    if (!rez?.docId || rez.stan !== 'AKTYWNA' || rez.providerAccountKey !== providerAccountKey || !przesylka ||
        !rez.pozycje || typeof rez.pozycje !== 'object' || Array.isArray(rez.pozycje)) return null
    let lokalnyMagazynId: string | null | undefined
    let pozycje: Record<string, number> | null
    if (zk?.stan === 'POTWIERDZONA') {
      if (o.parentOrderId || o.packageNo !== 1 || dzieci || linie.some((l) => l.removed || l.qtyRejected !== 0)) return null
      const mapa = mapujPozycjeZk(zk.pelne, towary)
      if ('powod' in mapa) return null
      lokalnyMagazynId = zk.pelne.lokalnyMagazynId
      pozycje = mapa.pozycje
    } else {
      const [rezerwacje, braki, produkty] = await Promise.all([
        tx.reservation.findMany({ where: { orderId }, select: { orderLineId: true, productId: true, warehouseId: true, qtyBase: true, state: true } }),
        tx.shortage.count({ where: { orderId } }),
        tx.product.findMany({ where: { id: { in: linie.flatMap((l) => l.productId ? [l.productId] : []) } }, select: { id: true, sku: true, kind: true, unit: true } }),
      ])
      lokalnyMagazynId = rezerwacje.find((r) => r.state === 'ACTIVE')?.warehouseId
      pozycje = lokalnyMagazynId ? pozycjePelnejPaczki({ parentOrderId: o.parentOrderId, packageNo: o.packageNo, dzieci, braki, lokalnyMagazynId, linie, rezerwacje, produkty, dopuszczoneSku, towary }) : null
    }
    if (!lokalnyMagazynId || !pozycje) return null
    const pozycjeRezerwacji: Record<string, number> = {}
    for (const [id, ilosc] of Object.entries(rez.pozycje)) {
      if (typeof ilosc !== 'number') return null
      pozycjeRezerwacji[id] = ilosc
    }
    const snapshot = { pozycje, magazynId, lokalnyMagazynId, packageNo: o.packageNo, shipmentId: przesylka.id, rezId: rez.docId }
    const snapshotDigest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
    return { snapshot, snapshotDigest, przesylka, rez, pozycjeRezerwacji }
  }
  const przed = await runTx(db, pobierz)
  if (!przed) return false
  const dowod = (m: NonNullable<typeof przed>) => ({ packageNo: m.snapshot.packageNo, przesylka: m.przesylka, rezerwacjaId: m.rez.docId, rezerwacjaStan: m.rez.stan, magazynId, pozycjeRezerwacji: m.pozycjeRezerwacji, pozycjePaczki: m.snapshot.pozycje, calaPaczka: true })
  if (!await odczytajGotowosc(api, dowod(przed))) return false
  return runTx(db, async (tx) => {
    const teraz = await pobierz(tx)
    if (!teraz || teraz.snapshotDigest !== przed.snapshotDigest || teraz.przesylka.updatedAt.getTime() !== przed.przesylka.updatedAt.getTime() ||
        teraz.rez.updatedAt.getTime() !== przed.rez.updatedAt.getTime()) return false
    const zapis = await tx.fakturowniaDokument.createMany({ skipDuplicates: true, data: [{
      organizationId, orderId, packageNo: teraz.snapshot.packageNo, shipmentId: teraz.snapshot.shipmentId, rezId: teraz.snapshot.rezId,
      localWarehouseId: teraz.snapshot.lokalnyMagazynId, providerAccountKey, warehouseId: magazynId,
      snapshot: teraz.snapshot, snapshotDigest: teraz.snapshotDigest,
    }] })
    return zapis.count === 1
  })
}
