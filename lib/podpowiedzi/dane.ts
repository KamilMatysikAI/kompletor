// dane dla silnika podpowiedzi (lib/podpowiedzi/silnik.ts) z bazy firmy (klient firmy z sesji albo klucza
// API, RLS). Sprzedaż wyłącznie przez porownanieSprzedazy (lib/api/raporty-sprzedaz.ts; archiwum czyta tylko on), więc
// liczby podpowiedzi są tymi samymi liczbami co ekran Raporty dla tych samych dat, z jednym wyjątkiem: podpowiedzi liczą
// popyt (`popyt: true`), więc braki po spakowaniu nie zmniejszają ilości (Raporty je odejmują). Dni ze sprzedażą produktu w oknie
// bieżącym (do dni bez towaru) daje dniSprzedazyProduktow z tego samego modułu, tą samą definicją sprzedaży.
//
// Wywołania porównania (A = zakres z listą produktów, B = porównanie):
//  1. A = 28 dni rok temu, B = 28 dni do wczoraj: produkty sprzedawane rok temu, także te, których teraz nie ma
//     w sprzedaży (lista produktów raportu pochodzi z zakresu A);
//  2. A = nadchodzące 14 dni rok temu, B = 14 dni przed nimi rok temu: kandydaci na szczyt;
//  3. zawsze: A = 28 dni do wczoraj bez porównania: sprzedaż teraz każdego produktu, także nowego (sumy kategorii)
//     i sprzedanych zestawów (zużycie składników).
// Początek danych kont (WierszKonta.porownanie.daneOd) ocenia okno rok temu: konto z danymi od późniejszego dnia =
// porównanie niepełne, całe okno przed danymi = brak sygnałów. Dla szczytu liczy się początek 14 dni przed szczytem.
import type { PrismaClient } from '@prisma/client'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { organizationIdOf } from '@/lib/db'
import { dniSprzedazyProduktow, porownanieSprzedazy, SPRZEDAZ_MAKS_PRODUKTOW, type RaportSprzedazy } from '@/lib/api/raporty-sprzedaz'
import { addDays, fromWarsaw, toWarsaw, type IsoDay } from '@/lib/rdzen/kalendarz'
import { dopasujOkno, przesun } from './kalendarz'
import { dniStanu, type RuchDnia } from './stan-dni'
import { PROGI_DOMYSLNE, uwagiOgolne, wyliczPodpowiedzi, type Okno, type Podpowiedz, type ProduktWejscie, type ProgiPodpowiedzi, type Sprzedaz, type WejsciePodpowiedzi, type ZnacznikiOkna } from './silnik'

export const DNI_OKNA = 28
export const DNI_SZCZYTU = 14

export interface OknaPodpowiedzi {
  dzien: IsoDay
  teraz: Okno
  rokTemu: Okno
  szczyt: Okno
  szczytRokTemu: Okno
  przedSzczytemRokTemu: Okno
  kalendarzTeraz: ReturnType<typeof dopasujOkno>
  kalendarzSzczytu: ReturnType<typeof dopasujOkno>
}

/** Okna dla dnia `now` (czas polski): wczoraj jako ostatni pełny dzień. Czysta, testowana. */
export function oknaPodpowiedzi(now: Date): OknaPodpowiedzi {
  const dzien = addDays(toWarsaw(now).day, -1)
  const teraz = { od: addDays(dzien, -(DNI_OKNA - 1)), do: dzien }
  const kalendarzTeraz = dopasujOkno(teraz.od, teraz.do)
  const szczyt = { od: addDays(dzien, 1), do: addDays(dzien, DNI_SZCZYTU) }
  const kalendarzSzczytu = dopasujOkno(szczyt.od, szczyt.do)
  return {
    dzien,
    teraz,
    rokTemu: { od: kalendarzTeraz.od, do: kalendarzTeraz.do },
    szczyt,
    szczytRokTemu: { od: kalendarzSzczytu.od, do: kalendarzSzczytu.do },
    przedSzczytemRokTemu: przesun(addDays(dzien, -(DNI_SZCZYTU - 1)), dzien, kalendarzSzczytu.przesuniecie),
    kalendarzTeraz,
    kalendarzSzczytu,
  }
}

