// Przesyłka nadana poza Kompletorem (panel przewoźnika, punkt nadania, kurier zamówiony telefonicznie): numer nadania
// wpisany ręcznie jest pełnoprawną przesyłką zamówienia, czyli wierszem Shipment z adapterKey `reczna`, w stanie
// UTWORZONA, z przewoźnikiem wybranym z listy firmy (albo BRAK = „inny przewoźnik”), bez etykiety i bez identyfikatora
// u przewoźnika (`externalRef` null). Bez migracji: pola i więzy modelu to dopuszczają, a indeks częściowy
// `Shipment_aktywna_paczka` pilnuje jednej aktywnej przesyłki głównej na paczkę, tak samo jak przy przesyłce z modułu.
//
// Numer idzie dalej tą samą drogą co numer z modułu przewoźnika:
//  - do kanału (sklep, Allegro, Empik) przy wpisaniu: zdarzenie NUMER_NADANIA_GOTOWY w tej samej transakcji
//    (`zglosNumerNadania`), plan zapisów na kanały bierze je przy najbliższym przebiegu;
//  - do klienta przy „Wysłane”: mail „Wysłane” czyta przesyłki UTWORZONA z numerem (`przesylkaDoMaila`).
// Numer wpisany przy „Wysłane” daje i przesyłkę, i pole `nadanie` w zdarzeniu WYSLANE; zapis do kanału ma unikalny
// klucz (zamówienie, NADANIE, numer), więc ten sam numer z dwóch źródeł idzie do kanału raz.
//
// Świadomie poza przesyłką ręczną (nie ma modułu, który by to zrobił):
//  - zamawianie kuriera: liczy przesyłki po adapterKey reguły przewoźnika, `reczna` nim nie jest (protokół odbioru
//    przesyłkę ręczną obejmuje, lib/wysylka/protokol.ts);
//  - śledzenie u przewoźnika: wymaga identyfikatora u przewoźnika (`externalRef`), ręczna go nie ma; „Wysłane”
//    daje przycisk na karcie albo „Przyjechał kurier” (przesyłka ma numer, więc przejście ją przyjmuje);
//  - anulowanie u przewoźnika i etykieta: paczkę nadano poza Kompletorem, tu jest tylko „Wycofaj” (pomyłka);
//  - automaty firmy: osobne rodzaje zdarzeń (PRZESYLKA_RECZNA*), bo „Utworzono przesyłkę” ustawia „Do wysłania”
//    i drukuje etykietę, a ręczna nie zmienia statusu i etykiety nie ma.
// Komunikaty bez danych klienta (numer nadania nie jest daną osobową).
import type { Carrier, Channel, OrderStatus, Prisma, PrismaClient, Shipment } from '@prisma/client'
import { deriveReference } from '../adaptery/rejestr'
import { organizationIdOf } from '../db'
import { stanObieguZk } from '../fakturownia/obieg-zk'
import { CARRIER_LABEL } from '../panel/format'
import { nazwyOsobFirmy } from '../panel/ustawienia-rezerwacji'
import { przewoznicyFirmy } from '../praca/dane'
import { numerNadania } from '../praca/przejscia-ekran'
import { kluczBlokadyPrzesylki } from '../rdzen/brakuje'
import { advisoryLock, runTx } from '../rdzen/stan'
import { wczytajZamowienia } from '../stanowisko/zamowienia'
import { bramkaTrybu, RECZNA_KEY, ZAPIS_NUMERU_POMINIETY, zamknijZapisyNumeru, type DepsNadania } from './nadanie'
import { linkSledzeniaDoMaila } from './link-sledzenia'
import { powodNieDotyczy } from './podglad'
import { przewoznikDoKanalu, zglosNumerNadania } from './zdarzenia'

type Db = PrismaClient
type Tx = Prisma.TransactionClient

export { RECZNA_KEY }
export const jestReczna = (adapterKey: string): boolean => adapterKey === RECZNA_KEY

