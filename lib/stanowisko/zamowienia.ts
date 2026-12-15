// Zamówienia na stanowisku pakowania i na karcie: pozycje do zebrania (zestaw rozbity na składniki,
// po lokalizacji), numer i kod karty, tryb konta kanału. Tylko odczyt. Klient bazy firmy z sesji (RLS) —
// klienta systemowego funkcje odmawiają (`organizationIdOf` rzuca błąd).
// Danych osobowych nie ma: Order ich nie trzyma. Komentarz klienta (sam tekst uwag z zaszyfrowanych danych klienta)
// dokłada `zKomentarzemKlienta` dopiero tam, gdzie pakujący go zobaczy (okno, karta, sprawdzenie „Spakowano”), przez
// bramkę lib/klienci/odczyt.ts ze śladem w dzienniku podglądów; uwagi biura to notatki zamówienia oznaczone „Pokaż przy pakowaniu”.
import type { Carrier, Channel, ChannelMode, OrderStatus, Prisma, PrismaClient, ShippingModule, Unit } from '@prisma/client'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { uwagiKlientaDoPakowania, type MiejsceUwag } from '../klienci/odczyt'
import { koszykiZamowien } from '../koszyki/koszyki'
import { glowneZdjecia } from '../produkty/zdjecia'
import { zapasoweZdjeciaOfert } from '../produkty/zdjecia-ofert'
import { organizationIdOf } from '@/lib/db'
import { accountDisplayName, CARRIER_LABEL, channelPrefix } from '@/lib/panel/format'
import { czekajaceNaPrzedsprzedaz, flagsOf } from '@/lib/rdzen/rezerwacja'
import { numerZamowieniaTekst, sortujPoLokalizacji, type NumerZamowienia } from '@/lib/wydruki'
import { kodZamowieniaKarty, numerKartyZamowienia, numerZKanalu } from './kod'
import { MAX_ZAMOWIEN } from './stale'
import { opcjeLinii, type OpcjaPozycjiWidok } from '@/lib/zamowienia/opcje-pozycji'
import { zrodloPonownejWysylki } from '@/lib/zamowienia/ponowna-wysylka-widok'

export { MAX_ZAMOWIEN }

type Db = PrismaClient

/** pola karty produktu do podpowiedzi wagi i gabarytu paczki. */
const POLA_PACZKI = { weightG: true, lengthCm: true, widthCm: true, heightCm: true } as const

type Wymiar = { toNumber(): number } | number | null
/** Waga i wymiary sztuki z karty produktu; wymiary tylko komplet trzech dodatnich. */
export function paczka(p: { weightG: number | null; lengthCm: Wymiar; widthCm: Wymiar; heightCm: Wymiar } | undefined): { wagaSztukiG: number | null; wymiaryCm: [number, number, number] | null } {
  if (!p) return { wagaSztukiG: null, wymiaryCm: null }
  const n = (v: Wymiar) => (v === null ? null : typeof v === 'number' ? v : v.toNumber())
  const w = [n(p.lengthCm), n(p.widthCm), n(p.heightCm)]
  const wymiaryCm = w.every((x) => x !== null && Number.isFinite(x) && x > 0) ? (w as [number, number, number]) : null
  return { wagaSztukiG: p.weightG !== null && p.weightG > 0 ? p.weightG : null, wymiaryCm }
}

/** Lista id zamówień z parametru `z` (kontrakt: id `Order` rozdzielone przecinkami). */
export function idZamowien(z: string | string[] | null | undefined): string[] {
  const tekst = Array.isArray(z) ? z.join(',') : (z ?? '')
  const out: string[] = []
  for (const s of tekst.split(',')) {
    const id = s.trim()
    if (/^[a-z0-9]{1,40}$/i.test(id) && !out.includes(id)) out.push(id)
  }
  return out
}

