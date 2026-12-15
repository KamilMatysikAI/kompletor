// Zdjęcie z oferty kanału (Allegro, Woo) dla pozycji zamówienia: zapasowa miniatura, gdy pozycja nie ma produktu albo
// produkt nie ma jeszcze własnego zdjęcia. Jedno zapytanie do ChannelOfferRead na wszystkie pozycje.
import type { Channel, Prisma, PrismaClient } from '@prisma/client'
import { bezpiecznyAdresZdjecia } from './zdjecia-url'

type Db = PrismaClient | Prisma.TransactionClient

export type Konto = { channel: Channel; channelAccountId: string }
export type OfertaPozycji = Konto & { offerId: string | null }
/** `id` = wiersz ChannelOfferRead, `url` = pierwsze bezpieczne zdjęcie oferty. */
export type ZdjecieOferty = { id: string; url: string }

const klucz = (konto: Konto, id: string) => JSON.stringify([konto.channel, konto.channelAccountId, id])

/** Pierwsze zdjęcie oferty każdej pozycji (Allegro i Woo); wynik: funkcja pozycja → zdjęcie albo undefined. */
export async function zdjeciaOfert(db: Db, lines: readonly OfertaPozycji[]): Promise<(l: OfertaPozycji) => ZdjecieOferty | undefined> {
  const konta = new Map<string, Konto & { externalId: { in: string[] } }>()
  for (const l of lines) {
    if (!l.offerId || (l.channel !== 'ALLEGRO' && l.channel !== 'WOO')) continue
    const key = klucz(l, '')
    const konto = konta.get(key) ?? { channel: l.channel, channelAccountId: l.channelAccountId, externalId: { in: [] as string[] } }
    konto.externalId.in.push(l.offerId)
    konta.set(key, konto)
  }
  const out = new Map<string, ZdjecieOferty>()
  if (konta.size) {
    const rows = await db.channelOfferRead.findMany({
      where: { OR: [...konta.values()] },
      select: { id: true, channel: true, channelAccountId: true, externalId: true, imageUrls: true },
    })
    for (const row of rows) {
      const url = row.imageUrls.find(bezpiecznyAdresZdjecia)
      if (url) out.set(klucz(row, row.externalId), { id: row.id, url })
    }
  }
  return (l) => (l.offerId ? out.get(klucz(l, l.offerId)) : undefined)
}

/** Adres do `<img>`: Allegro wprost z a.allegroimg.com (CSP img-src), reszta przez /api/produkty/oferty/<id>. */
export function adresZdjeciaOferty(channel: Channel, z: ZdjecieOferty): string | undefined {
  if (channel !== 'ALLEGRO') return `/api/produkty/oferty/${z.id}`
  const url = new URL(z.url)
  return url.origin === 'https://a.allegroimg.com' ? url.href : undefined
}

/** Zapasowe zdjęcia ofert dla pozycji bez zdjęcia produktu: id pozycji → adres do `<img>`. */
export async function zapasoweZdjeciaOfert(db: Db, lines: readonly (OfertaPozycji & { id: string })[]): Promise<Map<string, string>> {
  const zdjecie = await zdjeciaOfert(db, lines)
  const out = new Map<string, string>()
  for (const l of lines) {
    const z = zdjecie(l)
    const src = z && adresZdjeciaOferty(l.channel, z)
    if (src) out.set(l.id, src)
  }
  return out
}
