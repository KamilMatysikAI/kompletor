// Numer karty zamówienia nadawany przez Kompletor (Order.cardNo): kolejny numer w firmie dla zamówienia, które nie ma
// numeru liczbowego z kanału ani numeru z BaseLinkera (po rezygnacji z BL: Empik „…-A”, UUID Allegro). Kod kreskowy
// karty przyjmuje same cyfry (lib/wydruki kodKarty), a skan szuka zamówienia w rejestrze wydruków po treści kodu, więc
// wystarczy numer jednoznaczny w firmie. Numer na wydruku i ekranie zostaje numerem z kanału.
// Nadawany raz (warunek `cardNo: null` przy zapisie), przy pierwszym wydruku karty; ponowienie niczego nie zmienia.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '@/lib/db'
import { advisoryLock, runTx } from '@/lib/rdzen/stan'
import { maNumerLiczbowyZKanalu } from './kod'

type Db = PrismaClient

/**
 * Nadaje numer karty zamówieniom źródłowym podanych zamówień (dosyłka bierze numer zamówienia nadrzędnego, jak kod
 * karty), które nie mają numeru liczbowego z kanału, numeru BL ani numeru karty. Wołający podaje zamówienia, dla
 * których `wczytajZamowienia` nie dało numeru do kodu (także numer BL z cienia), tu sprawdzane są jeszcze raz pola
 * zamówienia pod blokadą firmy. Zwraca liczbę nadanych numerów.
 */
export async function nadajNumeryKart(db: Db, orderIds: readonly string[]): Promise<number> {
  const org = organizationIdOf(db)
  if (!orderIds.length) return 0
  return runTx(db, async (tx) => {
    // jedna blokada na firmę: dwa równoległe wydruki nie dostaną tego samego „max + 1”
    await advisoryLock(tx, `numerKarty:${org}`)
    const zam = await tx.order.findMany({ where: { id: { in: [...orderIds] } }, select: { id: true, parentOrderId: true } })
    const zrodlowe = [...new Set(zam.map((o) => o.parentOrderId ?? o.id))]
    if (!zrodlowe.length) return 0
    const bez = await tx.order.findMany({
      where: { id: { in: zrodlowe }, cardNo: null, blOrderId: null },
      select: { id: true, externalId: true, channelNumber: true },
      orderBy: [{ createdAtChannel: 'asc' }, { id: 'asc' }],
    })
    const doNadania = bez.filter((o) => !maNumerLiczbowyZKanalu(o))
    if (!doNadania.length) return 0
    const max = (await tx.order.aggregate({ _max: { cardNo: true } }))._max.cardNo ?? 0
    let n = 0
    for (const o of doNadania) {
      const r = await tx.order.updateMany({ where: { id: o.id, cardNo: null }, data: { cardNo: max + n + 1 } })
      n += r.count
    }
    return n
  })
}