/** Statusy, w których paczka czeka na kuriera: tu wpisuje się numer bez zmiany statusu (przy „Wysłane”: pole obok przycisku). */
export const STATUSY_RECZNEJ: readonly OrderStatus[] = ['SPAKOWANE', 'DO_WYSLANIA']

/** Zdarzenia zamówienia (historia karty, API). Pole `nadanie` = bieżący numer zamówienia (pusty po wycofaniu). */
export const ZDARZENIE_RECZNEJ = 'PRZESYLKA_RECZNA'
export const ZDARZENIE_RECZNEJ_POPRAWKA = 'PRZESYLKA_RECZNA_POPRAWIONA'
export const ZDARZENIE_RECZNEJ_WYCOFANIE = 'PRZESYLKA_RECZNA_WYCOFANA'

export const ZLY_NUMER = 'Numer nadania: same litery, cyfry i myślnik, od 4 do 40 znaków.'
const NUMER_Z_ETYKIETY_ZK = 'ZK: użyj „Utwórz przesyłkę” i pobierz etykietę przewoźnika. Kompletor zapisze numer nadania.'
const JUZ_WYSLANE = 'Zamówienie jest już wysłane.'
export const ZLY_PRZEWOZNIK = 'Przewoźnik paczki: wybierz z listy albo „inny przewoźnik”.'
const AKTYWNE = ['TWORZENIE', 'UTWORZONA', 'NIEJEDNOZNACZNA'] as const

/** Nazwa przewoźnika przesyłki ręcznej na ekranie (BRAK = wybrano „inny przewoźnik”). */
export const nazwaPrzewoznikaRecznej = (c: Carrier): string => (c === 'BRAK' ? 'inny przewoźnik' : CARRIER_LABEL[c])

/** Tekst przesyłki, która już jest (z modułu albo ręczna): bez drugiej, dopóki pierwsza nie zniknie. */
export function komunikatIstniejacej(s: Pick<Shipment, 'adapterKey' | 'trackingNumber' | 'state'>): string {
  if (jestReczna(s.adapterKey)) return `Paczka ma już numer nadania${s.trackingNumber ? ` ${s.trackingNumber}` : ''} wpisany ręcznie: popraw go albo wycofaj w bloku „Przesyłka”, zanim wpiszesz inny.`
  if (s.state !== 'UTWORZONA') return 'Paczka ma przesyłkę w trakcie tworzenia albo do sprawdzenia u przewoźnika: najpierw ją rozstrzygnij w bloku „Przesyłka”.'
  return `Paczka ma już przesyłkę utworzoną w Kompletorze${s.trackingNumber ? ` (numer ${s.trackingNumber})` : ''}: najpierw ją anuluj, zanim wpiszesz inny numer.`
}

export const WYBIERZ_PRZEWOZNIKA = 'Zamówienie ma wysyłkę „Wysyłam z Allegro”, a paczka wyszła poza Allegro: wybierz przewoźnika, którym ją nadano (albo „inny przewoźnik”), żeby Allegro przyjęło numer.'

/**
 * Lista przewoźników paczki nadanej poza Kompletorem: przewoźnicy z reguł firmy bez „Allegro”. ALLEGRO to przesyłka
 * tworzona przez Allegro („Wysyłam z Allegro”), której numer dopisuje samo Allegro: numer wpisany ręcznie z tym
 * przewoźnikiem nigdy nie trafiłby do Allegro.
 */
export async function przewoznicyRecznej(db: Db, channel: Channel): Promise<{ carrier: Carrier; nazwa: string }[]> {
  return (await przewoznicyFirmy(db, channel)).filter((x) => x.carrier !== 'ALLEGRO')
}