const ZERO: Sprzedaz = { ilosc: 0, brutto: 0, zamowien: 0 }

/**
 * Znaczniki okna rok temu z wyniku porównania. `poczatek` = najwcześniejszy dzień, którego dane są potrzebne do sygnału
 * (dla szczytu: początek 14 dni przed szczytem rok temu), `koniec` = dzień, po którym dane już nic nie dają
 * (dla szczytu: koniec okna „przed szczytem”; początek danych po nim = brak sygnału szczytu).
 */
function znacznikiOkna(r: RaportSprzedazy, zakres: { poczatek: IsoDay; koniec: IsoDay }, kal: { przyblizony: boolean; uwaga: string | null; przesuniecie: number }, kanalOdtworzony: boolean): ZnacznikiOkna & { najwczesniej: IsoDay | null } {
  const konta = r.konta.filter((k) => k.porownanie !== null)
  const starty = konta.map((k) => k.porownanie!.daneOd).filter((d): d is IsoDay => d !== null)
  return {
    kontaNiepelne: konta.filter((k) => k.porownanie!.daneOd !== null && k.porownanie!.daneOd > zakres.poczatek).map((k) => k.nazwa),
    bezDanych: starty.length === 0 || starty.every((d) => d > zakres.koniec),
    kalendarzPrzyblizony: kal.przyblizony,
    kalendarzUwaga: kal.uwaga,
    przesuniecie: kal.przesuniecie,
    kanalOdtworzony,
    najwczesniej: starty.length ? starty.reduce((a, b) => (b < a ? b : a)) : null,
  }
}

export interface WynikPodpowiedzi {
  stanNa: string
  okna: Omit<OknaPodpowiedzi, 'kalendarzTeraz' | 'kalendarzSzczytu'>
  kotwice: { teraz: string[]; szczyt: string[]; rokTemu: string[]; szczytRokTemu: string[] }
  /** zdania wspólne dla wszystkich podpowiedzi (silnik.ts `uwagiOgolne`) */
  uwagi: string[]
  podpowiedzi: Podpowiedz[]
  /** wejście silnika (do testów zgodności i diagnozy; API go nie zwraca) */
  wejscie: WejsciePodpowiedzi
}

// Pamięć procesu. Wynik zależy od firmy, konta, dnia polskiego i bieżącego stanu; stan może się zmienić
// w trakcie TTL, więc odpowiedź niesie `stanNa`. Klucz zawsze z firmy klienta (`organizationIdOf`, sesja albo klucz API),
// klient bez firmy omija pamięć. Ukrycia („Nie pokazuj”) nakłada wywołujący poza pamięcią (lib/api/podpowiedzi.ts).
// Wzorzec: pamięć granic archiwum w lib/api/raporty-sprzedaz.ts. W testach (VITEST) pamięć wyłączona, chyba że test
// włączy ją `pamiecPodpowiedziWTestach(true)`.
export const PODPOWIEDZI_PAMIEC_TTL_MS = 30 * 60_000
const PAMIEC_MAKS = 500
const pamiecWynikow = new Map<string, { at: number; wynik: WynikPodpowiedzi }>()
/** pierwszy ruch magazynowy firmy: dziennik tylko dopisywany, więc raz znaleziony się nie zmienia */
const pierwszyRuchFirmy = new Map<string, IsoDay>()
let pamiecWTestach = false

/** Tylko testy: włącza albo wyłącza pamięć i ją czyści. */
export function pamiecPodpowiedziWTestach(wlaczona: boolean): void {
  pamiecWTestach = wlaczona
  pamiecWynikow.clear()
  pierwszyRuchFirmy.clear()
}

function firmaKlienta(db: PrismaClient): string | null {
  if (process.env.VITEST === 'true' && !pamiecWTestach) return null
  try {
    return organizationIdOf(db)
  } catch {
    return null
  }
}

function zapamietaj<V>(m: Map<string, V>, k: string, v: V): void {
  if (!m.has(k) && m.size >= PAMIEC_MAKS) m.delete(m.keys().next().value!)
  m.set(k, v)
}

