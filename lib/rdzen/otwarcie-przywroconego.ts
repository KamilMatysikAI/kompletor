// Odczyt „anulowane” z kanału przy zamówieniu przywróconym przez obsługę po wpłacie (przycisk na karcie dla zamówienia
// anulowanego przez Kompletor za brak wpłaty w terminie). Sklep może dalej zwracać stan sprzed przywrócenia, dopóki
// host zapisu nie otworzy tam zamówienia (wiersz `ChannelWrite` STATUS z kluczem `PRZYWROCONE`). Rozstrzygnięcie po
// stanie tego zlecenia i po rewizji kanału zapisanej przy jego wykonaniu, bez porównywania zegarów.
import type { Prisma } from '@prisma/client'
import { compareRevision } from './zamowienia'

type Tx = Prisma.TransactionClient

/** Klucz wiersza zapisu: otwarcie w kanale zamówienia przywróconego po wpłacie (host zapisu, lib/kanaly/zapis-host.ts). */
export const KLUCZ_OTWARCIA_PRZYWROCONEGO = 'PRZYWROCONE'
/** Zdarzenie przywrócenia; od osoby (`user:*`) = przycisk na karcie. */
export const ZDARZENIE_PRZYWROCENIA = 'OPLACONE_PO_ANULOWANIU'
/** Wynik wykonanego otwarcia z rewizją kanału po zapisie (adapter: `externalRef` przy osłonie `reopenCancelled`). */
export const PREFIKS_REWIZJI_OTWARCIA = 'rewizja:'
/** Zdarzenie w historii: odczyt „anulowane” z kanału pominięty, bo to stan sprzed otwarcia (raz na rewizję zlecenia). */
export const ZDARZENIE_ANULOWANIE_POMINIETE = 'ANULOWANIE_W_KANALE_PRZED_OTWARCIEM'
/** Powód „Do wyjaśnienia”, gdy nie da się odróżnić starego stanu sklepu od nowego anulowania. Bez „; ” w treści. */
export const POWOD_ANULOWANE_W_SKLEPIE_PO_PRZYWROCENIU =
  'sklep pokazuje zamówienie jako anulowane po przywróceniu w Kompletorze: sprawdź w sklepie, czy ktoś je anulował (wtedy anuluj tutaj), czy to stary stan (wtedy zmień status w sklepie)'

export type DecyzjaAnulowania =
  /** zwykłe anulowanie (zamówienie nieprzywracane albo anulowane w sklepie po naszym otwarciu) */
  | { kind: 'ANULUJ' }
  /** stan sklepu sprzed naszego otwarcia: rewizja zapisana, status bez zmian */
  | { kind: 'POMIN'; powod: string }
  /** nie da się odróżnić: „Do wyjaśnienia” z powodem */
  | { kind: 'WYJASNIJ' }

/** Rewizja kanału z wyniku wykonanego otwarcia (`rewizja:<rewizja>`), null gdy kanał jej nie podał. */
export function rewizjaOtwarcia(result: string | null | undefined): string | null {
  if (!result?.startsWith(PREFIKS_REWIZJI_OTWARCIA)) return null
  const r = result.slice(PREFIKS_REWIZJI_OTWARCIA.length).trim()
  return r || null
}

/**
 * Co zrobić z odczytem „anulowane” w rewizji `revision` dla zamówienia, które w Kompletorze nie jest anulowane.
 * Reguła (pierwsza pasująca):
 * 1. brak przywrócenia z karty (zdarzenie od osoby) → ANULUJ, jak dotąd;
 * 2. zlecenie otwarcia czeka albo właśnie wychodzi → POMIN (sklep jeszcze nie dostał naszego zapisu);
 * 3. zlecenie wykonane z rewizją kanału po zapisie: odczyt nowszy niż ta rewizja → ANULUJ (ktoś anulował w sklepie po
 *    otwarciu), nie nowszy → POMIN (odczyt sprzed otwarcia, który dotarł później);
 * 4. sklep już pokazał zamówienie jako otwarte po alercie „zmień status w sklepie” (`sklepOtwartyRewizja` z flag) i odczyt
 *    jest nowszy niż tamten → ANULUJ (anulowanie w sklepie po otwarciu, porównanie w zegarze sklepu jak w 3);
 * 5. reszta (wykonane bez rewizji, np. sklep był już otwarty; zlecenie nieudane albo pominięte; brak zlecenia, bo konto
 *    nie zapisuje) → WYJASNIJ: odczyt może być starym stanem albo nowym anulowaniem, a ciche anulowanie opłaconego
 *    i przywróconego zamówienia albo ciche zignorowanie anulowania w sklepie są gorsze niż pytanie do obsługi.
 */
export async function decyzjaAnulowaniaPrzywroconego(tx: Tx, orderId: string, revision: string | null | undefined, sklepOtwartyRewizja?: string | null): Promise<DecyzjaAnulowania> {
  const przywrocenie = await tx.orderEvent.findFirst({
    where: { orderId, kind: ZDARZENIE_PRZYWROCENIA, actorId: { startsWith: 'user:' } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  })
  if (!przywrocenie) return { kind: 'ANULUJ' }
  const w = await tx.channelWrite.findFirst({
    where: { orderId, kind: 'STATUS', key: KLUCZ_OTWARCIA_PRZYWROCONEGO },
    select: { state: true, result: true },
  })
  if (w && (w.state === 'OCZEKUJE' || w.state === 'WYSYLANIE')) return { kind: 'POMIN', powod: 'otwarcie w sklepie jeszcze nie wyszło' }
  if (w && w.state === 'WYSLANE') {
    const rew = rewizjaOtwarcia(w.result)
    if (rew && revision) return compareRevision(revision, rew) > 0 ? { kind: 'ANULUJ' } : { kind: 'POMIN', powod: 'odczyt sprzed otwarcia w sklepie' }
  }
  if (sklepOtwartyRewizja && revision && compareRevision(revision, sklepOtwartyRewizja) > 0) return { kind: 'ANULUJ' }
  return { kind: 'WYJASNIJ' }
}