/**
 * Przewoźnik wybrany na ekranie: 'BRAK' = „inny przewoźnik”; '' albo brak = nie wybrano, czyli też BRAK (do kanału
 * pójdzie przewoźnik zamówienia, lib/wysylka/zdarzenia.ts), z wyjątkiem zamówienia „Wysyłam z Allegro”: tam wybór jest
 * wymagany. Inaczej tylko przewoźnik z listy `przewoznicyRecznej`. Zwraca przewoźnika albo powód odmowy.
 */
export async function przewoznikRecznej(db: Db, o: { channel: Channel; carrier: Carrier | null }, wartosc: unknown): Promise<{ carrier: Carrier } | { powod: string }> {
  if (wartosc === undefined || wartosc === null || wartosc === '') return o.carrier === 'ALLEGRO' ? { powod: WYBIERZ_PRZEWOZNIKA } : { carrier: 'BRAK' }
  if (wartosc === 'BRAK') return { carrier: 'BRAK' }
  if (typeof wartosc !== 'string') return { powod: ZLY_PRZEWOZNIK }
  const wybrany = (await przewoznicyRecznej(db, o.channel)).find((x) => x.carrier === wartosc)
  return wybrany ? { carrier: wybrany.carrier } : { powod: ZLY_PRZEWOZNIK }
}

export interface BramkaRecznej {
  /** null = wolno wpisać numer; inaczej powód dla ekranu. */
  powod: string | null
  /** Zamówienie bez przesyłki (odbiór osobisty, bez wysyłki, anulowane): pola nie ma. */
  nieDotyczy: boolean
  /** Status zamówienia pozwala wpisać numer (Spakowane, Do wysłania); `powod` może wtedy mówić już tylko o trybie konta. */
  wStatusie: boolean
  przewoznicy: { carrier: Carrier; nazwa: string }[]
  /** Przewoźnik zamówienia, gdy jest na liście (domyślny wybór w formularzu); '' = bez wyboru. */
  domyslny: string
  /** Zamówienie „Wysyłam z Allegro”: przewoźnika paczki trzeba wybrać (bez domyślnego). */
  wymagaWyboru: boolean
}

/** Czy i dlaczego nie wolno wpisać numeru paczki nadanej poza Kompletorem. Tylko odczyt, bez sieci. */
export async function bramkaRecznej(db: Db, orderId: string, deps: DepsNadania = {}): Promise<BramkaRecznej | null> {
  organizationIdOf(db)
  const [z] = await wczytajZamowienia(db, [orderId])
  if (!z) return null
  if (powodNieDotyczy({ status: z.status, carrier: z.carrier, tylkoBezStanu: z.tylkoBezStanu, liczbaPozycji: z.pozycje.length, ponownaWysylka: z.ponownaWysylka })) return { powod: null, nieDotyczy: true, wStatusie: false, przewoznicy: [], domyslny: '', wymagaWyboru: false }
  const przewoznicy = await przewoznicyRecznej(db, z.channel)
  const domyslny = przewoznicy.some((x) => x.carrier === z.carrier) ? (z.carrier ?? '') : ''
  const wymagaWyboru = z.carrier === 'ALLEGRO'
  if (!STATUSY_RECZNEJ.includes(z.status))
    return {
      powod: z.status === 'WYSLANE' || z.status === 'ODEBRANE' ? JUZ_WYSLANE : 'Numer paczki nadanej poza Kompletorem wpiszesz po spakowaniu (status „Spakowane” albo „Do wysłania”).',
      nieDotyczy: false,
      wStatusie: false,
      przewoznicy,
      domyslny,
      wymagaWyboru,
    }
  const tryb = await bramkaTrybu(db, z, deps, 'nadawanie')
  const zk = !tryb && await stanObieguZk(db, orderId)
  const reczna = zk && await db.shipment.findFirst({ where: { orderId, extraNo: 0, state: 'UTWORZONA', adapterKey: RECZNA_KEY }, select: { id: true } })
  return { powod: tryb ?? (zk && !reczna ? NUMER_Z_ETYKIETY_ZK : null), nieDotyczy: false, wStatusie: true, przewoznicy, domyslny, wymagaWyboru }
}

