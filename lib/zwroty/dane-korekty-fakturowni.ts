import type { Prisma } from '@prisma/client'
import { programFaktur } from '../dokumenty/ustawienia'
import { FAKTUROWNIA_KEY, parseUstawieniaFakturowni } from '../fakturownia/ustawienia'
import { obiekt } from '../pomocniki/json'
import type { Db, Tx } from '../rdzen/stan'

export const TOR_KOREKT_FAKTUROWNI = { invoiceDocId: null } satisfies Prisma.ReturnWhereInput

export function zapisKorektFakturowni(settings: Prisma.JsonValue | null | undefined): boolean {
  const u = parseUstawieniaFakturowni(settings)
  return programFaktur(settings) === FAKTUROWNIA_KEY && u.korekty === true && !!u.magazynId && !u.suchyPrzebieg
}

export async function sprzedazDoKorektyFakturowni(db: Db | Tx, orderId: string) {
  const d = await db.fakturowniaDokument.findFirst({
    where: { orderId, state: 'UZGODNIONY', invoiceAttempt: { is: { state: 'ISSUED', program: FAKTUROWNIA_KEY } } },
    select: { saleId: true, expectedOid: true, providerAccountKey: true, saleSnapshot: true, snapshot: true, invoiceAttempt: { select: { wfirmaDocId: true } } },
  })
  if (!d?.saleId || d.saleId !== d.invoiceAttempt?.wfirmaDocId || !d.expectedOid) return null
  const migawka = obiekt(d.saleSnapshot)
  return {
    id: d.saleId, oid: d.expectedOid, konto: d.providerAccountKey, faktura: obiekt(migawka.fakturownia), doKsef: migawka.doKsef === true,
    powiazania: obiekt(migawka.powiazaniaTowarow), wydane: obiekt(obiekt(d.snapshot).pozycje),
  }
}

export async function innaKorektaFakturowni(db: Db | Tx, orderId: string, returnId: string): Promise<'wystawiona' | 'w_drodze' | null> {
  const r = await db.return.findFirst({
    where: {
      ...TOR_KOREKT_FAKTUROWNI, orderId, id: { not: returnId },
      OR: [{ status: 'KOREKTA' }, { status: 'ZAKONCZONY', correctionState: 'ISSUED' }],
    },
    select: { status: true },
  })
  return r ? r.status === 'ZAKONCZONY' ? 'wystawiona' : 'w_drodze' : null
}
