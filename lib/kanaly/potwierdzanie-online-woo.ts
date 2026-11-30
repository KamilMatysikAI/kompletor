// Jednorazowe przeliczenie zamówień Woo przyjętych w „Wstrzymane” (`on-hold`) z bramką online, zanim rdzeń zapisywał
// początek potwierdzania płatności. Dziś takie zamówienie po progu bez wpłaty liczy się jak nieudana płatność online
// (krótki termin trzymania towaru, pytanie o płatność rano), ale zapisane już zamówienia same tego nie dostaną: nie mają
// zapisanego początku potwierdzania, a odczyt sklepu widzi tę samą rewizję („bez zmian”).
// Kandydaci z bazy (kopia zamówienia z kanału ma ostatni status `on-hold`), a metodę płatności rozstrzyga świeży odczyt
// zamówienia ze sklepu (tylko GET, ta sama mapa adaptera co przy zwykłym odczycie): w „Wstrzymane” stoi też przelew
// tradycyjny, którego tytuł metody w kopii nie odróżnia od bramki. Przeliczamy tylko to, co sklep teraz pokazuje jako
// bramkę online w potwierdzaniu bez wpłaty; inny stan zostawiamy zwykłemu odczytowi sklepu.
// Na zamówienie osobno (`oznaczPotwierdzanieOnline`: blokada, warunki drugi raz), błąd jednego nie zatrzymuje reszty.
// Domyślnie na sucho. Powtórka nic nie zmienia: przeliczone zamówienie ma zapisany początek potwierdzania.
// Początek potwierdzania = złożenie zamówienia. Konta w trybie pracy (`ChannelConfig.statusMode` = PRACA) domyślnie bez
// zmian, na osobnej liście: tam zapis planuje prawdziwy mail z pytaniem o płatność, więc wymaga jawnego `takzeWPracy`.
// Maili skrypt nie wysyła: przypomnienie idzie zwykłą drogą przypomnień (worker terminów, rano czasu polskiego).
import type { PrismaClient } from '@prisma/client'
import type { ChannelOrder } from '../adaptery/kontrakt'
import { organizationIdOf } from '../db'
import { oznaczPotwierdzanieOnline } from '../rdzen/zamowienia'
import { PACZKA_ID } from './nieudane-platnosci-woo'

/** Status Woo „Wstrzymane” (lib/adaptery/woo.ts). */
export const WOO_WSTRZYMANE = 'on-hold'

/** Świeży odczyt jednego zamówienia ze sklepu (adapter konta, tylko GET); null = sklep go nie zna. */
export type CzytajZamowienieKanalu = (channelAccountId: string, externalId: string) => Promise<ChannelOrder | null>

export interface WynikPotwierdzaniaOnline {
  naSucho: boolean
  /** zamówień Woo otwartych przed zbieraniem, nieopłaconych, z kopią `on-hold`, bez znacznika i bez zapisanego początku */
  kandydaci: number
  /** po progu: nieudana płatność online, towar trzymany do krótkiego terminu, pytanie o płatność rano */
  oznaczone: string[]
  /** po progu, krótki termin od złożenia już minął: towar od razu wraca do sprzedaży, zamówienie czeka na płatność */
  oznaczoneZwolnione: string[]
  /** przed progiem: zapisany początek potwierdzania, worker terminów oznaczy je po progu */
  czeka: string[]
  /** sklep nie pokazuje bramki online w potwierdzaniu (przelew tradycyjny, inny status, opłacone): bez zmian */
  innyStanWSklepie: string[]
  /** sklep nie zna zamówienia: bez zmian */
  brakWSklepie: string[]
  /** warunki niespełnione pod blokadą (opłacone, po zbieraniu, już przeliczone) */
  pominiete: string[]
  /** wskazane do pominięcia (`pomin`), bez zmian */
  pominieteRecznie: string[]
  /** konto w trybie pracy, bez zmian (chyba że `takzeWPracy`) */
  wPracy: string[]
  takzeWPracy: boolean
  bledy: { numer: string; blad: string }[]
  /** numer → metoda płatności (tytuł ze sklepu, a bez odczytu z kopii), status w sklepie i chwila złożenia; bez danych osobowych */
  zamowienia: Record<string, { metoda: string | null; statusWSklepie: string | null; zlozone: Date }>
}