/**
 * POTWIERDZ = ten sam numer ma przesyłka innego zamówienia: dwa zamówienia w jednej paczce to normalny przypadek, ale
 * też typowa literówka albo pomylona karta, więc zapis dopiero po potwierdzeniu (`wspolnaPaczka`).
 */
export type WynikRecznej = { wynik: 'ZAPISANA'; przesylka: Shipment; istniala: boolean } | { wynik: 'ODMOWA'; powod: string } | { wynik: 'POTWIERDZ'; powod: string; zamowienie: string }

/** Inne zamówienie firmy z aktywną przesyłką o tym numerze (numer zamówienia w kanale); null = brak. */
async function numerInnegoZamowienia(tx: Tx | Db, orderId: string, numer: string): Promise<string | null> {
  const s = await tx.shipment.findFirst({ where: { trackingNumber: numer, orderId: { not: orderId }, state: { in: [...AKTYWNE] } }, orderBy: { createdAt: 'asc' }, select: { order: { select: { externalId: true } } } })
  return s ? s.order.externalId : null
}

export const ostrzezenieWspolnejPaczki = (numer: string, zamowienie: string): string =>
  `Numer ${numer} ma już zamówienie ${zamowienie}. Jeśli oba zamówienia wyszły w jednej paczce, potwierdź wspólną paczkę i zapisz jeszcze raz; jeśli nie, sprawdź numer z etykiety.`

/**
 * Zapisy numeru do kanału po wpisaniu numeru (także ponownym, po wycofaniu albo przy poprawce samego przewoźnika).
 * Zapis ma unikalny klucz (zamówienie, NADANIE, numer), więc plan nie doda drugiego wiersza: tu istniejący wiersz
 * dostaje bieżącego przewoźnika.
 *  - czeka (OCZEKUJE): podmiana przewoźnika;
 *  - błąd (BLAD) albo zamknięty bez wysłania (wycofany numer): z powrotem do kolejki z bieżącym przewoźnikiem;
 *  - wysłany (WYSLANE) z innym przewoźnikiem: do kolejki jeszcze raz; kanał decyduje, czy przyjmie zmianę
 *    przewoźnika: Allegro i Woo przy tym samym numerze nic nie dopisują (numer już jest), Empik nadpisuje przewoźnika;
 *  - niepewny (NIEJEDNOZNACZNY): sama podmiana przewoźnika, ponowienie zostaje człowiekowi („Wypchnij teraz”);
 *  - w trakcie wysyłania (WYSYLANIE) i w cieniu (CIEN): bez zmian.
 */
async function uzgodnijZapisyNumeru(tx: Tx, orderId: string, numer: string, carrier: string, now: Date): Promise<void> {
  const rows = await tx.channelWrite.findMany({ where: { orderId, kind: 'NADANIE', key: numer }, select: { id: true, state: true, carrier: true, result: true } })
  for (const r of rows) {
    const pominiety = r.state === 'WYSLANE' && r.result === ZAPIS_NUMERU_POMINIETY
    const inny = r.carrier !== carrier
    if (pominiety || r.state === 'BLAD' || (r.state === 'WYSLANE' && inny)) {
      await tx.channelWrite.update({ where: { id: r.id }, data: { state: 'OCZEKUJE', carrier, attempts: 0, nextAttemptAt: now, lockedAt: null, lastError: null, result: null, doneAt: null } })
      await tx.alert.updateMany({ where: { closedAt: null, dedupeKey: { startsWith: `zapis:${r.id}:` } }, data: { closedAt: now } })
    } else if (inny && (r.state === 'OCZEKUJE' || r.state === 'NIEJEDNOZNACZNY')) await tx.channelWrite.update({ where: { id: r.id }, data: { carrier } })
  }
}

