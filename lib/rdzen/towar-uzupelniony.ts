// „Towar uzupełniony”: osoba wie, że brakujący towar już jest, i każe sprawdzić braki od nowa, bez czekania na następny
// automatyczny odczyt stanów. Trzy miejsca, jeden tor:
//   • karta zamówienia (to zamówienie): odczyt stanu jego brakujących produktów i zwykły przydział dostawy,
//   • lista Braki towaru, widok po produkcie (ten produkt): odczyt i zwykły przydział wszystkim czekającym zamówieniom,
//   • stanowisko pakowania (lib/stanowisko/towar-uzupelniony.ts): odczyt i to samo co „Jednak jest w paczce”.
// Odczyt: lustro wFirmy = odczyt na żądanie pod dzierżawą kolejki wFirmy z hamulcem (stan czytany przed chwilą nie jest
// czytany drugi raz, lib/rdzen/kolejka-wfirmy.ts); stan prowadzony w Kompletorze = bez odczytu, liczy się to, co już jest.
// Przydział: niezmienione `allocate`, więc starsze zamówienia czekające na ten sam produkt dostają towar pierwsze.
// Nic tu nie tworzy stanu: gdy źródło nadal pokazuje za mało, brak zostaje, a wynik mówi, ile brakuje wg źródła.
import type { OrderStatus, Prisma } from '@prisma/client'
import type { OdczytNaZadanie } from './kolejka-wfirmy'
import { porownajKolejke, allocate } from './przydzial'
import { type Db, DEFAULT_WAREHOUSE } from './stan'
import { BEFORE_PICKING } from './statusy'
import { type ZrodloStanu, zrodloStanu } from './zrodlo-stanu'

/** Rodzaj zdarzenia zamówienia: zlecenie i wynik sprawdzenia (`data.etap`). */
export const TOWAR_UZUPELNIONY = 'TOWAR_UZUPELNIONY'
/** Encja AuditLog z wynikiem sprawdzenia produktu z listy Braki towaru (entityId = productId). */
export const TOWAR_UZUPELNIONY_PRODUKT = 'TOWAR_UZUPELNIONY_PRODUKT'
/** Zadanie workera z odczytem wFirmy (wywołanie wFirmy nigdy w akcji serwera). */
export const TOWAR_UZUPELNIONY_JOB = 'zamowienie-towar-uzupelniony'
export const kluczZadaniaTowaru = (orderId: string) => `${TOWAR_UZUPELNIONY_JOB}:${orderId}`
export const kluczZadaniaStanowiska = (orderId: string) => `${TOWAR_UZUPELNIONY_JOB}:stanowisko:${orderId}`
export const kluczZadaniaProduktu = (productId: string) => `${TOWAR_UZUPELNIONY_JOB}:produkt:${productId}`
/**
 * Zlecenie bez wyniku dłużej niż tyle (worker padł albo kolejka stoi): przestajemy pokazywać „sprawdzam”. Tyle samo
 * odświeża się sama strona (4 próby zadania przy zajętej kolejce to ok. 3,5 min).
 */
export const ZLECENIE_WAZNE_MS = 5 * 60_000

const STANY_BRAKU = ['OPEN', 'SHIP_LATER'] as const

/** Wynik odczytu źródła stanów (lib/rdzen/kolejka-wfirmy.ts `odczytStanowNaZadanie`). */
export type OdczytZrodla = OdczytNaZadanie

export type RodzajWyniku = 'ZAMKNIETY' | 'CZESCIOWO' | 'BEZ_ZMIAN' | 'BEZ_BRAKOW' | 'PO_ZBIERANIU' | 'BLAD'

