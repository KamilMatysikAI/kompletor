import type { PrismaClient } from '@prisma/client'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { daneDokumentuZamowienia } from '@/lib/dokumenty/dane-zamowienia'
import { komunikatDokumentu, zlozPozycjeDokumentu } from '@/lib/dokumenty/pozycje'
import { issueInvoice } from '@/lib/rdzen/rozchod'
import { FakeWfirma } from './rdzen-fixtures'

export async function zlozDokumentTestowy(db: PrismaClient, orderId: string, odbiorca: () => Promise<OrderRecipient>) {
  const d = await daneDokumentuZamowienia(db, orderId, { odbiorca, program: 'programu testowego' })
  if (d.kind === 'ERROR') return d
  const poz = zlozPozycjeDokumentu({
    totalGross: d.totalGross,
    pozycje: d.pozycje,
    wysylka: d.cfg.wysylka,
    kosztWysylki: d.kosztWysylki,
    rabatMaksProcent: d.cfg.rabatMaksProcent,
    pobranie: d.o.paymentState === 'COD',
    paczkiDodatkowe: d.paczkiDodatkowe,
    rabatMatkiNaDokumencie: d.rabatMatki,
    towarBezPowiazania: true,
  })
  if (poz.problemy.length) return { kind: 'ERROR' as const, message: komunikatDokumentu(poz.problemy) ?? poz.problemy.map((p) => p.kod).join(', ') }
  const zaplaconoGr = d.o.paymentState === 'COD' ? 0 : d.zaplaconoGr === 'CALOSC' ? poz.bruttoGr : Math.min(poz.bruttoGr, d.zaplaconoGr ?? 0)
  return { kind: 'OK' as const, z: { ...poz, zaplaconoGr } }
}

export async function wystawDokumentTestowy(db: PrismaClient, orderId: string, odbiorca: () => Promise<OrderRecipient>, now: Date) {
  const fake = new FakeWfirma()
  const faktury: (Extract<Awaited<ReturnType<typeof zlozDokumentTestowy>>, { kind: 'OK' }>['z'])[] = []
  const wynik = await issueInvoice(db, orderId, {
    findByPrefix: (prefix) => fake.findByPrefix(prefix),
    async issue(req) {
      const dokument = await zlozDokumentTestowy(db, orderId, odbiorca)
      if (dokument.kind === 'ERROR') return dokument
      const result = await fake.issue(req)
      if (result.kind === 'OK') faktury.push(dokument.z)
      return result
    },
  }, { now })
  return { wynik, faktury }
}
