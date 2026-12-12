import type { PrismaClient } from '@prisma/client'
import { issueCorrection, resolveUnknownCorrections } from '../rdzen/zwroty'
import { TOR_KOREKT_FAKTUROWNI } from '../zwroty/dane-korekty-fakturowni'
import type { KlientFakturowni } from './klient'
import { KorektyFakturowni } from './korekta'

export async function przebiegKorektFakturowni(db: PrismaClient, api: KlientFakturowni, now: Date, signal?: AbortSignal) {
  const korekty = new KorektyFakturowni(db, api, now)
  const budget = { left: 15, take() { signal?.throwIfAborted(); return this.left-- > 0 } }
  const odzyskane = await resolveUnknownCorrections(db, korekty, { now, budget })
  const konta = await db.channelConfig.findMany({ where: { statusMode: 'PRACA' }, select: { channel: true, channelAccountId: true } })
  const czekajace = budget.left > 0 && konta.length ? await db.return.findMany({
    where: { ...TOR_KOREKT_FAKTUROWNI, status: 'KOREKTA', correctionState: null, order: { OR: konta } },
    orderBy: { updatedAt: 'asc' }, take: budget.left, select: { id: true },
  }) : []
  const wynik = { odzyskane: odzyskane.found, wystawione: 0, doSprawdzenia: odzyskane.doSprawdzenia, bledy: odzyskane.errors, wToku: odzyskane.waiting }
  for (const r of czekajace) {
    signal?.throwIfAborted()
    const stan = await issueCorrection(db, r.id, korekty, { now })
    if (stan === 'LIMIT') break
    if (stan === 'WYSTAWIONA') wynik.wystawione++
    if (stan === 'BLAD') wynik.bledy++
    if (stan === 'W_TOKU' || stan === 'TIMEOUT') wynik.wToku++
  }
  return wynik
}