export interface PozycjaSprawdzenia {
  productId: string
  sku: string
  nazwa: string
  jednostka: 'SZT' | 'KG'
  /** brak tego zamówienia w jednostce bazowej (szt. albo g) przed i po sprawdzeniu */
  brakPrzed: number
  brakPo: number
  /** stan po sprawdzeniu: fizycznie i dostępne (fizycznie − zarezerwowane) */
  fizycznie: number
  dostepne: number
  /** stan w źródle z tego odczytu (null: źródło to Kompletor albo produkt nie wrócił w odczycie) */
  wgZrodla: number | null
  /** produkt bez powiązania ze źródłem, nieobecny w odpowiedzi źródła albo z błędem zapisu (`powod`) */
  nieOdczytano: boolean
  powod?: string
  /** inne zamówienia przed tym w kolejce przydziału tego produktu */
  przedWKolejce: number
  /** z nich: ile dostało towar w tym sprawdzeniu */
  dostaliInni: number
}

export interface WynikSprawdzenia {
  wynik: RodzajWyniku
  zrodlo: ZrodloStanu
  pozycje: PozycjaSprawdzenia[]
  /** karta zamówienia (domyślnie) albo stanowisko pakowania */
  miejsce?: 'KARTA' | 'STANOWISKO'
  /** komunikat błędu odczytu źródła (wynik BLAD) */
  komunikat?: string
  /** BLAD po zapisaniu części stanów (kolejna partia odczytu odmówiona) */
  zapisane?: number
  /** hamulec: stan wzięty z odczytu wFirmy sprzed chwili (ISO), bez ponownego pytania wFirmy */
  czytanoO?: string
  /** stanowisko: odmowy „Jednak jest w paczce” inne niż za mały stan (np. brak zgłoszony w tym oknie) */
  odmowy?: string[]
}

export class TowarUzupelnionyError extends Error {}
/** Kolejka wFirmy pracuje (dzierżawa zajęta): zadanie ponawia odczyt za chwilę. */
export class KolejkaZajetaError extends Error {}