async function pierwszyRuch(db: PrismaClient, firma: string | null): Promise<IsoDay | null> {
  const znany = firma ? pierwszyRuchFirmy.get(firma) : undefined
  if (znany) return znany
  const r = await db.stockMovement.findFirst({ orderBy: { createdAt: 'asc' }, select: { createdAt: true } })
  const dzien = r ? toWarsaw(r.createdAt).day : null
  if (firma && dzien) zapamietaj(pierwszyRuchFirmy, firma, dzien)
  return dzien
}

/** Pierwszy ruch stanu każdego produktu (dzień polski), z całej historii: od niego stan produktu jest znany. */
async function pierwszeRuchyProduktow(db: PrismaClient, ids: string[]): Promise<Map<string, IsoDay>> {
  if (!ids.length) return new Map()
  const rows = await db.stockMovement.groupBy({ by: ['productId'], where: { productId: { in: ids } }, _min: { createdAt: true } })
  return new Map(rows.flatMap((r) => (r._min.createdAt ? [[r.productId, toWarsaw(r._min.createdAt).day] as const] : [])))
}

/** Suma ruchów stanu na (produkt, dzień polski) od `od`: najwyżej tyle wierszy na produkt, ile dni. */
async function ruchyDzienne(db: PrismaClient, ids: string[], od: Date): Promise<Map<string, RuchDnia[]>> {
  const out = new Map<string, RuchDnia[]>()
  if (!ids.length) return out
  const rows = await db.$queryRaw<{ productId: string; dzien: string; delta: number }[]>`
    SELECT m."productId" AS "productId",
           to_char((m."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Warsaw', 'YYYY-MM-DD') AS dzien,
           SUM(m."deltaPhysical")::int AS delta
    FROM "StockMovement" m
    WHERE m."productId" = ANY(${ids}::text[]) AND m."createdAt" >= ${od}
    GROUP BY 1, 2`
  for (const r of rows) {
    const lista = out.get(r.productId)
    if (lista) lista.push({ dzien: r.dzien, delta: Number(r.delta) })
    else out.set(r.productId, [{ dzien: r.dzien, delta: Number(r.delta) }])
  }
  return out
}

/**
 * Podpowiedzi sprzedażowe firmy klienta `db` (RLS). `konto` = klucz konta kanału albo null (wszystkie).
 * `pamiec: true` (API, MCP, panel) = wynik z pamięci procesu, jeśli świeży (PODPOWIEDZI_PAMIEC_TTL_MS).
 */
export async function podpowiedziSprzedazowe(db: PrismaClient, opts: { now?: Date; konto?: string | null; progi?: ProgiPodpowiedzi; pamiec?: boolean } = {}): Promise<WynikPodpowiedzi> {
  const now = opts.now ?? new Date()
  const konto = opts.konto ?? null
  const firma = firmaKlienta(db)
  const klucz = opts.pamiec && !opts.progi && firma ? `${firma}|${konto ?? ''}|${addDays(toWarsaw(now).day, -1)}` : null
  if (klucz) {
    const z = pamiecWynikow.get(klucz)
    if (z && now.getTime() - z.at >= 0 && now.getTime() - z.at < PODPOWIEDZI_PAMIEC_TTL_MS) return z.wynik
  }
  const wynik = await policz(db, now, konto, firma, opts.progi ?? PROGI_DOMYSLNE)
  if (klucz) zapamietaj(pamiecWynikow, klucz, { at: now.getTime(), wynik })
  return wynik
}