export interface PozycjaZbierania {
  /** Klucz pozycji na ekranie i w ćwiczeniu: `<orderLineId>:<productId>` (zestaw = kilka składników jednej pozycji). */
  klucz: string
  orderLineId: string
  productId: string | null
  nazwa: string
  /** Np. „z zestawu Zestaw prezentowy” — składnik zestawu. */
  dopisek: string | null
  /** wybory klienta przy produkcie w sklepie (mielenie kawy, pojemność); brak = pole pominięte. */
  opcje?: OpcjaPozycjiWidok[]
  sku: string | null
  lokalizacja: string | null
  ilosc: number
  jednostka: 'szt' | 'g'
  /** główne zdjęcie produktu (id do /api/produkty/zdjecia/<id>); brak = zaślepka. */
  zdjecie?: string | null
  /** zdjęcie z oferty kanału, gdy pozycja nie ma zdjęcia produktu (adres do `<img>`). */
  zdjecieOferty?: string
  /** waga jednej sztuki z karty produktu (g); podpowiedź wagi paczki. */
  wagaSztukiG?: number | null
  /** wymiary jednej sztuki z karty produktu (dł., szer., wys. w cm); podpowiedź gabarytu. */
  wymiaryCm?: [number, number, number] | null
}

/** Pozycja (albo jej część), której system nie ma do wydania: otwarty brak. Na ekranie i karcie na czerwono, nie do zebrania. */
export interface BrakujacaPozycja {
  klucz: string
  orderLineId: string
  nazwa: string
  dopisek: string | null
  /** wybory klienta przy produkcie w sklepie (jak w PozycjaZbierania). */
  opcje?: OpcjaPozycjiWidok[]
  sku: string | null
  ilosc: number
  jednostka: 'szt' | 'g'
  /** produkt i półka tej pozycji (tylko do wydruku: magazyn ma gdzie sprawdzić brak); pozycje bez stanu ich nie mają. */
  productId?: string | null
  lokalizacja?: string | null
}

export interface ZamowienieStanowiska {
  id: string
  channel: Channel
  channelAccountId: string
  /** Numer do wyświetlenia (ekran, karta, lista): numer z kanału jak w panelu („SD 48213”, „EMP 40102452771670-A”, dosyłka „-2”). */
  numer: string
  /** Numer i przedrostek do kodu karty; null = bez numeru liczbowego z kanału, BL i numeru karty (nada go pierwszy wydruk). */
  numerKarty: NumerZamowienia | null
  kodZamowienia: string | null
  /** Tryb statusów konta kanału: CIEN = ćwiczenie na sucho, PRACA = ścieżka „naprawdę”. */
  tryb: ChannelMode
  kanal: string
  status: OrderStatus
  carrier: Carrier | null
  przewoznik: string
  metodaDostawy: string | null
  /** moduł wysyłki zapisany przy przyjęciu (wybór reguły przy nadaniu i podglądzie). */
  shippingModule: ShippingModule | null
  /** Sposób wysyłki zmieniony na karcie (flaga zamówienia): reguła przewoźnika jak przy wyborze wprost. */
  przewoznikRecznie: boolean
  dataZamowienia: Date
  /**
   * Komentarz klienta: tekst uwag z danych klienta, tylko po `zKomentarzemKlienta` (inaczej null). Uwagi
   * biura: notatki zamówienia z „Pokaż przy pakowaniu” (OrderNote.showOnCard), od najstarszej. W cieniu i w pracy tak samo.
   */
  komentarzKlienta: string | null
  uwagiBiura: string | null
  doWyjasnienia: string | null
  /** Edycja z kanału po wydruku (flaga rdzenia): tylko informacja, okno ostrzega (`ostrzezenieKarty`), pakowania nie wstrzymuje. */
  kartaNieaktualna: boolean
  /** Otwarte braki („brakuje”, dośle później, do zwrotu) albo flaga „brakuje”. */
  maBrak: boolean
  /** Czego nie ma do wydania. `pozycje` to wyłącznie towar do zebrania: ilości po odjęciu tych braków. */
  brakujace: BrakujacaPozycja[]
  /** Obsługa zdecydowała „poczekaj na towar”: bez pakowania, dopóki decyzja trwa, a brak jest otwarty. */
  czekaNaTowar: boolean
  /** Otwarty brak z przedsprzedaży w trybie „czekaj na całość”: bez pakowania, dopóki towar nie wejdzie na stan (też w `czekaNaTowar`). */
  przedsprzedaz: boolean
  /** Same produkty bez stanu (DIGITAL, e-book) — nie ma czego zbierać ani pakować. */
  tylkoBezStanu: boolean
  /** pozycje z produktami bez stanu (e-book): poza zbieraniem, ale na wydruku informacyjnym. */
  pozycjeBezStanu: BrakujacaPozycja[]
  /**
   * Ponowna wysyłka zwróconej paczki (osobne zamówienie bez pozycji, flaga `ponownaWysylkaZ`): numer zamówienia źródłowego.
   * Okno pokazuje tekst dla pakującego, a „Spakowano” działa bez zbierania towaru i bez koszyka. Brak = zwykłe zamówienie.
   */
  ponownaWysylka?: string | null
  pozycje: PozycjaZbierania[]
  /** Migawka pozycji do rejestru wydruku (porównanie „karta nieaktualna”). */
  migawka: MigawkaPozycji[]
  /** koszyk, w którym leży zamówienie (nazwa, np. „B”); null = bez koszyka. */
  koszyk: string | null
}