/** Otwarte braki zamówienia (OPEN, SHIP_LATER) zsumowane per produkt, w kolejności productId (`linie` = tylko te pozycje). */
export async function brakiZamowienia(db: Db, orderId: string, linie?: string[]): Promise<Map<string, number>> {
  const rows = await db.shortage.groupBy({ by: ['productId'], where: { orderId, state: { in: [...STANY_BRAKU] }, ...(linie ? { orderLineId: { in: linie } } : {}) }, _sum: { qtyBase: true } })
  return new Map(rows.map((r) => [r.productId, r._sum.qtyBase ?? 0] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

/** Odczyt źródła przeliczony na to, czego potrzebują wyniki: stany wg źródła, nieodczytane z powodem, hamulec. */
export interface ZOdczytu {
  wgZrodla: Map<string, number>
  nieOdczytano: Map<string, string | null>
  czytanoO: Date | null
}

/**
 * Odczyt źródła dla listy produktów. `odczyt` = null: stan prowadzi Kompletor (bez odczytu). Odmowa źródła wraca jako
 * `{ blad }`; zajęta kolejka = `KolejkaZajetaError` (bez wpisu, wołający ponawia).
 */
export async function odczytajZrodlo(produkty: string[], odczyt: ((productIds: string[]) => Promise<OdczytZrodla>) | null | undefined): Promise<ZOdczytu | { blad: string; zapisane: number }> {
  const out: ZOdczytu = { wgZrodla: new Map(), nieOdczytano: new Map(), czytanoO: null }
  if (!odczyt) return out
  const r = await odczyt(produkty)
  if (!r.ok) {
    if (r.powod === 'ZAJETE') throw new KolejkaZajetaError(r.komunikat)
    return { blad: r.komunikat, zapisane: r.zapisane ?? 0 }
  }
  for (const o of r.odczytane) out.wgZrodla.set(o.productId, o.countBase)
  for (const id of r.nieznalezione) out.nieOdczytano.set(id, null)
  for (const b of r.bledy) out.nieOdczytano.set(b.productId, b.powod)
  out.czytanoO = r.czytanoO
  return out
}

/** Braki innych zamówień tego produktu w kolejce przydziału, które idą przed `orderId` (orderId → suma braku). */
async function przedWKolejce(db: Db, orderId: string, productId: string): Promise<Map<string, number>> {
  const rows = await db.shortage.findMany({
    where: { productId, state: { in: [...STANY_BRAKU] }, order: { status: { in: BEFORE_PICKING } } },
    select: { orderId: true, state: true, qtyBase: true, order: { select: { paymentState: true, createdAtChannel: true } } },
  })
  const klucz = (r: (typeof rows)[number]) => ({ state: r.state, paymentState: r.order.paymentState, createdAtChannel: r.order.createdAtChannel })
  const nasze = rows.filter((r) => r.orderId === orderId).sort((a, b) => porownajKolejke(klucz(a), klucz(b)))[0]
  const out = new Map<string, number>()
  if (!nasze) return out
  for (const r of rows) {
    if (r.orderId === orderId) continue
    // remis (ten sam priorytet i ta sama chwila) rozstrzyga sortowanie przydziału — liczymy go jako „przed”, ostrożnie
    if (porownajKolejke(klucz(r), klucz(nasze)) <= 0) out.set(r.orderId, (out.get(r.orderId) ?? 0) + r.qtyBase)
  }
  return out
}

export async function zapiszWynik(db: Db, orderId: string, actorId: string, w: WynikSprawdzenia): Promise<void> {
  const data = { etap: 'WYNIK', ...w } as unknown as Prisma.InputJsonValue
  await db.orderEvent.create({ data: { orderId, kind: TOWAR_UZUPELNIONY, actorId, data } })
}

/**
 * Sprawdzenie zamówienia po „Towar uzupełniony” na karcie. `odczyt` = odczyt źródła dla listy produktów (lustro
 * wFirmy); brak `odczyt` = stan prowadzi Kompletor (sam przydział). Odczyt odmówiony (limit, błąd) → wynik BLAD;
 * zajęta kolejka → `KolejkaZajetaError` (bez wpisu: wołający ponawia). Przydział tylko przed zbieraniem (Nowe, Do
 * realizacji), jak każdy przydział dostawy; później zostaje sam odczyt i podpowiedź w wyniku.
 */
export async function sprawdzBrakiZamowienia(
  db: Db,
  orderId: string,
  opts: { actorId: string; now?: Date; warehouseId?: string; zrodlo?: ZrodloStanu; odczyt?: ((productIds: string[]) => Promise<OdczytZrodla>) | null },
): Promise<WynikSprawdzenia> {
  const now = opts.now ?? new Date()
  const wh = opts.warehouseId ?? DEFAULT_WAREHOUSE
  const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true, status: true } })
  if (!order) throw new TowarUzupelnionyError('Nie ma takiego zamówienia.')
  const zrodlo = opts.zrodlo ?? (await zrodloStanu(db, wh))
  const przed = await brakiZamowienia(db, orderId)
  if (!przed.size) {
    const w: WynikSprawdzenia = { wynik: 'BEZ_BRAKOW', zrodlo, pozycje: [] }
    await zapiszWynik(db, orderId, opts.actorId, w)
    return w
  }
  const produkty = [...przed.keys()]
  const z = await odczytajZrodlo(produkty, opts.odczyt)
  if ('blad' in z) {
    const w: WynikSprawdzenia = { wynik: 'BLAD', zrodlo, pozycje: await pozycjeSprawdzenia(db, wh, przed, przed, null), komunikat: z.blad, ...(z.zapisane ? { zapisane: z.zapisane } : {}) }
    await zapiszWynik(db, orderId, opts.actorId, w)
    return w
  }
  const przedZbieraniem = BEFORE_PICKING.includes(order.status as OrderStatus)
  const inniPrzed = new Map<string, Map<string, number>>()
  const dostali = new Map<string, Set<string>>()
  if (przedZbieraniem) {
    for (const p of produkty) inniPrzed.set(p, await przedWKolejce(db, orderId, p))
    // ta sama kolejka co po dostawie: wszystkie czekające braki produktu, w kolejności przydziału
    for (const p of produkty) dostali.set(p, new Set((await allocate(db, p, { now, startedAt: now, warehouseId: wh })).orders))
  }
  const po = await brakiZamowienia(db, orderId)
  const lista = await pozycjeSprawdzenia(db, wh, przed, po, { z, inniPrzed, dostali })
  const sumaPo = lista.reduce((s, x) => s + x.brakPo, 0)
  // rodzaj wyniku z przydziału, nie z samej różnicy braków: brak zamknięty w międzyczasie decyzją biura (np. zwrot)
  // nie może dać „towar zarezerwowany”
  const dostaloTo = [...dostali.values()].some((s) => s.has(orderId))
  const wynik: RodzajWyniku = !przedZbieraniem ? 'PO_ZBIERANIU' : dostaloTo ? (sumaPo === 0 ? 'ZAMKNIETY' : 'CZESCIOWO') : sumaPo === 0 ? 'BEZ_BRAKOW' : 'BEZ_ZMIAN'
  const w: WynikSprawdzenia = { wynik, zrodlo, pozycje: lista, ...(z.czytanoO ? { czytanoO: z.czytanoO.toISOString() } : {}) }
  await zapiszWynik(db, orderId, opts.actorId, w)
  return w
}

