// Dokument do maila „Faktura” (wbudowany plan maili i krok reguły „Wyślij e-mail”): która wystawiona faktura
// zamówienia idzie do klienta i pod jakim identyfikatorem dokumentu (`vars.wfirmaDocId` w planie akcji, nazwa pola
// historyczna). Program wFirma: próba `InvoiceAttempt` ISSUED z `wfirmaDocId`. Program „KSeF bezpośrednio”: wiersz
// faktury KSeF (`KsefInvoiceDraft`, rodzaj VAT, z numerem z serii), przyjęty w KSeF albo wystawiony poza KSeF dla osoby
// prywatnej; identyfikator = id wiersza, ten sam, który przyjmuje `pdfFakturyZamowienia` (lib/dokumenty/pdf.ts).
// Bez danych nabywcy: tylko identyfikatory, numery i chwile.
import type { PrismaClient } from '@prisma/client'
import { STATUSY_KSEF_WYSTAWIONE } from '../rdzen/dokument-sprzedazy'
import { ustawieniaDokumentowFirmy } from './firma'

export interface FakturaDoMaila {
  orderId: string
  docId: string
  numer: string | null
  /** chwila wystawienia (wFirma: ostatnia zmiana próby; KSeF: przyjęcie w KSeF albo wystawienie poza KSeF). */
  at: Date
}

const WYSTAWIONE = [...STATUSY_KSEF_WYSTAWIONE]

/** Czy firma wystawia faktury programem „KSeF bezpośrednio” (dokument do maila = wiersz faktury KSeF). */
export async function programKsef(db: PrismaClient): Promise<boolean> {
  return (await ustawieniaDokumentowFirmy(db)).program === 'ksef'
}

/** Wystawione faktury KSeF (VAT, z numerem, przyjęte albo poza KSeF) wskazanych zamówień. */
export async function fakturyKsefZamowien(db: PrismaClient, orderIds: string[]): Promise<FakturaDoMaila[]> {
  if (!orderIds.length) return []
  const rows = await db.ksefInvoiceDraft.findMany({
    where: { orderId: { in: orderIds }, returnId: '', rodzaj: 'VAT', numer: { not: null }, status: { in: WYSTAWIONE } },
    select: { id: true, orderId: true, numer: true, przyjetaAt: true, wytworzonaAt: true, updatedAt: true },
  })
  return rows.map((r) => ({ orderId: r.orderId, docId: r.id, numer: r.numer, at: r.przyjetaAt ?? r.wytworzonaAt ?? r.updatedAt }))
}

/** Program „KSeF bezpośrednio” z momentem „po opłaceniu”: mail „Faktura” nie czeka na status „Wysłane”. */
export async function mailFakturyPoOplaceniu(db: PrismaClient): Promise<boolean> {
  const u = await ustawieniaDokumentowFirmy(db)
  return u.program === 'ksef' && u.wystawiajPrzy === 'OPLACONE'
}

/**
 * Moment wystawienia „po opłaceniu” (program „KSeF bezpośrednio”): mail „Faktura” startuje od wystawienia faktury, nie od
 * statusu „Wysłane”, żeby klient przedsprzedaży dostał fakturę zaraz po wpłacie. Wynik = zamówienia z fakturą wystawioną
 * od `od` (bez względu na status zamówienia); inny moment albo program = pusto (zachowanie bez zmian).
 */
export async function zamowieniaZFakturaPoOplaceniu(db: PrismaClient, od: Date): Promise<string[]> {
  if (!(await mailFakturyPoOplaceniu(db))) return []
  const rows = await db.ksefInvoiceDraft.findMany({
    where: { returnId: '', rodzaj: 'VAT', numer: { not: null }, status: { in: WYSTAWIONE }, OR: [{ przyjetaAt: { gte: od } }, { wytworzonaAt: { gte: od } }] },
    select: { orderId: true },
  })
  return [...new Set(rows.map((r) => r.orderId))]
}

/**
 * Ostatnia wystawiona faktura zamówienia do maila „Faktura” (krok reguły): przy programie „KSeF bezpośrednio” wiersz
 * faktury KSeF, a bez niego (firma przeszła z wFirmy) albo przy innym programie próba wFirmy z dokumentem. `null` = brak.
 */
export async function ostatniaFakturaDoMaila(db: PrismaClient, orderId: string): Promise<FakturaDoMaila | null> {
  if (await programKsef(db)) {
    const k = (await fakturyKsefZamowien(db, [orderId])).sort((a, b) => b.at.getTime() - a.at.getTime())[0]
    if (k) return k
  }
  const f = await db.invoiceAttempt.findFirst({ where: { orderId, state: 'ISSUED', wfirmaDocId: { not: null } }, orderBy: { updatedAt: 'desc' }, select: { wfirmaDocId: true, number: true, updatedAt: true } })
  return f ? { orderId, docId: f.wfirmaDocId!, numer: f.number, at: f.updatedAt } : null
}

/**
 * Faktura z planu maila (`docId` z `vars.wfirmaDocId`) wystawiona w Kompletorze: próba wFirmy z tym dokumentem albo
 * wiersz faktury KSeF o tym id. `null` = dokument spoza Kompletora (kopia faktury z BaseLinkera).
 */
export async function fakturaZPlanu(db: PrismaClient, orderId: string, docId: string): Promise<{ numer: string | null } | null> {
  const f = await db.invoiceAttempt.findFirst({ where: { orderId, state: 'ISSUED', wfirmaDocId: docId }, orderBy: { attemptNo: 'desc' }, select: { number: true } })
  if (f) return { numer: f.number }
  const k = await db.ksefInvoiceDraft.findFirst({ where: { id: docId, orderId, returnId: '', rodzaj: 'VAT', status: { in: WYSTAWIONE } }, select: { numer: true } })
  return k ? { numer: k.numer } : null
}
