// Jednorazowe przeliczenie zamówień Woo przyjętych z płatnością bramką online w toku (sklep: `pending`), zanim
// Kompletor skracał im rezerwację. Dziś odczyt sklepu daje takiemu zamówieniu krótki termin z zasad rezerwacji firmy
// (jak przy `failed`), ale zapisane już zamówienia same go nie dostaną: odczyt widzi tę samą rewizję („bez zmian”).
// Źródło: wyłącznie dane w bazie (kopia zamówienia z kanału ma ostatni status `pending`), bez odczytu sklepu.
// Na zamówienie osobno (`oznaczNieudanaPlatnoscOtwartego`: blokada, warunki drugi raz, status kopii drugi raz), błąd
// jednego nie zatrzymuje reszty. Domyślnie na sucho, zapis tylko przy świeżym odczycie sklepu. Powtórka nic nie zmienia:
// oznaczone zamówienie ma już znacznik.
//
// Identyfikatora metody płatności kopia nie przechowuje (w zamówieniu jest tytuł z kanału), więc przelew tradycyjny
// z ręcznie ustawionym „Oczekujące na płatność” odsiewa człowiek z raportu (metoda wg tytułu i data przy numerze)
// i wskazuje numery do pominięcia (`pomin`). Zamówienia bez metody (założone ręcznie w panelu sklepu, do zapłaty
// linkiem) pomijamy jak adapter. Konta w trybie pracy (`ChannelConfig.statusMode` = PRACA) domyślnie bez zmian, na
// osobnej liście: tam zapis planuje prawdziwy mail z pytaniem o płatność, więc wymaga jawnego `takzeWPracy`.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { oznaczNieudanaPlatnoscOtwartego } from '../rdzen/zamowienia'
import { MAKS_WIEK_ODCZYTU_MS, PACZKA_ID, swiezoscOdczytuWoo } from './nieudane-platnosci-woo'

/** Status Woo zamówienia czekającego na płatność (lib/adaptery/woo.ts). */
export const WOO_CZEKA_NA_PLATNOSC = 'pending'

/** Metoda płatności zamówienia bez metody w kanale (lib/adaptery/woo.ts: `paymentMethod`). */
const BEZ_METODY = '(brak)'

export interface WynikPlatnosciWToku {
  naSucho: boolean
  /** zamówień Woo otwartych przed zbieraniem, nieopłaconych, z kopią `pending` i bez znacznika */
  kandydaci: number
  /** dostałyby/dostały znacznik: towar trzymany do krótkiego terminu od złożenia */
  oznaczone: string[]
  /** krótki termin od złożenia już minął: towar od razu wraca do sprzedaży */
  oznaczoneZwolnione: string[]
  /** bez metody płatności w kanale (zamówienie z panelu sklepu): zwykły termin, bez zmian */
  bezMetody: string[]
  /** warunki niespełnione pod blokadą (inny status w sklepie, opłacone, po zbieraniu) */
  pominiete: string[]
  /** wskazane do pominięcia (`pomin`), bez zmian */
  pominieteRecznie: string[]
  /** konto w trybie pracy, bez zmian (chyba że `takzeWPracy`) */
  wPracy: string[]
  /** przeliczenie objęło konta w trybie pracy (zapis = prawdziwe maile przy włączonej wysyłce poczty) */
  takzeWPracy: boolean
  bledy: { numer: string; blad: string }[]
  /** numer → metoda wg tytułu i chwila złożenia (bez danych osobowych), do ręcznego sprawdzenia przed zapisem */
  zamowienia: Record<string, { metoda: string | null; zlozone: Date }>
  swiezosc: { konto: string; ostatniOdczyt: Date | null; stary: boolean }[]
  maksWiekMs: number
  /** zapis odmówiony (odczyt któregoś konta za stary): wynik jak na sucho, nic nie zapisano */
  odmowa: string | null
}