/** Pozycje wyniku: brak przed i po, stan po, stan wg źródła i kolejka (`kontekst` = null przy błędzie odczytu). */
export async function pozycjeSprawdzenia(
  db: Db,
  wh: string,
  przed: Map<string, number>,
  po: Map<string, number>,
  kontekst: { z: ZOdczytu; inniPrzed?: Map<string, Map<string, number>>; dostali?: Map<string, Set<string>> } | null,
): Promise<PozycjaSprawdzenia[]> {
  const ids = [...przed.keys()]
  const [prod, stany] = await Promise.all([
    db.product.findMany({ where: { id: { in: ids } }, select: { id: true, sku: true, title: true, unit: true } }),
    db.stock.findMany({ where: { productId: { in: ids }, warehouseId: wh }, select: { productId: true, physical: true, reserved: true } }),
  ])
  return ids.map((id) => {
    const p = prod.find((x) => x.id === id)
    const s = stany.find((x) => x.productId === id)
    const ip = kontekst?.inniPrzed?.get(id) ?? new Map<string, number>()
    const d = kontekst?.dostali?.get(id) ?? new Set<string>()
    const nie = kontekst?.z.nieOdczytano
    const powod = nie?.get(id)
    return {
      productId: id,
      sku: p?.sku ?? '',
      nazwa: (p?.title ?? '').slice(0, 200),
      jednostka: p?.unit ?? 'SZT',
      brakPrzed: przed.get(id) ?? 0,
      brakPo: po.get(id) ?? 0,
      fizycznie: s?.physical ?? 0,
      dostepne: s ? s.physical - s.reserved : 0,
      wgZrodla: kontekst?.z.wgZrodla.get(id) ?? null,
      nieOdczytano: !!nie?.has(id),
      ...(powod ? { powod } : {}),
      przedWKolejce: ip.size,
      // zamówienia przed tym w kolejce, które dostały towar w tym przydziale (z wyniku `allocate`)
      dostaliInni: [...ip.keys()].filter((o) => d.has(o)).length,
    }
  })
}

// ─── produkt z listy Braki towaru ─────────────────────────────────────────────────────────────────────────────

export type RodzajWynikuProduktu = 'PRZYDZIELONO' | 'BEZ_ZMIAN' | 'BEZ_BRAKOW' | 'BLAD'

