// „Zapłać przez PayU” ze strony /zaplac/[token] (publiczne, bez sesji; bramką jest token w adresie, sprawdzany
// w lib/platnosci-online/link.ts: link aktywny, przed terminem, zamówienie nieanulowane i nie za pobraniem, moduł firmy
// włączony, konto firmy niezamknięte, limit prób na token i adres IP). Każde wywołanie = nowa próba i nowe zamówienie w PayU, odpowiedź 303 do bramki. Błąd =
// powrót na stronę linku z kodem komunikatu (bez szczegółów). Tylko POST: GET z maila niczego nie zakłada (405).
// CSRF: zwykła reguła proxy (formularz z tej samej domeny), bez wyjątku.
import { NextResponse } from 'next/server'
import { clientIp } from '@/lib/auth/limiter'
import { MSG_BRAMKA_NIEDOSTEPNA, MSG_ZA_DUZO_PROB, rozpocznijPlatnosc, zapiszNieudane, type WynikStartu } from '@/lib/platnosci-online/link'

export const dynamic = 'force-dynamic'

const WSPOLNE = { 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' } as const

type Ctx = { params: Promise<{ token: string }> }

const kodBledu = (w: Exclude<WynikStartu, { ok: true }>): string => (w.limit || w.blad === MSG_ZA_DUZO_PROB ? 'limit' : w.blad === MSG_BRAMKA_NIEDOSTEPNA ? 'bramka' : 'nieaktualny')

export async function POST(req: Request, ctx: Ctx) {
  const { token } = await ctx.params
  const ip = clientIp(req.headers)
  const powrot = (kod: string) => new NextResponse(null, { status: 303, headers: { ...WSPOLNE, Location: `/zaplac/${encodeURIComponent(token)}?blad=${kod}` } })
  let w: WynikStartu
  try {
    w = await rozpocznijPlatnosc(token, { ip })
  } catch (e) {
    console.error(`[zaplac] błąd: ${e instanceof Error ? e.name : 'błąd'}`)
    return powrot('bramka')
  }
  if (!w.ok) {
    if (w.zgadywanie) zapiszNieudane(ip)
    return powrot(kodBledu(w))
  }
  return new NextResponse(null, { status: 303, headers: { ...WSPOLNE, Location: w.url } })
}

/** GET (podgląd linku w poczcie, prefetch) niczego nie zakłada: 405 z listą dozwolonych metod. */
export function GET() {
  return new NextResponse(null, { status: 405, headers: { ...WSPOLNE, Allow: 'POST' } })
}