/**
 * Zapis przesyłki ręcznej w transakcji wołającego (wpis z bloku „Przesyłka” i numer przy „Wysłane”): blokada
 * przesyłki zamówienia (ta sama co przy „Utwórz przesyłkę”, więc wpis i nadanie modułem się wykluczają), jedna aktywna
 * przesyłka główna na paczkę, zdarzenie zamówienia i zgłoszenie numeru do kanału. Ten sam numer drugi raz (podwójne
 * kliknięcie) = istniejąca przesyłka bez zmian.
 */
export async function zapiszReczna(tx: Tx, z: { orderId: string; numer: string; carrier: Carrier; userId: string; now?: Date; wspolnaPaczka?: boolean }): Promise<WynikRecznej> {
  await advisoryLock(tx, kluczBlokadyPrzesylki(z.orderId))
  const o = await tx.order.findUnique({ where: { id: z.orderId }, select: { id: true, packageNo: true, organizationId: true, carrier: true } })
  if (!o) return { wynik: 'ODMOWA', powod: 'Nie ma takiego zamówienia.' }
  const akt = await tx.shipment.findFirst({ where: { orderId: o.id, packageNo: o.packageNo, extraNo: 0, state: { in: [...AKTYWNE] } }, orderBy: { createdAt: 'desc' } })
  if (akt) return akt.trackingNumber === z.numer && akt.state === 'UTWORZONA' ? { wynik: 'ZAPISANA', przesylka: akt, istniala: true } : { wynik: 'ODMOWA', powod: komunikatIstniejacej(akt) }
  if (await stanObieguZk(tx, o.id)) return { wynik: 'ODMOWA', powod: NUMER_Z_ETYKIETY_ZK }
  const inne = await numerInnegoZamowienia(tx, o.id, z.numer)
  if (inne && !z.wspolnaPaczka) return { wynik: 'POTWIERDZ', powod: ostrzezenieWspolnejPaczki(z.numer, inne), zamowienie: inne }
  const now = z.now ?? new Date()
  // referencja tylko jako klucz unikalności wiersza (do przewoźnika nic nie idzie): kolejna ręczna paczki = nowy numer
  const ktora = (await tx.shipment.count({ where: { orderId: o.id, packageNo: o.packageNo, adapterKey: RECZNA_KEY } })) + 1
  const reference = deriveReference([o.organizationId, o.id, o.packageNo, RECZNA_KEY, ktora])
  const actorId = `user:${z.userId}`
  const s = await tx.shipment.create({
    data: { orderId: o.id, packageNo: o.packageNo, reference, state: 'UTWORZONA', adapterKey: RECZNA_KEY, carrier: z.carrier, trackingNumber: z.numer, requestedBy: z.userId, createdAt: now },
  })
  await tx.orderEvent.create({ data: { orderId: o.id, kind: ZDARZENIE_RECZNEJ, actorId, data: { przesylka: s.id, przewoznik: s.carrier, nadanie: z.numer, ...(inne ? { wspolnaPaczkaZ: inne } : {}) } } })
  await zglosNumerNadania(tx, { shipmentId: s.id, orderId: o.id, packageNo: o.packageNo, carrier: s.carrier, adapterKey: RECZNA_KEY, trackingNumber: z.numer }, actorId)
  await uzgodnijZapisyNumeru(tx, o.id, z.numer, przewoznikDoKanalu(s.carrier, o.carrier), now)
  return { wynik: 'ZAPISANA', przesylka: s, istniala: false }
}

/**
 * Oznaczenie przesyłki ręcznej jako wycofanej w transakcji wołającego (bez zdarzenia zamówienia). null = już nie jest
 * aktywna. `zamknijZapisy: false` przy poprawce samego przewoźnika: numer zostaje, więc jego zapis do kanału też.
 */
