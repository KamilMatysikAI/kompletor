// jednorazowe uzupełnienie opcji pozycji (`OrderLine.channelOptions`, np. „Mielenie kawy”) w otwartych
// zamówieniach z kanałów, których adapter czyta opcje (KANALY_Z_OPCJAMI), przyjętych przed wydaniem z odczytem opcji. Droga zapisu ta sama co
// „Odśwież z kanału” na karcie (`odswiezOpisZKanalu`): odczyt jednego zamówienia ze sklepu i zapis opisu,
// idempotentny (powtórka nic nie zmienia). Każde zamówienie osobno: błąd jednego = licznik i linia, reszta leci.
// Na sucho: tylko lista kandydatów, bez odczytu ze sklepu i bez zapisu.
import type { Channel, OrderStatus, PrismaClient } from '@prisma/client'
import { odswiezOpisZKanalu, type OdswiezOpisDeps } from './opis-z-kanalu'

/** Kanały, których adapter podaje opcje pozycji (`ChannelOrderLine.options`); pozostałe nie są kandydatami. */
export const KANALY_Z_OPCJAMI: readonly Channel[] = ['WOO', 'PRESTASHOP', 'IDOSELL']

/** Zamówienia jeszcze przed wysyłką (magazyn je zbiera i pakuje), czyli te, przy których opcje są potrzebne. */
export const STATUSY_OTWARTE_OPCJI: readonly OrderStatus[] = ['NOWE', 'DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE', 'SPAKOWANE', 'DO_WYSLANIA', 'DO_WYJASNIENIA']

export interface WynikUzupelnieniaOpcji {
  kandydaci: number
  ok: number
  bezZmian: number
  pominiete: number
  bledy: { orderId: string; externalId: string; powod: string }[]
}

export async function uzupelnijOpcjePozycji(db: PrismaClient, o: { naSucho: boolean; deps: OdswiezOpisDeps; limit?: number }): Promise<WynikUzupelnieniaOpcji> {
  const zamowienia = await db.order.findMany({
    where: { channel: { in: [...KANALY_Z_OPCJAMI] }, status: { in: [...STATUSY_OTWARTE_OPCJI] } },
    select: { id: true, externalId: true },
    orderBy: { createdAtChannel: 'asc' },
    ...(o.limit ? { take: o.limit } : {}),
  })
  const w: WynikUzupelnieniaOpcji = { kandydaci: zamowienia.length, ok: 0, bezZmian: 0, pominiete: 0, bledy: [] }
  if (o.naSucho) return w
  for (const z of zamowienia) {
    try {
      const r = await odswiezOpisZKanalu(db, z.id, o.deps)
      if (r.wynik === 'OK') {
        if (r.zmian > 0) w.ok++
        else w.bezZmian++
      } else if (r.wynik === 'BLAD') w.bledy.push({ orderId: z.id, externalId: z.externalId, powod: r.powod })
      else w.pominiete++
    } catch (e) {
      // bez komunikatu wyjątku w całości: cudzy wyjątek mógłby nieść fragment odpowiedzi sklepu
      w.bledy.push({ orderId: z.id, externalId: z.externalId, powod: e instanceof Error ? e.name : 'nieznany' })
    }
  }
  return w
}
