// Kwota na liście zamówień: wyszukiwanie po wpisanej kwocie i filtr „Kwota od – do”.
// Kwota = `Order.totalGross`, ta sama, którą lista pokazuje w kolumnie „Kwota” i po której sortuje (indeks
// organizationId + totalGross). Czysty moduł (test w kwota-szukania.test.ts): wartości do zapytania idą jako tekst
// z kropką i dwoma miejscami („201.62”), żeby Decimal porównywał dokładnie, bez liczb zmiennoprzecinkowych.
//  - wyszukiwarka: „201,62”, „201.62”, „201,62 zł”, „1 201,62” = dokładnie ta kwota; „201” bez groszy = cały złoty
//    (201,00–201,99, np. kwota zapamiętana z przelewu bez groszy). To dodatkowy warunek OR obok numeru, produktu
//    i klienta: liczba, która jest też fragmentem numeru zamówienia, dalej znajduje to zamówienie.
//  - filtr: granice włącznie; „do 201” = do 201,00; od > do zamieniamy miejscami.
// Waluta: kwota w walucie zamówienia (jak w kolumnie), bez przeliczania.
import type { Prisma } from '@prisma/client'

/** Najwięcej cyfr złotych (kwota do 99 999 999,99): dłuższe liczby to numery, telefony, EAN-y, nie kwoty. */
const CYFR_ZLOTYCH = 8
const WALUTA = /\s*(?:zł|zl|pln)\.?$/i
const KWOTA = /^(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,](\d{1,2}))?$/

/** Wpisana kwota → grosze (`zGroszami` = wpisano część po przecinku). Ujemne, śmieci i za długie = null. */
export function groszeZ(tekst: string): { grosze: number; zGroszami: boolean } | null {
  const s = tekst.trim().replace(WALUTA, '').trim()
  const m = KWOTA.exec(s)
  if (!m) return null
  const zlote = m[1]!.replace(/[ \u00a0\u202f]/g, '')
  if (zlote.length > CYFR_ZLOTYCH) return null
  const g = m[2] === undefined ? 0 : Number(m[2].padEnd(2, '0'))
  return { grosze: Number(zlote) * 100 + g, zGroszami: m[2] !== undefined }
}

/** grosze → „201.62” (zapis do zapytania i do adresu). */
function zapis(grosze: number): string {
  return `${Math.floor(grosze / 100)}.${String(grosze % 100).padStart(2, '0')}`
}

/** Warunek wyszukiwarki dla frazy będącej kwotą (null = fraza nie jest kwotą). */
export function warunekKwotyZFrazy(fraza: string): Prisma.OrderWhereInput | null {
  const k = groszeZ(fraza)
  if (!k) return null
  if (k.zGroszami) return { totalGross: { equals: zapis(k.grosze) } }
  return { totalGross: { gte: zapis(k.grosze), lt: zapis(k.grosze + 100) } }
}

/** Parametr adresu `kwota_od` / `kwota_do` → „201.62” albo undefined (śmieci odrzucone). */
export function kwotaZAdresu(v: string | undefined): string | undefined {
  if (!v) return undefined
  const k = groszeZ(v.slice(0, 40))
  return k ? zapis(k.grosze) : undefined
}

/** „201.62” → „201,62” do pola filtra. */
export function kwotaDoPola(v: string | undefined): string {
  return v ? v.replace('.', ',') : ''
}

/** Filtr „Kwota od – do” (granice włącznie; od > do zamienione miejscami). */
export function warunekZakresuKwot(od: string | undefined, do_: string | undefined): Prisma.OrderWhereInput | null {
  if (!od && !do_) return null
  let a = od
  let b = do_
  if (a && b && Number(a) > Number(b)) [a, b] = [b, a]
  return { totalGross: { ...(a ? { gte: a } : {}), ...(b ? { lte: b } : {}) } }
}
