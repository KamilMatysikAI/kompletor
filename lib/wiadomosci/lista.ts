// Lista wiadomości do klienta zamówienia (karta: sekcja i historia). Bez treści: tę pokazuje osobny ekran dla osób
// z `klienci.dane` (lib/klienci/wiadomosc.ts). Lekki moduł bez wysyłki, żeby historia karty nie ciągnęła poczty.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import type { KodKanalu } from './kanaly'

type Db = PrismaClient

/** Po tylu minutach SENDING liczy się jako przerwany (jak STALE_SENDING_MS wysyłki z planu w lib/poczta/wysylka.ts). */
export const PORZUCONA_PO_MS = 10 * 60_000

/** Wiadomości zamówienia do karty (bez treści: tę pokazuje osobny ekran dla osób z `klienci.dane`). */
export interface WiadomoscKarty {
  id: string
  kiedy: Date
  kanal: KodKanalu | string
  szablon: string | null
  temat: string | null
  adresat: string | null
  stan: string
  blad: string | null
  actorId: string
  usunieta: boolean
}

export async function wiadomosciZamowienia(db: Db, orderId: string): Promise<WiadomoscKarty[]> {
  organizationIdOf(db)
  const rows = await db.orderMessage.findMany({
    where: { orderId },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { id: true, createdAt: true, channel: true, templateName: true, subject: true, recipient: true, state: true, error: true, actorId: true, purgedAt: true },
  })
  const now = new Date()
  return rows.map((r) => ({ id: r.id, kiedy: r.createdAt, kanal: r.channel, szablon: r.templateName, temat: r.subject, adresat: r.recipient, stan: stanWiadomosci(r.state, r.createdAt, now), blad: r.error, actorId: r.actorId, usunieta: !!r.purgedAt }))
}

/** Stan do pokazania: SENDING starszy niż próg wysyłki z planu = przebieg przerwany w trakcie, mail mógł dojść (jak porzucone w workerze). */
export function stanWiadomosci(state: string, createdAt: Date, now: Date): string {
  return state === 'SENDING' && now.getTime() - createdAt.getTime() > PORZUCONA_PO_MS ? 'UNCERTAIN' : state
}

export const OPIS_STANU: Record<string, string> = {
  SENT: 'wysłana',
  SENDING: 'w trakcie wysyłki',
  FAILED: 'nie wyszła',
  UNCERTAIN: 'mogła dojść (połączenie zerwane)',
}