async function policz(db: PrismaClient, now: Date, konto: string | null, firma: string | null, progi: ProgiPodpowiedzi): Promise<WynikPodpowiedzi> {
  const o = oknaPodpowiedzi(now)
  // popyt: zamówione ilości, bez odejmowania braków po spakowaniu (brak towaru to nadal chęć zakupu)
  const bazowe = { grupuj: 'dzien' as const, konto, produktow: SPRZEDAZ_MAKS_PRODUKTOW, popyt: true }

  const [r1, r2, r3] = await Promise.all([
    porownanieSprzedazy(db, { ...bazowe, od: o.rokTemu.od, do: o.rokTemu.do, porownanie: { ...o.teraz, tryb: 'wlasny' } }, now),
    porownanieSprzedazy(db, { ...bazowe, od: o.szczytRokTemu.od, do: o.szczytRokTemu.do, porownanie: { ...o.przedSzczytemRokTemu, tryb: 'wlasny' } }, now),
    // okno bieżące zawsze: produkty bez sprzedaży rok temu (nowe) też liczą się do kategorii i zestawów
    porownanieSprzedazy(db, { ...bazowe, od: o.teraz.od, do: o.teraz.do, porownanie: null }, now),
  ])
  const zSku = (r: RaportSprzedazy) => new Map(r.produkty.filter((p) => p.sku !== null).map((p) => [p.sku!, p]))
  const p1 = zSku(r1)
  const p2 = zSku(r2)
  const p3 = zSku(r3)

  const skus = [...new Set([...p1.keys(), ...p2.keys(), ...p3.keys()])]
  const produkty = skus.length
    ? await db.product.findMany({
        where: { sku: { in: skus } },
        select: {
          id: true,
          sku: true,
          kind: true,
          active: true,
          unit: true,
          title: true,
          category: { select: { id: true, name: true } },
          bundleComponents: { select: { componentId: true, qtyBase: true } },
          usedInBundles: { where: { bundle: { active: true } }, select: { bundleId: true } },
        },
      })
    : []
  const idsStanu = [...new Set(produkty.flatMap((p) => (p.kind === 'BUNDLE' ? p.bundleComponents.map((c) => c.componentId) : p.kind === 'STOCKED' ? [p.id] : [])))]
  // dni ze sprzedażą: produkty na stanie i zestawy (zestaw ma dni bez towaru ze składników, ale własną sprzedaż)
  const idsSprzedazy = produkty.filter((p) => p.kind !== 'DIGITAL').map((p) => p.id)
  const [stany, ruchyProduktu, historiaOd, pierwszeRuchy, dniSprzedazy] = await Promise.all([
    idsStanu.length ? db.stock.groupBy({ by: ['productId'], where: { productId: { in: idsStanu }, warehouseId: DEFAULT_WAREHOUSE }, _sum: { physical: true, reserved: true } }) : Promise.resolve([]),
    ruchyDzienne(db, idsStanu, fromWarsaw(o.teraz.od, 0)),
    pierwszyRuch(db, firma),
    pierwszeRuchyProduktow(db, idsStanu),
    dniSprzedazyProduktow(db, idsSprzedazy, o.teraz.od, o.teraz.do),
  ])
  const stan = new Map(stany.map((s) => [s.productId, { fizyczny: s._sum.physical ?? 0, dostepny: Math.max(0, (s._sum.physical ?? 0) - (s._sum.reserved ?? 0)) }]))
  const dniTeraz: IsoDay[] = Array.from({ length: DNI_OKNA }, (_, i) => addDays(o.teraz.od, i))

  // zużycie składników przez zestawy sprzedane w oknie bieżącym (jednostka bazowa składnika)
  const wZestawach = new Map<string, number>()
  for (const p of produkty) {
    if (p.kind !== 'BUNDLE') continue
    const sprzedane = p3.get(p.sku)?.ilosc ?? 0
    if (sprzedane <= 0) continue
    for (const c of p.bundleComponents) wZestawach.set(c.componentId, (wZestawach.get(c.componentId) ?? 0) + sprzedane * c.qtyBase)
  }

  const wejProdukty: ProduktWejscie[] = []
  for (const p of produkty) {
    const a = p1.get(p.sku)
    const b = p2.get(p.sku)
    const c = p3.get(p.sku)
    const teraz: Sprzedaz = c ? { ilosc: c.ilosc, brutto: c.brutto, zamowien: c.zamowien } : a?.porownanie ? { ilosc: a.porownanie.ilosc, brutto: a.porownanie.brutto, zamowien: a.porownanie.zamowien } : ZERO
    const skladniki =
      p.kind === 'STOCKED'
        ? [{ id: p.id, ilosc: 1 }]
        : p.kind === 'BUNDLE'
          ? p.bundleComponents.map((c) => ({ id: c.componentId, ilosc: c.qtyBase }))
          : []
    const dni = dniStanu(
      dniTeraz,
      // stan składnika znany od jego pierwszego ruchu (import stanu); bez ruchów i bez wiersza stanu = nieznany
      skladniki.map((s) => ({
        ilosc: s.ilosc,
        stanTeraz: stan.get(s.id)?.fizyczny ?? 0,
        ruchy: ruchyProduktu.get(s.id) ?? [],
        historiaOd: pierwszeRuchy.get(s.id) ?? (stan.has(s.id) ? undefined : null),
      })),
      historiaOd,
      // dzień ze sprzedażą produktu (zestawu: samego zestawu, składnika: także w zestawach) nie jest dniem bez towaru
      dniSprzedazy.get(p.id),
    )
    const dostepny =
      p.kind === 'DIGITAL' ? null : skladniki.length ? Math.min(...skladniki.map((s) => Math.floor((stan.get(s.id)?.dostepny ?? 0) / Math.max(1, s.ilosc)))) : 0
    wejProdukty.push({
      sku: p.sku,
      nazwa: p.title,
      jednostka: p.unit,
      rodzaj: p.kind,
      aktywny: p.active,
      kategoria: p.category ? { id: p.category.id, nazwa: p.category.name } : null,
      teraz,
      rokTemu: a ? { ilosc: a.ilosc, brutto: a.brutto, zamowien: a.zamowien } : ZERO,
      szczytRokTemu: b ? { ilosc: b.ilosc, brutto: b.brutto, zamowien: b.zamowien } : null,
      przedSzczytemRokTemu: b?.porownanie ? { ilosc: b.porownanie.ilosc, brutto: b.porownanie.brutto, zamowien: b.porownanie.zamowien } : null,
      dostepny,
      dniBezTowaru: dni.bezTowaru,
      dniNieznane: dni.nieznane,
      wZestawachTeraz: p.kind === 'STOCKED' ? (wZestawach.get(p.id) ?? 0) : 0,
      stanWspolny: p.kind === 'BUNDLE' ? 'zestaw' : p.kind === 'STOCKED' && p.usedInBundles.length ? 'skladnik' : null,
    })
  }

  const zn1 = znacznikiOkna(r1, { poczatek: o.rokTemu.od, koniec: o.rokTemu.do }, o.kalendarzTeraz, r1.zKanalemOdtworzonym.zamowien > 0)
  const zn2 = znacznikiOkna(r2, { poczatek: o.przedSzczytemRokTemu.od, koniec: o.przedSzczytemRokTemu.do }, o.kalendarzSzczytu, r2.zKanalemOdtworzonym.zamowien > 0)
  const wejscie: WejsciePodpowiedzi = {
    dzien: o.dzien,
    teraz: o.teraz,
    rokTemu: o.rokTemu,
    szczyt: o.szczyt,
    szczytRokTemu: o.szczytRokTemu,
    przedSzczytemRokTemu: o.przedSzczytemRokTemu,
    znacznikiTeraz: zn1,
    znacznikiSzczytu: zn2,
    dwaLataHistorii: zn1.najwczesniej !== null && zn1.najwczesniej <= addDays(o.rokTemu.od, -364),
    konto,
    produktyNiepelne: r1.wiecejProduktow || r3.wiecejProduktow,
    produkty: wejProdukty.sort((x, y) => x.sku.localeCompare(y.sku)),
  }
  const { kalendarzTeraz, kalendarzSzczytu, ...okna } = o
  return {
    stanNa: now.toISOString(),
    okna,
    kotwice: {
      teraz: kalendarzTeraz.kotwice.map((k) => k.nazwa),
      szczyt: kalendarzSzczytu.kotwice.map((k) => k.nazwa),
      rokTemu: kalendarzTeraz.kotwiceRokTemu,
      szczytRokTemu: kalendarzSzczytu.kotwiceRokTemu,
    },
    uwagi: uwagiOgolne(wejscie),
    podpowiedzi: wyliczPodpowiedzi(wejscie, progi),
    wejscie,
  }
}
