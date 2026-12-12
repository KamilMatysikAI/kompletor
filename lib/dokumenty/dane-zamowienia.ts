import type { Order, OrderLine, OrderPayment, PrismaClient } from '@prisma/client'
import type { OrderRecipient } from '../adaptery/kontrakt'
import { kontrahentDoWystawienia } from '../odbiorca/przejscia'
import { parseKonfiguracjaFaktur } from './konfiguracja'
import { zaplaconoDoFaktury } from './platnosci'
import { kluczOferty, pozycjeZamowienia, kosztWysylkiZamowienia, kwotaPaczkiDodatkowej, rabatLiczonyNaDokumencie, WYBOR_BRAKOW_POZA_DOKUMENTEM } from './pozycje'
import { fakturyWWalucie, obcaWaluta, powodFakturyRecznej, walutaZamowienia } from '../rdzen/waluta'

const KOD_WALUTY = /^[A-Z]{3}$/

export async function daneDokumentuZamowienia(
  db: PrismaClient,
  orderId: string,
  opcje: { odbiorca: (orderId: string) => Promise<OrderRecipient | null>; produktyDodatkowe?: string[]; program?: string },
): Promise<
  | {
      kind: 'OK'
      o: Pick<Order, 'id' | 'parentOrderId' | 'paymentMethod' | 'paymentState' | 'wantInvoiceNip' | 'flags'> & {
        lines: Pick<OrderLine, 'channelName' | 'channelSku' | 'productId' | 'removed'>[]
        payments: Pick<OrderPayment, 'kind' | 'amount' | 'paidAt'>[]
      }
      cfg: ReturnType<typeof parseKonfiguracjaFaktur>
      pozycje: ReturnType<typeof pozycjeZamowienia>
      /** Kontrahent w kształcie wFirmy (`name`, `nip`, `street`, `zip`, `city`, `country`). */
      kontrahent: Record<string, unknown>
      chceFakture: boolean
      totalGross: number
      kosztWysylki: number | null
      paczkiDodatkowe: boolean
      rabatMatki: boolean
      zaplaconoGr: ReturnType<typeof zaplaconoDoFaktury>
      waluta: string
      skuProduktu: Map<string, string>
    }
  | { kind: 'ERROR'; message: string }
> {
  const program = opcje.program ?? 'wFirmy'
  // braki po spakowaniu tej paczki (zwrot, mniejsze pobranie): faktura obejmuje to, co wyszło w paczce
  const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true, payments: { select: { kind: true, amount: true, paidAt: true } }, shortages: WYBOR_BRAKOW_POZA_DOKUMENTEM } })
  // waluta z kopii kanału (paczka dodatkowa dziedziczy walutę zamówienia głównego). Obca tylko przy włączonym
  // „Faktury w walucie zamówienia” (druga warstwa za bezpiecznikiem rdzenia: faktura robocza próby idzie tą samą drogą)
  const waluta = await walutaZamowienia(db, o)
  if (obcaWaluta(waluta)) {
    if (program !== 'Fakturowni' && !(await fakturyWWalucie(db))) return { kind: 'ERROR', message: powodFakturyRecznej(waluta) }
    if (!KOD_WALUTY.test(waluta)) return { kind: 'ERROR', message: `Nieczytelny kod waluty zamówienia („${waluta.slice(0, 12)}”): faktura nie została wysłana do ${program}. Wystaw ją ręcznie.` }
  }
  const org = await db.organization.findFirst({ select: { settings: true } })
  const cfg = parseKonfiguracjaFaktur(org?.settings)
  // druga paczka (podział, „dośle później”) pyta, czy zamówienie główne ma rabat liczony dopiero
  // na dokumencie (cena pozycji sprzed rabatu); zamówienie główne pyta, czy ma paczki dodatkowe
  const glowne = o.parentOrderId ? await db.order.findUnique({ where: { id: o.parentOrderId }, include: { lines: true } }) : null
  const paczkiDodatkowe = o.parentOrderId ? 0 : await db.order.count({ where: { parentOrderId: o.id } })
  const wszystkieLinie = [...o.lines, ...(glowne?.lines ?? [])]
  const offerIds = wszystkieLinie.flatMap((l) => (l.offerId ? [l.offerId] : []))
  const offers = new Map(
    (await db.channelOffer.findMany({ where: { externalId: { in: offerIds }, channel: o.channel, channelAccountId: o.channelAccountId }, select: { channel: true, channelAccountId: true, externalId: true, qtyBasePerOffer: true } })).map((x) => [kluczOferty(x.channel, x.channelAccountId, x.externalId), x.qtyBasePerOffer]),
  )
  const direct = await db.product.findMany({ where: { id: { in: [...wszystkieLinie.flatMap((l) => (l.productId ? [l.productId] : [])), ...(opcje.produktyDodatkowe ?? [])] } }, include: { bundleComponents: true } })
  const parts = await db.product.findMany({ where: { id: { in: direct.flatMap((p) => p.bundleComponents.map((c) => c.componentId)) } }, include: { bundleComponents: true } })
  const products = new Map([...parts, ...direct].map((p) => [p.id, p]))

  // druga paczka (podział, „dośle później”) nie ma własnego rekordu klienta ani prośby
  // o fakturę — nabywca i prośba z zamówienia głównego
  const odbiorca = await opcje.odbiorca(glowne?.id ?? o.id)
  if (!odbiorca) return { kind: 'ERROR', message: `Brak danych nabywcy (dane klienta niedostępne): faktura nie została wysłana do ${program}` }
  const chceFakture = o.wantInvoiceNip || !!glowne?.wantInvoiceNip
  const k = kontrahentDoWystawienia(odbiorca, chceFakture)
  if (!k.ok) return { kind: 'ERROR', message: `Brak danych nabywcy do faktury: ${k.braki.join(', ')}` }

  const pozycje = pozycjeZamowienia(o, products, offers, o.shortages)
  const rabatMatki = !!glowne && rabatLiczonyNaDokumencie({ totalGross: Number(glowne.totalGross), kosztWysylki: kosztWysylkiZamowienia(glowne), pozycje: pozycjeZamowienia(glowne, products, offers), rabatMaksProcent: cfg.rabatMaksProcent })
  return {
    kind: 'OK',
    o,
    cfg,
    pozycje,
    kontrahent: k.wartosc,
    chceFakture,
    totalGross: o.parentOrderId ? kwotaPaczkiDodatkowej(pozycje) : Number(o.totalGross),
    kosztWysylki: kosztWysylkiZamowienia(o),
    paczkiDodatkowe: paczkiDodatkowe > 0,
    rabatMatki,
    zaplaconoGr: zaplaconoDoFaktury(o, o.payments),
    waluta,
    skuProduktu: new Map([...products.values()].map((p) => [p.id, p.sku])),
  }
}