export interface MigawkaPozycji {
  l: string
  p: string | null
  q: number
  /** Brakująca część pozycji w chwili migawki; pole opcjonalne, wydruki go nie mają (= 0). */
  b?: number
}

const OPEN_SHORTAGE = ['OPEN', 'SHIP_LATER', 'REFUND_PENDING'] as const
/** Braki, które pomniejszają paczkę: towaru nie ma do wydania (REFUND_PENDING powstaje dopiero po spakowaniu). */
const BRAK_DO_WYDANIA: readonly string[] = ['OPEN', 'SHIP_LATER']

/** Pozycje zamówienia w postaci do porównania: bez usuniętych, ilość po odrzuceniu, stała kolejność. */
export function migawkaPozycji(
  lines: { id: string; productId: string | null; qty: number; qtyRejected: number; removed: boolean }[],
  braki: ReadonlyMap<string, number> = new Map(),
): MigawkaPozycji[] {
  return lines
    .filter((l) => !l.removed)
    .map((l) => ({ l: l.id, p: l.productId, q: l.qty - l.qtyRejected, ...(braki.get(l.id) ? { b: braki.get(l.id) } : {}) }))
    .filter((l) => l.q > 0)
    .sort((a, b) => (a.l < b.l ? -1 : a.l > b.l ? 1 : 0))
}

export function takaSamaMigawka(a: unknown, b: MigawkaPozycji[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false
  const s = [...(a as MigawkaPozycji[])].sort((x, y) => (x.l < y.l ? -1 : x.l > y.l ? 1 : 0))
  return s.every((x, i) => x && x.l === b[i]!.l && (x.p ?? null) === b[i]!.p && x.q === b[i]!.q && (x.b ?? 0) === (b[i]!.b ?? 0))
}

/** Ilości per klucz pozycji (pozycje do zebrania albo ramka „Brakuje”). */
const iloscKluczy = (lista: { klucz: string; ilosc: number }[]) => {
  const m = new Map<string, number>()
  for (const p of lista) m.set(p.klucz, (m.get(p.klucz) ?? 0) + p.ilosc)
  return m
}

const takieSame = (a: Map<string, number>, b: Map<string, number>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v)

/**
 * Czy zamówienie zmieniło się w trakcie zapisu wyniku pakowania. `przed` = odczyt sprzed blokady pakowania, `teraz` =
 * odczyt pod nią, `zebrane` = to, co okno wysłało jako zebrane. Zmiana, gdy:
 * - pozycje do zebrania albo ramka „Brakuje” pod blokadą różnią się od odczytu sprzed niej (doszła albo zniknęła pozycja,
 *   zmieniła się ilość, brak otwarty albo zamknięty): ktoś zapisał w tych milisekundach, pakujący tego nie widział;
 * - okno wysyła zebrane (więcej niż 0) dla pozycji, której pod blokadą nie ma, albo więcej, niż jest do zebrania: okno
 *   pokazywało starszy stan. Okno samo przycina zebrane do ilości z serwera po każdej swojej akcji, więc przy zwykłym
 *   pakowaniu ten warunek nie zachodzi.
 * Nie porównujemy listy pozycji z okna: w PRACY okno dolicza do pozycji własne braki, więc jego lista z założenia różni
 * się od serwera. Pozycja, która doszła, zanim padł odczyt sprzed blokady, zatrzymuje zwykły bilans („Nie wszystko zebrane”).
 */
export function zmianaWTrakcie(
  przed: Pick<ZamowienieStanowiska, 'pozycje' | 'brakujace'>,
  teraz: Pick<ZamowienieStanowiska, 'pozycje' | 'brakujace'>,
  zebrane: Record<string, number>,
): boolean {
  const poz = iloscKluczy(teraz.pozycje)
  if (!takieSame(iloscKluczy(przed.pozycje), poz) || !takieSame(iloscKluczy(przed.brakujace), iloscKluczy(teraz.brakujace))) return true
  return Object.entries(zebrane ?? {}).some(([k, v]) => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 && n > (poz.get(k) ?? 0)
  })
}

