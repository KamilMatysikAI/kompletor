// Zmiana waluty istniejącego zamówienia (`Order.currency`): nowa rewizja z kanału, samonaprawa przy „bez zmian” w odczycie
// kanału i uzupełnienie po wydaniu (scripts/uzupelnij-walute.ts). Waluta dalej się zmienia (kanał jest źródłem prawdy
// o walucie kwot), ale nigdy po cichu: każda zmiana zostawia wpis w historii zamówienia, a gdy zamówienie albo
// którakolwiek jego paczka ma już dokument sprzedaży albo zapisaną wpłatę, biuro dostaje alert z tym, co sprawdzić.
// Bez danych klientów: w historii i alercie tylko kody walut, numer zamówienia i numer dokumentu.
import type { Prisma } from '@prisma/client'
import { dokumentSprzedazy, ksefBlokuje, type RodzajDokumentu } from './dokument-sprzedazy'
import { alert } from './stan'
import { normalizujWalute } from './waluta'

type Tx = Prisma.TransactionClient

/** Rodzaj wpisu w historii zamówienia (`OrderEvent.kind`). */
export const ZDARZENIE_ZMIANY_WALUTY = 'WALUTA_ZMIENIONA'
/** Rodzaj alertu (grupa „Faktury”, lib/powiadomienia/grupy.ts). */
export const ALERT_WALUTA_PO_DOKUMENCIE = 'WALUTA_ZMIENIONA_PO_DOKUMENCIE'

/** Skąd zmiana: nowa rewizja z kanału, samonaprawa przy odczycie kanału, polecenie uzupełnienia po wydaniu. */
export type ZrodloZmianyWaluty = 'kanal' | 'samonaprawa' | 'uzupelnienie'

const NAZWA_DOKUMENTU: Record<RodzajDokumentu, string> = {
  WFIRMA: 'dokument sprzedaży w wFirmie',
  WFIRMA_NIEWIADOMA: 'dokument sprzedaży w wFirmie (wysyłka bez odpowiedzi, dokument mógł powstać)',
  KSEF: 'fakturę wysłaną do KSeF',
  BL: 'fakturę z BaseLinkera',
}

/** Numer pierwszego dokumentu danego rodzaju, jeśli program go podał; null = nieznany. */
async function numerDokumentu(tx: Tx, rodzaj: RodzajDokumentu, ids: string[]): Promise<string | null> {
  if (rodzaj === 'WFIRMA' || rodzaj === 'WFIRMA_NIEWIADOMA') {
    const p = await tx.invoiceAttempt.findFirst({ where: { orderId: { in: ids }, number: { not: null } }, orderBy: { createdAt: 'desc' }, select: { number: true } })
    return p?.number ?? null
  }
  if (rodzaj === 'KSEF') {
    const szkice = await tx.ksefInvoiceDraft.findMany({ where: { orderId: { in: ids } }, select: { status: true, rodzaj: true, hasheWyslane: true, sesjaRef: true, numer: true, ksefNumer: true } })
    const s = szkice.find(ksefBlokuje)
    return s?.numer ?? s?.ksefNumer ?? null
  }
  const b = await tx.blInvoiceSnapshot.findFirst({ where: { orderId: { in: ids }, OR: [{ kind: null }, { kind: 'normal' }] }, select: { number: true } })
  return b?.number ?? null
}