export interface WynikProduktu {
  wynik: RodzajWynikuProduktu
  zrodlo: ZrodloStanu
  productId: string
  sku: string
  nazwa: string
  jednostka: 'SZT' | 'KG'
  /** zamówienia przed zbieraniem, które czekały na ten produkt przed sprawdzeniem */
  czekalo: number
  /** z nich: ile dostało towar w tym sprawdzeniu, ile dalej czeka i ile brakuje im razem wg źródła */
  dostalo: number
  czeka: number
  brakuje: number
  /** zamówienia z brakiem w zbieraniu albo dalej (tam przydział nie działa: „Jednak jest w paczce” na stanowisku) */
  poZbieraniu: number
  fizycznie: number
  dostepne: number
  wgZrodla: number | null
  nieOdczytano: boolean
  powod?: string
  czytanoO?: string
  komunikat?: string
  zapisane?: number
}

/** Zamówienia z brakiem produktu: przed zbieraniem (kolejka przydziału, orderId → suma braku) i liczba dalej w realizacji. */
async function czekajaceNaProdukt(db: Db, productId: string): Promise<{ kolejka: Map<string, number>; poZbieraniu: number }> {
  const rows = await db.shortage.findMany({ where: { productId, state: { in: [...STANY_BRAKU] }, order: { status: { not: 'ANULOWANE' } } }, select: { orderId: true, qtyBase: true, state: true, order: { select: { status: true } } } })
  const kolejka = new Map<string, number>()
  const dalej = new Set<string>()
  for (const r of rows) {
    if (BEFORE_PICKING.includes(r.order.status)) kolejka.set(r.orderId, (kolejka.get(r.orderId) ?? 0) + r.qtyBase)
    else if (r.state === 'OPEN') dalej.add(r.orderId)
  }
  return { kolejka, poZbieraniu: dalej.size }
}

/**
 * „Towar uzupełniony” przy produkcie na liście Braki towaru: odczyt stanu tego produktu ze źródła (jak `sprawdzBrakiZamowienia`)
 * i zwykły przydział wszystkim czekającym zamówieniom w kolejności kolejki. Wynik w AuditLog (`TOWAR_UZUPELNIONY_PRODUKT`),
 * zamówienia, które dostały towar, mają w historii zwykły wpis przydziału dostawy.
 */
export async function sprawdzProdukt(
  db: Db,
  productId: string,
  opts: { actorId: string; now?: Date; warehouseId?: string; zrodlo?: ZrodloStanu; odczyt?: ((productIds: string[]) => Promise<OdczytZrodla>) | null },
): Promise<WynikProduktu> {
  const now = opts.now ?? new Date()
  const wh = opts.warehouseId ?? DEFAULT_WAREHOUSE
  const p = await db.product.findUnique({ where: { id: productId }, select: { id: true, sku: true, title: true, unit: true } })
  if (!p) throw new TowarUzupelnionyError('Nie ma takiego produktu.')
  const zrodlo = opts.zrodlo ?? (await zrodloStanu(db, wh))
  const przed = await czekajaceNaProdukt(db, productId)
  const baza = { zrodlo, productId, sku: p.sku, nazwa: p.title.slice(0, 200), jednostka: p.unit, czekalo: przed.kolejka.size, poZbieraniu: przed.poZbieraniu }
  const stan = async () => {
    const s = await db.stock.findUnique({ where: { productId_warehouseId: { productId, warehouseId: wh } }, select: { physical: true, reserved: true } })
    return { fizycznie: s?.physical ?? 0, dostepne: s ? s.physical - s.reserved : 0 }
  }
  let w: WynikProduktu
  if (!przed.kolejka.size && !przed.poZbieraniu) {
    w = { ...baza, wynik: 'BEZ_BRAKOW', dostalo: 0, czeka: 0, brakuje: 0, ...(await stan()), wgZrodla: null, nieOdczytano: false }
  } else {
    const z = await odczytajZrodlo([productId], opts.odczyt)
    if ('blad' in z) {
      const suma = [...przed.kolejka.values()].reduce((a, b) => a + b, 0)
      w = { ...baza, wynik: 'BLAD', dostalo: 0, czeka: przed.kolejka.size, brakuje: suma, ...(await stan()), wgZrodla: null, nieOdczytano: false, komunikat: z.blad, ...(z.zapisane ? { zapisane: z.zapisane } : {}) }
    } else {
      const r = przed.kolejka.size ? await allocate(db, productId, { now, startedAt: now, warehouseId: wh }) : { orders: [] as string[] }
      const po = await czekajaceNaProdukt(db, productId)
      const suma = [...po.kolejka.values()].reduce((a, b) => a + b, 0)
      const s = await stan()
      const powod = z.nieOdczytano.get(productId)
      w = {
        ...baza,
        wynik: r.orders.length ? 'PRZYDZIELONO' : 'BEZ_ZMIAN',
        dostalo: r.orders.length,
        czeka: po.kolejka.size,
        // czekającym brakuje tyle, ile nie pokrywa to, co jeszcze dostępne (zwykle 0 dostępnych po przydziale)
        brakuje: Math.max(0, suma - Math.max(0, s.dostepne)),
        ...s,
        wgZrodla: z.wgZrodla.get(productId) ?? null,
        nieOdczytano: z.nieOdczytano.has(productId),
        ...(powod ? { powod } : {}),
        ...(z.czytanoO ? { czytanoO: z.czytanoO.toISOString() } : {}),
      }
    }
  }
  await db.auditLog.create({ data: { entity: TOWAR_UZUPELNIONY_PRODUKT, entityId: productId, actorId: opts.actorId, after: { etap: 'WYNIK', ...w } as unknown as Prisma.InputJsonValue } })
  return w
}

