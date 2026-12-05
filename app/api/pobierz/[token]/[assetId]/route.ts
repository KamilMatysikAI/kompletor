// Pobranie pliku albo przejście na link z linku do pobrania (publiczne, bez sesji; bramką jest token w adresie,
// sprawdzany w lib/cyfrowe/pobranie.ts: termin, limit pobrań, unieważnienie, firma aktywna). Każde udane GET zjada jedno
// pobranie. HEAD jest jawny i odpowiada 405 bez dotykania bazy: inaczej Next obsłużyłby go handlerem GET, a menedżer
// pobierania pytający najpierw o nagłówki zużyłby dwa pobrania na plik. Wznawiania (`Range`) trasa nie obsługuje: zawsze
// cały plik z kodem 200 i `Accept-Ranges: none` (klient nie próbuje dzielić pobrania na zakresy, z których każdy
// zjadałby pobranie), więc przerwane pobranie zużywa kolejne (opis w docs/produkty.md). Link nie działa = 404 bez treści, która by zdradzała powód. Plik zawsze jako
// załącznik (`attachment`, `nosniff`, `sandbox`), więc wgrany HTML ani SVG nie wykona się w domenie panelu.
// Nagłówki no-referrer, noindex i no-store dokłada też proxy.ts; tu są powtórzone, bo odpowiedź tworzy trasa.
// Duży plik: najwyżej kilka pobrań naraz w procesie (lib/cyfrowe/pobranie.ts); ponad limit 503 z Retry-After, bez
// zużycia pobrania. Treść idzie strumieniem kawałków-widoków na bufor pliku (bez kopii całego pliku), a miejsce w limicie
// zwalnia się po ostatnim kawałku albo po zerwaniu połączenia (zapas czasu w `strumienPliku`).
import { NextResponse } from 'next/server'
import { clientIp } from '@/lib/auth/limiter'
import { ipZablokowane, MSG_LINK_NIE_DZIALA, MSG_ZAJETE, naglowkiPliku, PONOW_PO_S, pobierzPlik, strumienPliku, zapiszNieudane, type WynikPobrania } from '@/lib/cyfrowe/pobranie'

export const dynamic = 'force-dynamic'

const WSPOLNE = { 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' } as const

const nieDziala = () => new NextResponse(MSG_LINK_NIE_DZIALA, { status: 404, headers: { ...WSPOLNE, 'Content-Type': 'text/plain; charset=utf-8' } })

const zajete = () => new NextResponse(MSG_ZAJETE, { status: 503, headers: { ...WSPOLNE, 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': String(PONOW_PO_S) } })

type Ctx = { params: Promise<{ token: string; assetId: string }> }

export async function GET(req: Request, ctx: Ctx) {
  const { token, assetId } = await ctx.params
  const ip = clientIp(req.headers)
  if (ipZablokowane(ip)) return nieDziala()
  let w: WynikPobrania
  try {
    w = await pobierzPlik(token, assetId)
  } catch (e) {
    console.error(`[pobierz] błąd: ${e instanceof Error ? e.name : 'błąd'}`)
    return nieDziala()
  }
  if (!w.ok) {
    if (w.zajete) return zajete()
    if (w.zgadywanie) zapiszNieudane(ip)
    return nieDziala()
  }
  if (w.rodzaj === 'LINK') return new NextResponse(null, { status: 302, headers: { ...WSPOLNE, Location: w.url } })
  return new NextResponse(strumienPliku(w.bytes, w.zwolnij), {
    status: 200,
    headers: { ...WSPOLNE, ...naglowkiPliku({ mime: w.mime, nazwa: w.nazwa, rozmiar: w.bytes.length }) },
  })
}

/** HEAD bez sprawdzania tokenu i bez licznika: 405 z listą dozwolonych metod (menedżer pobierania przechodzi na GET). */
export function HEAD() {
  return new NextResponse(null, { status: 405, headers: { ...WSPOLNE, Allow: 'GET' } })
}