/**
 * Czy różnica między kartą a zamówieniem to tylko skutek braku, czyli karta nadal mówi prawdę o tym, co zebrać (
 * integracja). Tak, gdy na żadnej pozycji do zebrania nie przybyło, nie doszła nowa pozycja ani inny produkt, a
 * ubyło wyłącznie na pozycjach z brakiem zgłoszonym na stanowisku (`zgloszone`, id pozycji). Przeniesienie braku bez
 * zmiany reszty („dośle”) też się liczy. Reszta = `q − b`; przy zestawie to wielkość tylko do porównań, a dosłanie zestawu
 * z karty wydrukowanej już z brakiem wymaga nowej karty (bezpieczna strona).
 */
export function tylkoSkutkiBraku(wydruk: unknown, teraz: MigawkaPozycji[], zgloszone: ReadonlySet<string>, dolozone: ReadonlySet<string> = new Set()): boolean {
  if (!Array.isArray(wydruk)) return false
  const karta = wydruk as MigawkaPozycji[]
  const reszta = (m: MigawkaPozycji) => m.q - (m.b ?? 0)
  const naKarcie = new Map(karta.map((m) => [m.l, m]))
  for (const t of teraz) {
    const k = naKarcie.get(t.l)
    // pozycja bez produktu na karcie, potem „Powiąż z produktem” po zbieraniu: produkt dopięty w całości jako brak
    // (`dopnijPoZbieraniu`), do zebrania nic nie doszło
    if (k && (k.p ?? null) === null && t.p !== null && reszta(t) <= 0) continue
    if (!k || (k.p ?? null) !== t.p) return false
    // brak zamknięty „Jednak jest w paczce” przybliża resztę do ilości z karty (karta ma pełną ilość zamówioną)
    const wrocilDoKarty = dolozone.has(t.l) && t.q === k.q && reszta(t) <= k.q
    if ((reszta(t) > reszta(k) && !wrocilDoKarty) || (reszta(t) < reszta(k) && !zgloszone.has(t.l))) return false
  }
  const obecne = new Set(teraz.map((t) => t.l))
  return karta.every((k) => obecne.has(k.l) || zgloszone.has(k.l) || reszta(k) <= 0)
}

const jednostka = (u: Unit): 'szt' | 'g' => (u === 'KG' ? 'g' : 'szt')

/**
 * Komentarz klienta dla zamówień, które pakujący zobaczy: bramka danych klienta wg uprawnień `actorId` (osoba z sesji,
 * `pakowanie.stanowisko`), sam tekst uwag, ślad w dzienniku podglądów z miejscem odczytu. Tylko zapisane dane (bez
 * kanału); błąd jednego rekordu zostawia jego komentarz pusty, reszta bez zmian.
 */
export async function zKomentarzemKlienta(db: Db, zam: ZamowienieStanowiska[], kto: { actorId: string; miejsce: MiejsceUwag }): Promise<ZamowienieStanowiska[]> {
  if (!zam.length) return zam
  const rodzice = await db.order.findMany({ where: { id: { in: zam.map((z) => z.id) } }, select: { id: true, parentOrderId: true } })
  const komentarze = await uwagiKlientaDoPakowania(db, rodzice, kto)
  return zam.map((z) => ({ ...z, komentarzKlienta: komentarze.get(z.id) ?? null }))
}

/**
 * Zamówienia o podanych id w kolejności wejścia (brakujące — innej firmy albo nieistniejące — pominięte, bez
 * informacji, że istnieją).
 *
 * `opcje.tx` = transakcja otwarta na tym samym kliencie firmy: odczyt pod blokadą, którą ta transakcja trzyma (zapis
 * „Spakowano” porównuje pozycje sprzed blokady z pozycjami pod nią). Klient firmy i tak jest wymagany: transakcja
 * dziedziczy jego firmę (RLS), a sprawdzenie klienta zostaje tym samym zabezpieczeniem co bez transakcji.
 */