// ─── opis dla ludzi (historia zamówienia, ramka braków na karcie, stanowisko, lista Braki) ──────────────────────

const odmianaZamowien = (n: number) => (n === 1 ? 'zamówienie' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'zamówienia' : 'zamówień')
const ilosc = (n: number, j: 'SZT' | 'KG') => (j === 'KG' ? `${n.toLocaleString('pl-PL')} g` : `${n.toLocaleString('pl-PL')} szt.`)
const godzinaSek = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const zdanieHamulca = (iso: string) =>
  `Stan z wFirmy odczytany o ${godzinaSek(iso)}, mniej niż minutę temu, więc system nie pytał wFirmy drugi raz. Jeśli towar przyjęto w wFirmie później, kliknij ponownie za minutę.`

/** Etap zlecenia z danych zdarzenia (stare albo obce dane = null). */
export function etapZdarzenia(data: unknown): 'ZLECONE' | 'WYNIK' | null {
  const e = data && typeof data === 'object' ? (data as Record<string, unknown>)['etap'] : null
  return e === 'ZLECONE' || e === 'WYNIK' ? e : null
}

/** Jedno zdanie do historii zamówienia. */
export function opisTowaruUzupelnionego(data: unknown): string {
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  const gdzie = d['miejsce'] === 'STANOWISKO' ? ' (stanowisko pakowania)' : ''
  if (etapZdarzenia(d) === 'ZLECONE') return `„Towar uzupełniony”${gdzie}: zlecone sprawdzenie stanu brakujących produktów w wFirmie`
  return `„Towar uzupełniony”${gdzie}: ${wnioskiTowaru(d).join(' ')}`
}