export async function przeliczPotwierdzanieOnlineWoo(
  db: PrismaClient,
  czytaj: CzytajZamowienieKanalu,
  opts: { naSucho?: boolean; now?: Date; channelAccountId?: string; pomin?: string[]; takzeWPracy?: boolean } = {},
): Promise<WynikPotwierdzaniaOnline> {
  // tylko klient firmy (RLS); klient systemowy przeszedłby po kopiach wszystkich firm
  organizationIdOf(db)
  const naSucho = opts.naSucho !== false
  const now = opts.now ?? new Date()
  const kontoWhere = opts.channelAccountId ? { channelAccountId: opts.channelAccountId } : {}
  const takzeWPracy = opts.takzeWPracy === true
  const pomin = new Set((opts.pomin ?? []).map((x) => x.trim()).filter(Boolean))
  const wynik: WynikPotwierdzaniaOnline = { naSucho, kandydaci: 0, oznaczone: [], oznaczoneZwolnione: [], czeka: [], innyStanWSklepie: [], brakWSklepie: [], pominiete: [], pominieteRecznie: [], wPracy: [], takzeWPracy, bledy: [], zamowienia: {} }
  const snaps = await db.channelOrderSnapshot.findMany({ where: { channel: 'WOO', channelStatus: WOO_WSTRZYMANE, orderId: { not: null }, ...kontoWhere }, select: { orderId: true } })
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
  const flaga = (o: { flags: unknown }, k: string) => (o.flags && typeof o.flags === 'object' ? (o.flags as Record<string, unknown>)[k] : undefined)
  const kandydaci = orders.filter((o) => flaga(o, 'nieudanaPlatnoscOnline') !== true && flaga(o, 'potwierdzanieOnlineOd') === undefined)
  kandydaci.sort((x, y) => x.createdAtChannel.getTime() - y.createdAtChannel.getTime() || x.id.localeCompare(y.id))
  wynik.kandydaci = kandydaci.length
  if (!kandydaci.length) return wynik
  // konta w trybie pracy (statusy, poczta) bez jawnej flagi zostają bez zmian
  const kontaWPracy = takzeWPracy
    ? new Set<string>()
    : new Set((await db.channelConfig.findMany({ where: { channel: 'WOO', statusMode: 'PRACA', ...kontoWhere }, select: { channelAccountId: true } })).map((k) => k.channelAccountId))
  for (const { id, externalId, channelNumber, channelAccountId, createdAtChannel, paymentMethod } of kandydaci) {
    const nr = channelNumber ?? externalId
    wynik.zamowienia[nr] = { metoda: paymentMethod, statusWSklepie: null, zlozone: createdAtChannel }
    if (pomin.has(nr) || pomin.has(externalId)) {
      wynik.pominieteRecznie.push(nr)
      continue
    }
    if (kontaWPracy.has(channelAccountId)) {
      wynik.wPracy.push(nr)
      continue
    }
    try {
      const wSklepie = await czytaj(channelAccountId, externalId)
      if (!wSklepie) {
        wynik.brakWSklepie.push(nr)
        continue
      }
      wynik.zamowienia[nr] = { metoda: wSklepie.paymentMethod, statusWSklepie: wSklepie.channelStatus, zlozone: createdAtChannel }
      if (!wSklepie.paymentOnlineConfirming || wSklepie.paymentState !== 'UNPAID') {
        wynik.innyStanWSklepie.push(nr)
        continue
      }
      const r = await oznaczPotwierdzanieOnline(db, id, { now, naSucho, od: createdAtChannel, actorId: 'system:potwierdzanie-online' })
      if (r === 'oznaczone') wynik.oznaczone.push(nr)
      else if (r === 'oznaczone-zwolnione') wynik.oznaczoneZwolnione.push(nr)
      else if (r === 'czeka') wynik.czeka.push(nr)
      else wynik.pominiete.push(nr)
    } catch (e) {
      wynik.bledy.push({ numer: nr, blad: (e instanceof Error ? e.message : String(e)).slice(0, 300) })
    }
  }
  return wynik
}