export async function przeliczPlatnosciWTokuWoo(
  db: PrismaClient,
  opts: { naSucho?: boolean; now?: Date; channelAccountId?: string; maksWiekMs?: number; pomin?: string[]; takzeWPracy?: boolean } = {},
): Promise<WynikPlatnosciWToku> {
  // tylko klient firmy (RLS); klient systemowy przeszedłby po kopiach wszystkich firm
  organizationIdOf(db)
  let naSucho = opts.naSucho !== false
  const now = opts.now ?? new Date()
  const maksWiekMs = opts.maksWiekMs ?? MAKS_WIEK_ODCZYTU_MS
  const kontoWhere = opts.channelAccountId ? { channelAccountId: opts.channelAccountId } : {}
  const takzeWPracy = opts.takzeWPracy === true
  const pomin = new Set((opts.pomin ?? []).map((x) => x.trim()).filter(Boolean))
  const wynik: WynikPlatnosciWToku = { naSucho, kandydaci: 0, oznaczone: [], oznaczoneZwolnione: [], bezMetody: [], pominiete: [], pominieteRecznie: [], wPracy: [], takzeWPracy, bledy: [], zamowienia: {}, swiezosc: [], maksWiekMs, odmowa: null }
  const snaps = await db.channelOrderSnapshot.findMany({ where: { channel: 'WOO', channelStatus: WOO_CZEKA_NA_PLATNOSC, orderId: { not: null }, ...kontoWhere }, select: { orderId: true } })
  const ids = [...new Set(snaps.map((s) => s.orderId).filter((x): x is string => !!x))]
  const orders: { id: string; externalId: string; channelNumber: string | null; channelAccountId: string; createdAtChannel: Date; paymentMethod: string | null; flags: unknown }[] = []
  for (let i = 0; i < ids.length; i += PACZKA_ID) {
    orders.push(
      ...(await db.order.findMany({
        where: { id: { in: ids.slice(i, i + PACZKA_ID) }, channel: 'WOO', status: { in: ['NOWE', 'DO_WYJASNIENIA'] }, paymentState: 'UNPAID', reservationDeadline: { not: null } },
        select: { id: true, externalId: true, channelNumber: true, channelAccountId: true, createdAtChannel: true, paymentMethod: true, flags: true },
      })),
    )
  }
  const bezZnacznika = orders.filter((o) => !(o.flags && typeof o.flags === 'object' && (o.flags as Record<string, unknown>)['nieudanaPlatnoscOnline'] === true))
  bezZnacznika.sort((x, y) => x.createdAtChannel.getTime() - y.createdAtChannel.getTime() || x.id.localeCompare(y.id))
  wynik.kandydaci = bezZnacznika.length
  if (!bezZnacznika.length) return wynik
  // konta w trybie pracy (statusy, poczta) bez jawnej flagi zostają bez zmian
  const kontaWPracy = takzeWPracy
    ? new Set<string>()
    : new Set((await db.channelConfig.findMany({ where: { channel: 'WOO', statusMode: 'PRACA', ...kontoWhere }, select: { channelAccountId: true } })).map((k) => k.channelAccountId))
  // stan zamówień u nas jest tak świeży jak ostatni udany odczyt sklepu (wpłata mogła przyjść po nim)
  wynik.swiezosc = await swiezoscOdczytuWoo(db, [...new Set(bezZnacznika.filter((o) => !kontaWPracy.has(o.channelAccountId)).map((o) => o.channelAccountId))], now, maksWiekMs)
  const stare = wynik.swiezosc.filter((x) => x.stary)
  if (!naSucho && stare.length) {
    wynik.odmowa = `Ostatni udany odczyt zamówień ze sklepu starszy niż ${Math.round(maksWiekMs / 60_000)} min (konto ${stare.map((x) => x.konto).join(', ')}): poczekaj na kolejny odczyt sklepu (worker co kilka minut) i powtórz polecenie. Nic nie zapisano.`
    naSucho = true
    wynik.naSucho = true
  }
  for (const { id, externalId, channelNumber, channelAccountId, createdAtChannel, paymentMethod } of bezZnacznika) {
    const nr = channelNumber ?? externalId
    wynik.zamowienia[nr] = { metoda: paymentMethod, zlozone: createdAtChannel }
    if (pomin.has(nr) || pomin.has(externalId)) {
      wynik.pominieteRecznie.push(nr)
      continue
    }
    if (kontaWPracy.has(channelAccountId)) {
      wynik.wPracy.push(nr)
      continue
    }
    if (!paymentMethod || paymentMethod === BEZ_METODY) {
      wynik.bezMetody.push(nr)
      continue
    }
    try {
      const r = await oznaczNieudanaPlatnoscOtwartego(db, id, { now, naSucho, statusKanalu: WOO_CZEKA_NA_PLATNOSC, wTrakcie: true, actorId: 'system:platnosc-w-toku' })
      if (r === 'oznaczone') wynik.oznaczone.push(nr)
      else if (r === 'oznaczone-zwolnione') wynik.oznaczoneZwolnione.push(nr)
      else wynik.pominiete.push(nr)
    } catch (e) {
      wynik.bledy.push({ numer: nr, blad: (e instanceof Error ? e.message : String(e)).slice(0, 300) })
    }
  }
  return wynik
}