/** Zdania wyniku: co wyszło i co zrobić (karta, stanowisko i historia; bez danych klienta). */
export function wnioskiTowaru(data: unknown): string[] {
  const d = data && typeof data === 'object' ? (data as Partial<WynikSprawdzenia>) : {}
  const lista = Array.isArray(d.pozycje) ? (d.pozycje as PozycjaSprawdzenia[]).slice(0, 20) : []
  const zWfirmy = d.zrodlo === 'WFIRMA'
  const stanowisko = d.miejsce === 'STANOWISKO'
  const zrodlo = zWfirmy ? 'w wFirmie' : 'w Kompletorze'
  const out: string[] = []
  switch (d.wynik) {
    case 'BEZ_BRAKOW':
      return ['zamówienie nie ma już otwartych braków.']
    case 'BLAD':
      return [`nie udało się sprawdzić stanu${d.zapisane ? '' : ', nic nie zmieniono'}. ${d.komunikat ?? ''}`.trim()]
    case 'ZAMKNIETY':
      out.push(stanowisko ? 'towar dołożony do paczki: zbierz pełną ilość.' : 'braki zamknięte, towar zarezerwowany; zamówienie wraca do zwykłej realizacji.')
      break
    case 'CZESCIOWO':
      out.push(stanowisko ? 'część towaru dołożona do paczki: zbierz ją; reszta dalej nie pakuj.' : 'część braków zamknięta, reszta dalej czeka na towar.')
      break
    case 'PO_ZBIERANIU':
      out.push(`stan odświeżony, ale zamówienie jest już w zbieraniu albo dalej, więc system sam nie dokłada towaru: jeśli towar jest na stanie, użyj „Towar uzupełniony” albo „Jednak jest w paczce” na stanowisku albo „Wyszedł komplet”.`)
      break
    default:
      out.push(stanowisko ? 'nic nie dołożone: stan nadal nie wystarcza.' : 'brak bez zmian.')
  }
  for (const p of lista) {
    if (p.brakPo <= 0) continue
    const nazwa = `${p.nazwa || p.sku}${p.sku ? ` (SKU ${p.sku})` : ''}`
    if (p.nieOdczytano && zWfirmy) {
      out.push(
        p.powod
          ? `${nazwa}: stanu nie odczytano (${p.powod}), brakuje ${ilosc(p.brakPo, p.jednostka)}.`
          : `${nazwa}: produktu nie ma w odczycie z wFirmy (brak powiązania z towarem wFirmy albo towar w innym magazynie), brakuje ${ilosc(p.brakPo, p.jednostka)}.`,
      )
      continue
    }
    const stan = p.wgZrodla !== null ? `${zrodlo} jest ${ilosc(p.wgZrodla, p.jednostka)}` : `na stanie ${ilosc(p.fizycznie, p.jednostka)}`
    const dostepne = `, dostępne po rezerwacjach ${ilosc(Math.max(0, p.dostepne), p.jednostka)}`
    let zdanie = `${nazwa}: brakuje ${ilosc(p.brakPo, p.jednostka)}; ${stan}${dostepne}.`
    if (p.dostaliInni > 0) zdanie += ` Towar dostały najpierw starsze zamówienia z kolejki (${p.dostaliInni}).`
    else if (p.przedWKolejce > 0) zdanie += ` Przed tym zamówieniem czeka na ten produkt ${p.przedWKolejce} ${odmianaZamowien(p.przedWKolejce)}.`
    if (d.wynik !== 'PO_ZBIERANIU') zdanie += zWfirmy ? ' Jeśli towar jest w magazynie, przyjmij go dokumentem w wFirmie (PZ albo produkcja) i kliknij jeszcze raz.' : ' Jeśli towar jest w magazynie, popraw stan korektą w karcie produktu i kliknij jeszcze raz.'
    out.push(zdanie)
  }
  for (const o of (Array.isArray(d.odmowy) ? d.odmowy : []).slice(0, 5)) out.push(String(o).slice(0, 300))
  if (typeof d.czytanoO === 'string') out.push(zdanieHamulca(d.czytanoO))
  return out.map(bezPodwojnejKropki)
}

/** „0 szt..” → „0 szt.” (skrót na końcu zdania) */
const bezPodwojnejKropki = (z: string) => z.replace(/szt\.\./g, 'szt.')