const DZIEN_MS = 24 * 3_600_000
const czasPl = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Raport polecenia (CLI) po polsku: liczby, numery z metodą, statusem w sklepie i datą złożenia. Bez danych osobowych. */
export function opisPotwierdzaniaOnlineWoo(w: WynikPotwierdzaniaOnline, now: Date): string {
  const nr = (n: string) => {
    const z = w.zamowienia[n]
    if (!z) return n
    const dni = Math.floor((now.getTime() - z.zlozone.getTime()) / DZIEN_MS)
    return `${n} (metoda: „${z.metoda ?? '(brak)'}”${z.statusWSklepie ? `; w sklepie ${z.statusWSklepie}` : ''}; złożone ${czasPl.format(z.zlozone)}, ${dni} dn.)`
  }
  const lista = (x: string[]) => (x.length ? x.map((n) => `\n      ${nr(n)}`).join('') : ' —')
  const out: string[] = [`[potwierdzanie-online-woo] ${w.naSucho ? 'NA SUCHO (nic nie zapisano; zapis: --wykonaj)' : 'WYKONANIE'}`]
  out.push('  Sklep tylko czytany (jedno zamówienie naraz); maile nie wychodzą ze skryptu: pytanie o płatność wysyła zwykłe przypomnienie rano (9:00, czas polski).')
  if (w.takzeWPracy)
    out.push(`  UWAGA: obejmuje konta w trybie pracy: ${w.naSucho ? 'zapis z --wykonaj zaplanuje' : 'zaplanowano'} pytanie o płatność, które przy włączonej wysyłce poczty wyjdzie do klientów naprawdę.`)
  out.push(`  zamówień otwartych, nieopłaconych, w sklepie „Wstrzymane”, bez znacznika nieudanej płatności: ${w.kandydaci}`)
  out.push(`  ${w.naSucho ? 'dostałyby' : 'dostały'} znacznik nieudanej płatności online, towar trzymany do krótkiego terminu, pytanie o płatność rano (${w.oznaczone.length}):${lista(w.oznaczone)}`)
  out.push(`  ${w.naSucho ? 'dostałyby' : 'dostały'} znacznik, krótki termin od złożenia już minął: towar od razu w sprzedaży, zamówienie czeka na płatność (${w.oznaczoneZwolnione.length}):${lista(w.oznaczoneZwolnione)}`)
  out.push(`  przed progiem: ${w.naSucho ? 'dostałyby' : 'dostały'} początek potwierdzania, oznaczy je worker terminów po progu (${w.czeka.length}):${lista(w.czeka)}`)
  out.push(`  w sklepie nie bramka online w potwierdzaniu (przelew tradycyjny, inny status, opłacone), bez zmian (${w.innyStanWSklepie.length}):${lista(w.innyStanWSklepie)}`)
  out.push(`  sklep nie zna zamówienia, bez zmian (${w.brakWSklepie.length}):${lista(w.brakWSklepie)}`)
  out.push(`  pominięte (warunki niespełnione) (${w.pominiete.length}):${lista(w.pominiete)}`)
  out.push(`  pominięte na życzenie (--pomin), bez zmian (${w.pominieteRecznie.length}):${lista(w.pominieteRecznie)}`)
  out.push(`  konto w trybie pracy, bez zmian (przeliczenie: --takze-w-pracy; wtedy wyjdą prawdziwe maile) (${w.wPracy.length}):${lista(w.wPracy)}`)
  for (const b of w.bledy) out.push(`  błąd ${b.numer}: ${b.blad}`)
  return out.join('\n')
}