export async function wczytajZamowienia(db: Db, ids: string[], opcje: { tx?: Prisma.TransactionClient } = {}): Promise<ZamowienieStanowiska[]> {
  organizationIdOf(db)
  if (!ids.length) return []
  const q: Prisma.TransactionClient = opcje.tx ?? db
  const orders = await q.order.findMany({
    where: { id: { in: ids.slice(0, MAX_ZAMOWIEN) } },
    include: {
      lines: { orderBy: { createdAt: 'asc' } },
      shortages: { where: { state: { in: [...OPEN_SHORTAGE] } }, select: { state: true, orderLineId: true, productId: true, qtyBase: true, presale: true } },
      shortageDecisions: { where: { action: 'POCZEKAJ' }, select: { orderLineId: true, dryRun: true } },
    },
  })
  if (!orders.length) return []
  // czeka na towar z przedsprzedaży (otwarty brak bez decyzji „wyślij resztę”); odczyt tylko gdy taki brak jest
  const zPrzedsprzedaza = orders.filter((o) => o.shortages.some((s) => s.presale && (s.state === 'OPEN' || s.state === 'SHIP_LATER')))
  const czekaNaPrzedsprzedaz = await czekajaceNaPrzedsprzedaz(q, zPrzedsprzedaza.map((o) => o.id))
  const parentIds = [...new Set(orders.map((o) => o.parentOrderId).filter((x): x is string => !!x))]
  const parents = parentIds.length
    ? await q.order.findMany({ where: { id: { in: parentIds } }, select: { id: true, externalId: true, channelNumber: true, cardNo: true, blOrderId: true, channel: true, channelAccountId: true } })
    : []
  const numberSource = [...orders, ...parents]
  const [configs, snaps] = await Promise.all([
    q.channelConfig.findMany({ select: { channel: true, channelAccountId: true, name: true, config: true, statusMode: true } }),
    q.channelOrderSnapshot.findMany({
      where: { OR: numberSource.map((o) => ({ channel: o.channel, channelAccountId: o.channelAccountId, externalId: o.externalId })) },
      select: { channel: true, channelAccountId: true, externalId: true, channelNumber: true, blOrderId: true },
    }),
  ])
  const key = (c: string, a: string, e = '') => `${c}|${a}|${e}`
  const cfg = new Map(configs.map((c) => [key(c.channel, c.channelAccountId), c]))
  const snap = new Map(snaps.map((s) => [key(s.channel, s.channelAccountId, s.externalId), s]))
  const parentOf = new Map(parents.map((p) => [p.id, p]))

  // produkty pozycji i składniki zestawów
  const lineProductIds = [...new Set(orders.flatMap((o) => o.lines.map((l) => l.productId).filter((x): x is string => !!x)))]
  const prods = await q.product.findMany({
    where: { id: { in: lineProductIds } },
    select: { id: true, kind: true, title: true, sku: true, unit: true, ...POLA_PACZKI, bundleComponents: { select: { componentId: true, qtyBase: true } } },
  })
  const compIds = [...new Set(prods.flatMap((p) => (p.kind === 'BUNDLE' ? p.bundleComponents.map((c) => c.componentId) : [])))]
  const comps = compIds.length ? await q.product.findMany({ where: { id: { in: compIds } }, select: { id: true, kind: true, title: true, sku: true, unit: true, ...POLA_PACZKI } }) : []
  const lineProd = new Map(prods.map((p) => [p.id, p]))
  const prod = new Map([...prods, ...comps].map((p) => [p.id, p]))
  const stocks = await q.stock.findMany({ where: { productId: { in: [...prod.keys()] }, warehouseId: DEFAULT_WAREHOUSE, location: { not: null } }, select: { productId: true, location: true } })
  const loc = new Map<string, string>()
  for (const s of stocks) if (s.location?.trim() && !loc.has(s.productId)) loc.set(s.productId, s.location.trim())
  const zdj = await glowneZdjecia(q, [...prod.keys()]) // miniatury na stanowisku i karcie zbierania
  const zdjOfert = await zapasoweZdjeciaOfert(
    q,
    orders.flatMap((o) => o.lines.filter((l) => !l.removed && !(l.productId && zdj.has(l.productId))).map((l) => ({ id: l.id, offerId: l.offerId, channel: o.channel, channelAccountId: o.channelAccountId }))),
  )
  const koszyki = await koszykiZamowien(q, orders.map((o) => o.id))
  // notatki biura dla pakującego; treść tylko do ekranu i karty (nie do logów)
  const notatki = await q.orderNote.findMany({ where: { orderId: { in: orders.map((o) => o.id) }, showOnCard: true }, orderBy: { createdAt: 'asc' }, select: { orderId: true, body: true } })
  const uwagiBiura = new Map<string, string[]>()
  for (const n of notatki) if (n.body.trim()) uwagiBiura.set(n.orderId, [...(uwagiBiura.get(n.orderId) ?? []), n.body.trim()])

  const byId = new Map(orders.map((o) => [o.id, o]))
  const out: ZamowienieStanowiska[] = []
  for (const id of ids) {
    const o = byId.get(id)
    if (!o) continue
    const c = cfg.get(key(o.channel, o.channelAccountId))
    const kanal = accountDisplayName(o.channel, o.channelAccountId, c?.name, c?.config)
    const parent = o.parentOrderId ? parentOf.get(o.parentOrderId) : undefined
    const base = parent ?? o
    const s = snap.get(key(base.channel, base.channelAccountId, base.externalId))
    const podzamowienie = parent ? o.packageNo : null
    let numerKarty = numerKartyZamowienia({
      channel: o.channel,
      nazwaKonta: kanal,
      numerZrodlowy: { externalId: base.externalId, channelNumber: s?.channelNumber, cardNo: base.cardNo, blOrderId: base.blOrderId ?? s?.blOrderId },
      podzamowienie,
    })
    let kodZamowienia: string | null = null
    if (numerKarty) {
      try {
        kodZamowienia = kodZamowieniaKarty(numerKarty)
      } catch {
        numerKarty = null
      }
    }

    // otwarte braki per pozycja i produkt (składnik zestawu): tego nie ma do zebrania
    const brakPoz = new Map<string, number>()
    const brakLinii = new Map<string, number>()
    for (const s of o.shortages) {
      if (!BRAK_DO_WYDANIA.includes(s.state)) continue
      brakPoz.set(`${s.orderLineId}:${s.productId}`, (brakPoz.get(`${s.orderLineId}:${s.productId}`) ?? 0) + s.qtyBase)
      brakLinii.set(s.orderLineId, (brakLinii.get(s.orderLineId) ?? 0) + s.qtyBase)
    }
    const pozycje: PozycjaZbierania[] = []
    const brakujace: BrakujacaPozycja[] = []
    /** Pozycja podzielona: reszta do zebrania i brakująca część osobno. */
    const dodaj = (p: PozycjaZbierania) => {
      const brak = Math.min(brakPoz.get(p.klucz) ?? 0, p.ilosc)
      if (brak) brakujace.push({ klucz: p.klucz, orderLineId: p.orderLineId, nazwa: p.nazwa, dopisek: p.dopisek, ...(p.opcje ? { opcje: p.opcje } : {}), sku: p.sku, ilosc: brak, jednostka: p.jednostka, productId: p.productId, lokalizacja: p.lokalizacja })
      if (p.ilosc > brak) pozycje.push({ ...p, ilosc: p.ilosc - brak })
    }
    const pozycjeBezStanu: BrakujacaPozycja[] = []
    // zdjęcie oferty tylko dla towaru samej oferty: składnik zestawu nie dostaje zdjęcia całego zestawu
    const produktLinii = new Map(o.lines.map((l) => [l.id, l.productId]))
    const zdjecieOfertyPozycji = (p: PozycjaZbierania) =>
      p.productId && (zdj.has(p.productId) || p.productId !== produktLinii.get(p.orderLineId)) ? undefined : zdjOfert.get(p.orderLineId)
    for (const l of o.lines) {
      const q = l.qty - l.qtyRejected
      if (l.removed || q <= 0) continue
      const p = l.productId ? lineProd.get(l.productId) : undefined
      const opcje = opcjeLinii(l.channelOptions)
      if (!p) {
        pozycje.push({ klucz: `${l.id}:`, orderLineId: l.id, productId: null, nazwa: l.channelName || l.channelSku || 'Pozycja bez powiązania z produktem', dopisek: null, ...opcje, sku: l.channelSku, lokalizacja: null, ilosc: q, jednostka: 'szt' })
        continue
      }
      // produkt bez stanu (e-book): bez rezerwacji, nie do zebrania — poza kartą i oknem pakowania
      if (p.kind === 'DIGITAL') {
        pozycjeBezStanu.push({ klucz: `${l.id}:${p.id}`, orderLineId: l.id, nazwa: p.title, dopisek: null, ...opcje, sku: p.sku, ilosc: q, jednostka: jednostka(p.unit) })
        continue
      }
      if (p.kind === 'BUNDLE' && p.bundleComponents.length) {
        for (const bc of p.bundleComponents) {
          const cp = prod.get(bc.componentId)
          dodaj({
            klucz: `${l.id}:${bc.componentId}`,
            orderLineId: l.id,
            productId: bc.componentId,
            nazwa: cp?.title ?? 'Składnik zestawu',
            dopisek: `z zestawu ${p.title}`,
            ...opcje,
            sku: cp?.sku ?? null,
            lokalizacja: loc.get(bc.componentId) ?? null,
            ilosc: q * bc.qtyBase,
            jednostka: jednostka(cp?.unit ?? 'SZT'),
            ...paczka(cp),
          })
        }
        continue
      }
      dodaj({ klucz: `${l.id}:${p.id}`, orderLineId: l.id, productId: p.id, nazwa: p.title, dopisek: null, ...opcje, sku: p.sku, lokalizacja: loc.get(p.id) ?? null, ilosc: q, jednostka: jednostka(p.unit), ...paczka(p) })
    }

    out.push({
      id: o.id,
      channel: o.channel,
      channelAccountId: o.channelAccountId,
      // (decyzja właściciela 23.11): numer z kanału jak w panelu, nie numer z kodu karty (BL, numer Kompletora)
      numer: numerZamowieniaTekst({ przedrostek: channelPrefix(o.channel, kanal), numer: numerZKanalu(base.channelNumber ?? s?.channelNumber, base.externalId), podzamowienie }),
      numerKarty,
      kodZamowienia,
      // konto bez konfiguracji traktujemy jak cień: niczego nie zapisujemy w kanale, więc to bezpieczna strona
      tryb: c?.statusMode ?? 'CIEN',
      kanal,
      status: o.status,
      carrier: o.carrier,
      przewoznik: o.carrier ? CARRIER_LABEL[o.carrier] : 'przewoźnik nieustalony',
      metodaDostawy: o.deliveryMethod,
      shippingModule: o.shippingModule ?? null,
      przewoznikRecznie: flagsOf(o).przewoznikRecznie === true,
      dataZamowienia: o.createdAtChannel,
      komentarzKlienta: null, // zKomentarzemKlienta
      uwagiBiura: uwagiBiura.get(o.id)?.join('\n') ?? null,
      doWyjasnienia: flagsOf(o).doWyjasnienia ?? null,
      kartaNieaktualna: flagsOf(o).kartaNieaktualna === true,
      maBrak: o.shortages.length > 0 || flagsOf(o).brakuje === true,
      brakujace,
      // w cieniu decyzja obowiązuje do jej zmiany (brak z „na półce nie było” nie jest wierszem Shortage), w PRACY do przydziału
      czekaNaTowar: czekaNaPrzedsprzedaz.has(o.id) || o.shortageDecisions.some((d) => d.dryRun || o.shortages.some((s) => s.state === 'OPEN' && s.orderLineId === d.orderLineId)),
      przedsprzedaz: czekaNaPrzedsprzedaz.has(o.id),
      tylkoBezStanu: pozycje.length === 0 && brakujace.length === 0 && pozycjeBezStanu.length > 0,
      pozycjeBezStanu,
      ponownaWysylka: !pozycje.length && !brakujace.length && !pozycjeBezStanu.length ? (zrodloPonownejWysylki(o)?.numer ?? null) : null,
      pozycje: sortujPoLokalizacji(pozycje.map((p) => ({ ...p, zdjecie: p.productId ? (zdj.get(p.productId) ?? null) : null, zdjecieOferty: zdjecieOfertyPozycji(p) }))),
      migawka: migawkaPozycji(o.lines, brakLinii),
      koszyk: koszyki.get(o.id) ?? null,
    })
  }
  return out
}