async function wycofajWTx(tx: Tx, s: Shipment, now: Date, zamknijZapisy = true): Promise<{ zamknieteZapisy: number } | null> {
  const u = await tx.shipment.updateMany({ where: { id: s.id, state: 'UTWORZONA', adapterKey: RECZNA_KEY }, data: { state: 'ANULOWANA', lastError: 'Wycofana: numer nadania wpisany przez pomyłkę.' } })
  if (!u.count) return null
  return { zamknieteZapisy: zamknijZapisy && s.trackingNumber ? await zamknijZapisyNumeru(tx, s.orderId, s.trackingNumber, now) : 0 }
}

/** Przesyłka ręczna tego zamówienia, którą wolno poprawić albo wycofać; inaczej powód. */
async function recznaDoZmiany(db: Db, orderId: string, shipmentId: string, deps: DepsNadania): Promise<{ s: Shipment; channel: Channel; carrier: Carrier | null } | { powod: string }> {
  const s = await db.shipment.findFirst({ where: { id: shipmentId, orderId } })
  if (!s || !jestReczna(s.adapterKey)) return { powod: 'Nie ma takiej przesyłki nadanej poza Kompletorem.' }
  if (s.state !== 'UTWORZONA') return { powod: 'Ta przesyłka jest już wycofana: odśwież kartę.' }
  const b = await bramkaRecznej(db, orderId, deps)
  if (!b || b.nieDotyczy) return { powod: 'Nie ma takiego zamówienia.' }
  if (b.powod) return { powod: b.powod === JUZ_WYSLANE ? 'Zamówienie jest już wysłane, a numer poszedł do klienta: popraw go w sklepie i napisz do klienta z karty.' : b.powod }
  const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { channel: true, carrier: true } })
  return { s, channel: o.channel, carrier: o.carrier }
}

const wspolna = (v: unknown): boolean => v === true || v === '1' || v === 'tak' || v === 'on'

/** „Wpisz numer nadania” z bloku „Przesyłka”: przesyłka ręczna bez zmiany statusu zamówienia. */
export async function wpiszNumerRecznie(db: Db, z: { orderId: string; numer: unknown; przewoznik: unknown; userId: string; wspolnaPaczka?: unknown }, deps: DepsNadania = {}): Promise<WynikRecznej> {
  const numer = numerNadania(z.numer)
  if (!numer) return { wynik: 'ODMOWA', powod: numer === null ? 'Wpisz numer nadania z etykiety paczki.' : ZLY_NUMER }
  const b = await bramkaRecznej(db, z.orderId, deps)
  if (!b || b.nieDotyczy) return { wynik: 'ODMOWA', powod: b ? 'To zamówienie nie ma przesyłki (odbiór osobisty albo bez wysyłki).' : 'Nie ma takiego zamówienia.' }
  if (b.powod) return { wynik: 'ODMOWA', powod: b.powod }
  const o = await db.order.findUniqueOrThrow({ where: { id: z.orderId }, select: { channel: true, carrier: true } })
  const p = await przewoznikRecznej(db, o, z.przewoznik)
  if ('powod' in p) return { wynik: 'ODMOWA', powod: p.powod }
  return runTx(db, (tx) => zapiszReczna(tx, { orderId: z.orderId, numer, carrier: p.carrier, userId: z.userId, now: deps.now?.(), wspolnaPaczka: wspolna(z.wspolnaPaczka) }))
}

/**
 * „Popraw numer”: stara przesyłka ręczna wycofana, nowa z poprawionym numerem albo przewoźnikiem, jedno zdarzenie
 * w historii. Ten sam numer z innym przewoźnikiem nie zamyka zapisu numeru do kanału, tylko podmienia w nim przewoźnika.
 */
