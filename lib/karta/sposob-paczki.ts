// Sposób wysyłki nowej paczki (dosyłka „Dośle później”, paczka z „Podziel zamówienie”) z pól formularza karty.
// Pola jak w „Zmień sposób wysyłki” (`sposob`, `imie`, `firma`, `ulica`, `dom`, `lokal`, `kod`, `miasto`, `telefon`,
// `punkt`, `punkt_z_wyszukiwarki`), z przedrostkiem, bo jeden formularz pozycji niesie wybór dla wielu pozycji.
// Pusty `sposob` = jak w zamówieniu. Dane odbiorcy czyta `poprawkaZFormularza` (te same limity i komunikaty), tylko gdy
// wybrana usługa ich potrzebuje; walidację wobec usługi robi rdzeń (`sprawdzSposobNowejPaczki`).
import type { Carrier, ShippingModule } from '@prisma/client'
import { BladPoprawki, poprawkaZFormularza } from '@/lib/klienci/poprawka'
import { rodzajOpcji, type SposobNowejPaczki } from '@/lib/wysylka/zmiana-sposobu'

const KLUCZ_SPOSOBU_RE = /^[A-Z_]{2,30}:[A-Z_]{2,30}$/
export const POLA_SPOSOBU = ['sposob', 'imie', 'firma', 'ulica', 'dom', 'lokal', 'kod', 'miasto', 'telefon', 'punkt', 'punkt_z_wyszukiwarki'] as const

/** Pole formularza wyboru dla dosyłki z pozycji `lineId` (np. `dosylka_<id>_sposob`). */
export const poleDosylki = (lineId: string, pole: (typeof POLA_SPOSOBU)[number]) => `dosylka_${lineId}_${pole}`

/**
 * Wybór z pól `<przedrostek><pole>`: null = jak w zamówieniu (pusty wybór), `{ blad }` = pola nieczytelne (komunikat
 * bez wartości), inaczej sposób do sprawdzenia przez rdzeń.
 */
export function sposobZPol(get: (nazwa: string) => unknown, przedrostek: string): SposobNowejPaczki | { blad: string } | null {
  const klucz = String(get(`${przedrostek}sposob`) ?? '').trim()
  if (!klucz) return null
  if (!KLUCZ_SPOSOBU_RE.test(klucz)) return { blad: 'Wybierz sposób wysyłki z listy.' }
  const [przewoznik, modul] = klucz.split(':') as [Carrier, ShippingModule]
  const rodzaj = rodzajOpcji(przewoznik, modul)
  const zrodloPunktu = get(`${przedrostek}punkt_z_wyszukiwarki`) === 'tak' ? ('WYSZUKIWARKA' as const) : ('FORMULARZ' as const)
  if (rodzaj === null || rodzaj === 'ODBIOR' || rodzaj === 'Z_KANALU') return { klucz, dostawa: null, zrodloPunktu }
  const f = new FormData()
  for (const p of POLA_SPOSOBU) {
    const v = get(`${przedrostek}${p}`)
    if (typeof v === 'string') f.set(p, v)
  }
  try {
    return { klucz, dostawa: poprawkaZFormularza(f), zrodloPunktu }
  } catch (e) {
    if (e instanceof BladPoprawki) return { blad: e.message }
    throw e
  }
}