/** Zdania wyniku sprawdzenia produktu (lista Braki towaru). */
export function wnioskiProduktu(data: unknown): string[] {
  const d = data && typeof data === 'object' ? (data as Partial<WynikProduktu>) : {}
  const j = d.jednostka === 'KG' ? 'KG' : 'SZT'
  const zWfirmy = d.zrodlo === 'WFIRMA'
  const out: string[] = []
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0)
  switch (d.wynik) {
    case 'BEZ_BRAKOW':
      return ['Żadne otwarte zamówienie nie czeka już na ten produkt.']
    case 'BLAD':
      return [`Nie udało się sprawdzić stanu${d.zapisane ? '' : ', nic nie zmieniono'}. ${d.komunikat ?? ''}`.trim()]
  }
  // same zamówienia w zbieraniu i dalej (przed zbieraniem nikt nie czeka): od razu zdanie o stanowisku, bez „nadal czeka 0”
  if (n(d.dostalo) > 0) out.push(`Towar dostało ${n(d.dostalo)} ${odmianaZamowien(n(d.dostalo))}, nadal czeka ${n(d.czeka)}.`)
  else if (n(d.czeka) > 0 || n(d.poZbieraniu) === 0) out.push(`Żadne zamówienie nie dostało towaru, nadal czeka ${n(d.czeka)}.`)
  if (d.nieOdczytano && zWfirmy) out.push(d.powod ? `Stanu nie odczytano: ${d.powod}.` : 'Produktu nie ma w odczycie z wFirmy (brak powiązania z towarem wFirmy albo towar w innym magazynie).')
  else if (n(d.czeka) > 0) {
    const stan = d.wgZrodla !== null && d.wgZrodla !== undefined ? `${zWfirmy ? 'w wFirmie' : 'w Kompletorze'} jest ${ilosc(n(d.wgZrodla), j)}` : `na stanie ${ilosc(n(d.fizycznie), j)}`
    out.push(`Brakuje ${ilosc(n(d.brakuje), j)} wg ${zWfirmy ? 'wFirmy' : 'Kompletora'} (${stan}, dostępne po rezerwacjach ${ilosc(Math.max(0, n(d.dostepne)), j)}).`)
    out.push(zWfirmy ? 'Jeśli towar jest w magazynie, przyjmij go dokumentem w wFirmie (PZ albo produkcja) i kliknij jeszcze raz.' : 'Jeśli towar jest w magazynie, popraw stan korektą w karcie produktu i kliknij jeszcze raz.')
  }
  if (n(d.poZbieraniu) > 0) out.push(`${n(d.poZbieraniu)} ${odmianaZamowien(n(d.poZbieraniu))} z tym brakiem jest już w zbieraniu albo dalej: tam towar dokłada „Towar uzupełniony” albo „Jednak jest w paczce” na stanowisku pakowania.`)
  if (typeof d.czytanoO === 'string') out.push(zdanieHamulca(d.czytanoO))
  return out.map(bezPodwojnejKropki)
}

/**
 * Jedno zdanie wyniku sprawdzenia produktu do banera nad listą Braki (szczegóły stoją w wierszu produktu) i ton banera:
 * zielony tylko wtedy, gdy co najmniej jedno zamówienie dostało towar.
 */
export function krotkoProduktu(data: unknown): { tekst: string; ton: 'sukces' | 'ostrzezenie' | 'info' | 'blad' } {
  const d = data && typeof data === 'object' ? (data as Partial<WynikProduktu>) : {}
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0)
  if (d.wynik === 'BEZ_BRAKOW') return { tekst: 'żadne otwarte zamówienie nie czeka już na ten produkt.', ton: 'info' }
  if (d.wynik === 'BLAD') return { tekst: 'nie udało się sprawdzić stanu, szczegóły przy produkcie na liście.', ton: 'blad' }
  if (n(d.dostalo) > 0) return { tekst: `towar dostało ${n(d.dostalo)} ${odmianaZamowien(n(d.dostalo))}, nadal czeka ${n(d.czeka)}.`, ton: 'sukces' }
  return { tekst: 'żadne zamówienie nie dostało towaru, szczegóły przy produkcie na liście.', ton: 'ostrzezenie' }
}