export async function poprawNumerRecznie(db: Db, z: { orderId: string; shipmentId: string; numer: unknown; przewoznik: unknown; userId: string; wspolnaPaczka?: unknown }, deps: DepsNadania = {}): Promise<WynikRecznej> {
  const numer = numerNadania(z.numer)
  if (!numer) return { wynik: 'ODMOWA', powod: numer === null ? 'Wpisz poprawny numer nadania.' : ZLY_NUMER }
  const r = await recznaDoZmiany(db, z.orderId, z.shipmentId, deps)
  if ('powod' in r) return { wynik: 'ODMOWA', powod: r.powod }
  const p = await przewoznikRecznej(db, r, z.przewoznik)
  if ('powod' in p) return { wynik: 'ODMOWA', powod: p.powod }
  const carrier = p.carrier
  if (numer === r.s.trackingNumber && carrier === r.s.carrier) return { wynik: 'ZAPISANA', przesylka: r.s, istniala: true }
  const now = deps.now?.() ?? new Date()
  return runTx(db, async (tx) => {
    await advisoryLock(tx, kluczBlokadyPrzesylki(z.orderId))
    const w = await wycofajWTx(tx, r.s, now, numer !== r.s.trackingNumber)
    if (!w) return { wynik: 'ODMOWA', powod: 'Ta przesyłka zmieniła się w międzyczasie: odśwież kartę.' } as const
    const nowa = await zapiszReczna(tx, { orderId: z.orderId, numer, carrier, userId: z.userId, now, wspolnaPaczka: wspolna(z.wspolnaPaczka) })
    // odmowa albo pytanie o wspólną paczkę cofa też wycofanie: cała transakcja albo nic
    if (nowa.wynik !== 'ZAPISANA') throw new OdmowaRecznej(nowa)
    await tx.orderEvent.create({
      data: { orderId: z.orderId, kind: ZDARZENIE_RECZNEJ_POPRAWKA, actorId: `user:${z.userId}`, data: { przesylka: nowa.przesylka.id, poprzednia: r.s.id, poprzedniNumer: r.s.trackingNumber ?? '', nadanie: numer, przewoznik: carrier, ...(w.zamknieteZapisy ? { zamknieteZapisyNumeru: w.zamknieteZapisy } : {}) } },
    })
    return nowa
  }).catch((e: unknown) => {
    if (e instanceof OdmowaRecznej) return e.wynik
    throw e
  })
}

class OdmowaRecznej extends Error {
  constructor(readonly wynik: Exclude<WynikRecznej, { wynik: 'ZAPISANA' }>) {
    super(wynik.powod)
  }
}

/** „Wycofaj” (numer wpisany przez pomyłkę): przesyłka ręczna znika z bloku, numer nie idzie już do kanału. */
export async function wycofajReczna(db: Db, z: { orderId: string; shipmentId: string; userId: string }, deps: DepsNadania = {}): Promise<{ wynik: 'WYCOFANA' | 'ODMOWA'; komunikat: string }> {
  const r = await recznaDoZmiany(db, z.orderId, z.shipmentId, deps)
  if ('powod' in r) return { wynik: 'ODMOWA', komunikat: r.powod }
  const now = deps.now?.() ?? new Date()
  const ok = await runTx(db, async (tx) => {
    await advisoryLock(tx, kluczBlokadyPrzesylki(z.orderId))
    const w = await wycofajWTx(tx, r.s, now)
    if (!w) return false
    // pusty `nadanie` czyści numer zamówienia w API (jak anulowanie przesyłki), stary numer zostaje w historii
    await tx.orderEvent.create({
      data: { orderId: z.orderId, kind: ZDARZENIE_RECZNEJ_WYCOFANIE, actorId: `user:${z.userId}`, data: { przesylka: r.s.id, przewoznik: r.s.carrier, nadanie: '', wycofaneNadanie: r.s.trackingNumber ?? '', ...(w.zamknieteZapisy ? { zamknieteZapisyNumeru: w.zamknieteZapisy } : {}) } },
    })
    return true
  })
  return ok ? { wynik: 'WYCOFANA', komunikat: 'Numer wycofany. Możesz wpisać nowy albo utworzyć przesyłkę w Kompletorze.' } : { wynik: 'WYCOFANA', komunikat: 'Numer był już wycofany.' }
}