/** Treść alertu dla biura: co się zmieniło, jaki dokument już jest i co sprawdzić. */
export function trescAlertuWaluty(a: { numer: string; z: string; na: string; dokument: string | null; numerDokumentu: string | null; wplaty: number }): string {
  const co: string[] = []
  if (a.dokument) co.push(`${a.dokument}${a.numerDokumentu ? ` nr ${a.numerDokumentu}` : ' (numer nieznany)'}`)
  if (a.wplaty > 0) co.push(a.wplaty === 1 ? 'zapisaną wpłatę albo zwrot' : `zapisane wpłaty albo zwroty (${a.wplaty})`)
  return (
    `Zamówienie ${a.numer}: kanał zmienił walutę z ${a.z} na ${a.na}, a zamówienie ma już ${co.join(' i ')}, wystawione w ${a.z}. ` +
    `Karta zamówienia, maile do klienta i kwota do zwrotu pokazują teraz ${a.na}. ` +
    `Sprawdź w kanale, w jakiej walucie klient naprawdę zapłacił. Jeśli w ${a.na}, wystaw korektę dokumentu i fakturę ręcznie w ${a.na}` +
    `${a.wplaty > 0 ? ', popraw też zapisane wpłaty' : ''}. Jeśli w ${a.z}, zgłoś błąd zamówienia w kanale: kolejna zmiana z kanału zmieni walutę z powrotem.`
  )
}

export interface WynikZmianyWaluty {
  zmienione: boolean
  z: string
  na: string
  /** Liczba zamówień, którym zmieniono walutę (zamówienie i jego paczki dodatkowe). */
  wiersze: number
  alert: boolean
}

/**
 * Zmienia walutę zamówienia (w transakcji wywołującego, po jego blokadzie zamówienia). `zPaczkami`: także paczki
 * dodatkowe (`parentOrderId`), jak przy rewizji z kanału; uzupełnienie po wydaniu poprawia każdy wiersz osobno.
 * Ta sama waluta = nic (bez wpisu). Zawsze wpis w historii; alert tylko przy dokumencie sprzedaży albo zapisanej wpłacie
 * zamówienia, jego zamówienia głównego albo którejkolwiek paczki.
 */
export async function zmienWaluteZamowienia(tx: Tx, orderId: string, nowa: string, o: { actorId: string; zrodlo: ZrodloZmianyWaluty; zPaczkami: boolean }): Promise<WynikZmianyWaluty> {
  const na = normalizujWalute(nowa)
  const ord = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, externalId: true, channelNumber: true, currency: true, parentOrderId: true } })
  if (!ord) return { zmienione: false, z: na, na, wiersze: 0, alert: false }
  const z = normalizujWalute(ord.currency)
  if (ord.currency === na) return { zmienione: false, z, na, wiersze: 0, alert: false }
  const paczki = await tx.order.findMany({ where: { parentOrderId: ord.id }, select: { id: true } })
  const doZmiany = o.zPaczkami ? [ord.id, ...paczki.map((p) => p.id)] : [ord.id]
  const u = await tx.order.updateMany({ where: { id: { in: doZmiany }, currency: { not: na } }, data: { currency: na } })
  await tx.orderEvent.create({ data: { orderId: ord.id, kind: ZDARZENIE_ZMIANY_WALUTY, actorId: o.actorId, data: { z, na, zrodlo: o.zrodlo, wiersze: u.count } } })
  if (z === na) return { zmienione: true, z, na, wiersze: u.count, alert: false }
  const rodzina = [...new Set([ord.id, ...paczki.map((p) => p.id), ...(ord.parentOrderId ? [ord.parentOrderId] : [])])]
  const [rodzaj, wplaty] = await Promise.all([dokumentSprzedazy(tx, rodzina), tx.orderPayment.count({ where: { orderId: { in: rodzina } } })])
  if (!rodzaj && wplaty === 0) return { zmienione: true, z, na, wiersze: u.count, alert: false }
  const numer = ord.channelNumber ?? ord.externalId
  const message = trescAlertuWaluty({ numer, z, na, dokument: rodzaj ? NAZWA_DOKUMENTU[rodzaj] : null, numerDokumentu: rodzaj ? await numerDokumentu(tx, rodzaj, rodzina) : null, wplaty })
  // bez klucza deduplikacji: każda zmiana waluty to osobna sprawa (powtórka bez zmiany nie dochodzi do tego miejsca)
  await alert(tx, ALERT_WALUTA_PO_DOKUMENCIE, ord.id, message)
  return { zmienione: true, z, na, wiersze: u.count, alert: true }
}
