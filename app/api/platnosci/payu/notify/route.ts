// POST /api/platnosci/payu/notify — powiadomienia PayU o zmianie statusu płatności z linku do płatności (publiczne,
// bez sesji; serwer PayU nie ma ciasteczka ani nagłówków przeglądarki, stąd wyjątek CSRF w lib/auth/csrf.ts).
// Bramką jest podpis `OpenPayu-Signature` drugim kluczem firmy wskazanej przez `extOrderId` próby, potem odczyt
// statusu z PayU (lib/platnosci-online/link.ts). Limit ciała 64 KB (nagłówek i faktyczna długość). Kody: zły podpis
// 400, nieznana próba 200 bez skutku, błąd po naszej stronie 5xx (PayU ponawia do 72 h).
import { NextResponse } from 'next/server'
import { MAX_POWIADOMIENIA_B, obsluzPowiadomieniePayu } from '@/lib/platnosci-online/link'

export const dynamic = 'force-dynamic'

const zaDuze = () => NextResponse.json({ error: 'Za duże powiadomienie.' }, { status: 413 })

export async function POST(req: Request) {
  const dlugosc = Number(req.headers.get('content-length') || '0')
  if (!Number.isFinite(dlugosc) || dlugosc > MAX_POWIADOMIENIA_B) return zaDuze()
  let cialo: string
  try {
    cialo = await czytajZLimitem(req, MAX_POWIADOMIENIA_B)
  } catch (e) {
    if (e instanceof ZaDuzeError) return zaDuze()
    // zerwane połączenie albo błąd strumienia: nie „za duże” (PayU i tak ponowi)
    console.error(`[payu-notify] błąd odczytu treści: ${e instanceof Error ? e.name : 'błąd'}`)
    return NextResponse.json({ error: 'Nie udało się odczytać powiadomienia.' }, { status: 400 })
  }
  const naglowek = req.headers.get('openpayu-signature') || req.headers.get('x-openpayu-signature')
  try {
    const w = await obsluzPowiadomieniePayu({ cialo, naglowek })
    return NextResponse.json(w.body, { status: w.status })
  } catch (e) {
    console.error(`[payu-notify] błąd: ${e instanceof Error ? e.name : 'błąd'}`)
    return NextResponse.json({ error: 'Błąd obsługi powiadomienia.' }, { status: 500 })
  }
}

/** GET bez skutku: 405 (PayU wysyła tylko POST). */
export function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } })
}

/** Przekroczony limit treści (jedyny błąd odczytu, który daje 413). */
class ZaDuzeError extends Error {}

/** Treść żądania strumieniem z twardym limitem bajtów (brak albo kłamliwy Content-Length nie wczyta więcej). */
async function czytajZLimitem(req: Request, max: number): Promise<string> {
  if (!req.body) return ''
  const reader = req.body.getReader()
  const kawalki: Uint8Array[] = []
  let razem = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    razem += value.byteLength
    if (razem > max) {
      await reader.cancel().catch(() => undefined)
      throw new ZaDuzeError('za duże')
    }
    kawalki.push(value)
  }
  return Buffer.concat(kawalki).toString('utf8')
}
