// Rejestr modułów firmy dla API operatora (kontrakt 4.5). Tylko ISTNIEJĄCE przełączniki z Ustawień panelu,
// czytane i zapisywane tymi samymi funkcjami co ekran (ta sama blokada wiersza firmy i ten sam wpis w historii), więc
// przełączenie przez API działa dokładnie jak kliknięcie. Klient TEJ firmy (RLS). Nowy przełącznik = nowy wpis w MODULY.
import type { PrismaClient } from '@prisma/client'
import { planWbudowanyWlaczony } from '@/lib/akcje/silnik'
import { ustawPlanWbudowanyJako } from '@/lib/automaty/dane'
import { type AutomatyWysylki, OPISY_AUTOMATOW, parseAutomatyWysylki, zapiszAutomatyWysylki } from '@/lib/wysylka/automaty'

export interface ModulFirmy {
  klucz: string
  nazwa: string
  opis: string
  wlaczony: boolean
}

interface DefinicjaModulu {
  klucz: string
  nazwa: string
  opis: string
  odczyt: (settings: unknown) => boolean
  zapis: (db: PrismaClient, wlaczony: boolean, aktor: string) => Promise<void>
}

const automatWysylki = (klucz: string, pole: keyof AutomatyWysylki): DefinicjaModulu => ({
  klucz,
  nazwa: OPISY_AUTOMATOW[pole].nazwa,
  opis: `${OPISY_AUTOMATOW[pole].opis} (Ustawienia → Wysyłka i druk → Przewoźnicy.)`,
  odczyt: (s) => parseAutomatyWysylki(s as never)[pole],
  // zmiana liczona pod blokadą wiersza firmy: równoległa zmiana innego przełącznika z panelu nie zostanie nadpisana
  zapis: async (db, wlaczony, aktor) => {
    await zapiszAutomatyWysylki(db, (teraz) => ({ ...teraz, [pole]: wlaczony }), aktor)
  },
})

export const MODULY: readonly DefinicjaModulu[] = [
  {
    klucz: 'maile-do-zamowien',
    nazwa: 'Wbudowany plan maili do zamówień',
    opis: 'Maile do klienta przy zmianie statusu zamówienia według planu wbudowanego (Ustawienia → Sprzedaż i kanały → Automatyczne akcje).',
    odczyt: (s) => planWbudowanyWlaczony(s as never),
    zapis: (db, wlaczony, aktor) => ustawPlanWbudowanyJako(db, wlaczony, aktor),
  },
  automatWysylki('wyslane-po-przyjezdzie', 'wyslanePoPrzyjezdzie'),
  automatWysylki('sledzenie-przesylek', 'sledzenie'),
  automatWysylki('anulowanie-w-sklepie', 'anulowanieWKanale'),
]

const definicja = (klucz: string) => MODULY.find((m) => m.klucz === klucz) ?? null

/** Stan modułów z samych ustawień firmy (czysta funkcja; lista firm czyta ustawienia wielu firm jednym zapytaniem). */
export function modulyZUstawien(settings: unknown): ModulFirmy[] {
  return MODULY.map((m) => ({ klucz: m.klucz, nazwa: m.nazwa, opis: m.opis, wlaczony: m.odczyt(settings ?? null) }))
}

export async function modulyFirmy(db: PrismaClient): Promise<ModulFirmy[]> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  return modulyZUstawien(org?.settings)
}

/** Przełączenie modułu; null = nie ma takiego klucza. `zmienione` = stan przed był inny. */
export async function przelaczModul(db: PrismaClient, klucz: string, wlaczony: boolean, aktor: string): Promise<{ modul: ModulFirmy; zmienione: boolean } | null> {
  const d = definicja(klucz)
  if (!d) return null
  const przed = (await modulyFirmy(db)).find((m) => m.klucz === klucz)!.wlaczony
  if (przed !== wlaczony) await d.zapis(db, wlaczony, aktor)
  const po = (await modulyFirmy(db)).find((m) => m.klucz === klucz)!
  return { modul: po, zmienione: przed !== po.wlaczony }
}