const DZIEN_MS = 24 * 3_600_000
const czasPl = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Raport polecenia (CLI) po polsku: liczby, numery z metodą wg tytułu, datą złożenia i wiekiem. Bez danych osobowych. */
export function opisPlatnosciWTokuWoo(w: WynikPlatnosciWToku, now: Date): string {
  const nr = (n: string) => {
    const z = w.zamowienia[n]
    if (!z) return n
    const dni = Math.floor((now.getTime() - z.zlozone.getTime()) / DZIEN_MS)
    return `${n} (metoda wg tytułu: „${z.metoda ?? '(brak)'}”; złożone ${czasPl.format(z.zlozone)}, ${dni} dn.)`
  }
  const lista = (x: string[]) => (x.length ? x.map((n) => `\n      ${nr(n)}`).join('') : ' —')
  const tryb = w.odmowa ? 'ODMOWA ZAPISU (wynik jak na sucho, nic nie zapisano)' : w.naSucho ? 'NA SUCHO (nic nie zapisano; zapis: --wykonaj)' : 'WYKONANIE'
  const out: string[] = [`[platnosci-w-toku-woo] ${tryb}`]
  if (w.odmowa) out.push(`  ${w.odmowa}`)
  const prog = Math.round(w.maksWiekMs / 60_000)
  for (const s of w.swiezosc)
    out.push(`  ${s.stary ? 'UWAGA: ' : ''}ostatni udany odczyt zamówień konta ${s.konto}: ${s.ostatniOdczyt ? czasPl.format(s.ostatniOdczyt) : 'nigdy'}${s.stary ? `, starszy niż ${prog} min (zapis z --wykonaj odmówi)` : ''}`)
  out.push('  Metoda wg tytułu z zamówienia (identyfikatora kopia nie przechowuje): przelew tradycyjny albo pobranie z ręcznie ustawionym „Oczekujące na płatność” odsiej przed --wykonaj, dopisując ich numery do --pomin <numer,numer>.')
  if (w.takzeWPracy)
    out.push(`  UWAGA: obejmuje konta w trybie pracy: ${w.naSucho ? 'zapis z --wykonaj zaplanuje' : 'zaplanowano'} pytanie o płatność, które przy włączonej wysyłce poczty wyjdzie do klientów naprawdę (najbliższy ranek o 9:00).`)
  out.push(`  zamówień otwartych, nieopłaconych, w sklepie „Oczekujące na płatność”, bez krótkiego terminu: ${w.kandydaci}`)
  out.push(`  ${w.naSucho ? 'dostałyby' : 'dostały'} krótki termin od złożenia, towar trzymany do niego, pytanie o płatność najbliższego ranka o 9:00 (${w.oznaczone.length}):${lista(w.oznaczone)}`)
  out.push(`  ${w.naSucho ? 'dostałyby' : 'dostały'} krótki termin, który już minął: towar od razu w sprzedaży, zamówienie czeka na płatność (${w.oznaczoneZwolnione.length}):${lista(w.oznaczoneZwolnione)}`)
  out.push(`  bez metody płatności (zamówienie z panelu sklepu), bez zmian (${w.bezMetody.length}):${lista(w.bezMetody)}`)
  out.push(`  pominięte (warunki niespełnione) (${w.pominiete.length}):${lista(w.pominiete)}`)
  out.push(`  pominięte na życzenie (--pomin), bez zmian (${w.pominieteRecznie.length}):${lista(w.pominieteRecznie)}`)
  out.push(`  konto w trybie pracy, bez zmian (przeliczenie: --takze-w-pracy; wtedy wyjdą prawdziwe maile) (${w.wPracy.length}):${lista(w.wPracy)}`)
  for (const b of w.bledy) out.push(`  błąd ${b.numer}: ${b.blad}`)
  return out.join('\n')
}
