// Terminy odbioru, które przewoźnik podał przy odmowie zamówienia kuriera: jeden format zdania w komunikacie odmowy
// (adapter pisze, ekran czyta). Komunikat odmowy jest zapisywany w zleceniu (`CourierPickupOrder.lastError`), więc
// ekran odczytuje terminy z tego samego tekstu, który pokazuje przy pasku; zapis i odczyt stoją w jednym pliku,
// a test sprawdza, że to, co adapter napisze, ekran odczyta 1:1.

/** Termin odbioru podany przez przewoźnika: dzień RRRR-MM-DD i przedział w minutach od północy. */
export interface TerminPrzewoznika {
  dzien: string
  odMin: number
  doMin: number
}

const NAGLOWEK = (przewoznik: string) => `Terminy odbioru proponowane przez ${przewoznik}: `
const NAGLOWEK_RE = /Terminy odbioru proponowane przez [^:]{1,40}: /
const TERMIN_RE = /(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})[–-](\d{2}):(\d{2})/g

/** Zdanie z terminami do komunikatu odmowy, np. „Terminy odbioru proponowane przez Allegro: 2026-11-30 08:00–16:00”. */
export function zdanieTerminow(przewoznik: string, terminy: string): string {
  return `${NAGLOWEK(przewoznik)}${terminy}`
}

/** Zdanie z terminami w tekście: początek i koniec (kropka przed kolejnym zdaniem komunikatu albo koniec tekstu). */
function zdanieWTekscie(t: string): { od: number; lista: string; po: string } | null {
  const m = NAGLOWEK_RE.exec(t)
  if (!m) return null
  const reszta = t.slice(m.index + m[0].length)
  const koniec = reszta.search(/\.\s/)
  return { od: m.index, lista: koniec >= 0 ? reszta.slice(0, koniec) : reszta, po: koniec >= 0 ? reszta.slice(koniec + 1).trim() : '' }
}

/** RRRR-MM-DD, który istnieje w kalendarzu (np. 2026-11-31 nie istnieje). */
function dataKalendarzowa(d: string): boolean {
  const [r, m, dz] = d.split('-').map(Number) as [number, number, number]
  const t = new Date(Date.UTC(r, m - 1, dz))
  return t.getUTCFullYear() === r && t.getUTCMonth() === m - 1 && t.getUTCDate() === dz
}

/**
 * Terminy z komunikatu odmowy (zdanie z `zdanieTerminow`), bez powtórzeń, w kolejności dni. Terminy bez godzin,
 * z godziną spoza 00:00–23:59 i z datą spoza kalendarza są pomijane (okno wpisuje dzień i dwie godziny). Brak zdania = pusta lista.
 */
export function terminyZOdmowy(tekst: string | null | undefined): TerminPrzewoznika[] {
  const z = zdanieWTekscie(tekst ?? '')
  if (!z) return []
  const out: TerminPrzewoznika[] = []
  for (const x of z.lista.matchAll(TERMIN_RE)) {
    const [h1, m1, h2, m2] = [x[2], x[3], x[4], x[5]].map(Number) as [number, number, number, number]
    // godziny 00:00–23:59 (także koniec; 24:00 odpada) i data, która istnieje w kalendarzu (bez 31.11)
    if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59 || !dataKalendarzowa(x[1]!)) continue
    const p = { dzien: x[1]!, odMin: h1 * 60 + m1, doMin: h2 * 60 + m2 }
    if (p.odMin >= p.doMin) continue
    if (!out.some((o) => o.dzien === p.dzien && o.odMin === p.odMin && o.doMin === p.doMin)) out.push(p)
  }
  return out.sort((a, b) => (a.dzien === b.dzien ? a.odMin - b.odMin : a.dzien < b.dzien ? -1 : 1))
}

/** Komunikat odmowy bez zdania z terminami (terminy pokazuje ekran osobno: przyciski albo zdanie z dniami tygodnia). */
export function bezZdaniaTerminow(tekst: string): string {
  const z = zdanieWTekscie(tekst)
  if (!z) return tekst
  const przed = tekst.slice(0, z.od).replace(/[.\s]+$/, '')
  return [przed, z.po].filter(Boolean).join('. ')
}