/**
 * Numer wpisany przy „Wysłane” przed przesyłkami ręcznymi (sam zapis w zdarzeniu WYSLANE): blok „Przesyłka” pokazuje go
 * zamiast starej nieudanej próby. Tylko gdy paczka nie ma aktywnej przesyłki i żadna przesyłka nie ma tego numeru.
 * Odczyt, bez zapisu (zgodność wstecz bez polecenia uzupełniania).
 */
export interface NumerZeZdarzenia {
  numer: string
  przewoznik: Carrier | null
  /** `user:<id>` ze zdarzenia. */
  actorId: string
  kiedy: Date
}

export async function numerZeZdarzeniaWyslane(db: Db, orderId: string): Promise<NumerZeZdarzenia | null> {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { packageNo: true } })
  if (!o) return null
  if (await db.shipment.findFirst({ where: { orderId, packageNo: o.packageNo, extraNo: 0, state: { in: [...AKTYWNE] } }, select: { id: true } })) return null
  const e = await db.orderEvent.findFirst({ where: { orderId, kind: 'WYSLANE' }, orderBy: { createdAt: 'desc' }, select: { data: true, actorId: true, createdAt: true } })
  const d = e?.data && typeof e.data === 'object' && !Array.isArray(e.data) ? (e.data as Record<string, unknown>) : null
  const numer = typeof d?.['nadanie'] === 'string' ? d['nadanie'].trim().slice(0, 60) : ''
  if (!e || !numer) return null
  if (await db.shipment.findFirst({ where: { orderId, trackingNumber: numer }, select: { id: true } })) return null
  const p = typeof d?.['przewoznikNadania'] === 'string' && d['przewoznikNadania'] in CARRIER_LABEL ? (d['przewoznikNadania'] as Carrier) : null
  return { numer, przewoznik: p, actorId: e.actorId, kiedy: e.createdAt }
}

/** Część bloku „Przesyłka” o paczce nadanej poza Kompletorem (karta i stanowisko). */
export interface StanRecznej {
  /**
   * Formularz „Wpisz numer nadania” oraz „Popraw numer” i „Wycofaj” przy przesyłce ręcznej; null = nie w tym statusie
   * (przed spakowaniem, po „Wysłane”) albo nie dotyczy (odbiór osobisty, bez wysyłki). `powod` = nieaktywny (tryb konta).
   */
  wpis: { powod: string | null; przewoznicy: { carrier: Carrier; nazwa: string }[]; domyslny: string; wymagaWyboru: boolean } | null
  /** Numer wpisany przy „Wysłane” przed przesyłkami ręcznymi (sam zapis w zdarzeniu); null = brak. */
  zeZdarzenia: { numer: string; przewoznik: string; link: string | null; kto: string | null; kiedy: Date } | null
}

export async function stanRecznej(db: Db, orderId: string, deps: DepsNadania = {}): Promise<StanRecznej> {
  const b = await bramkaRecznej(db, orderId, deps)
  const z = await numerZeZdarzeniaWyslane(db, orderId)
  let zeZdarzenia: StanRecznej['zeZdarzenia'] = null
  if (z) {
    const uid = z.actorId.startsWith('user:') ? z.actorId.slice(5) : null
    const kto = uid ? ((await nazwyOsobFirmy(db, [uid])).get(uid) ?? null) : null
    zeZdarzenia = { numer: z.numer, przewoznik: z.przewoznik ? nazwaPrzewoznikaRecznej(z.przewoznik) : 'przewoźnik nieznany', link: z.przewoznik ? linkSledzeniaDoMaila(z.przewoznik, z.numer) : null, kto, kiedy: z.kiedy }
  }
  return { wpis: b && b.wStatusie ? { powod: b.powod, przewoznicy: b.przewoznicy, domyslny: b.domyslny, wymagaWyboru: b.wymagaWyboru } : null, zeZdarzenia }
}
