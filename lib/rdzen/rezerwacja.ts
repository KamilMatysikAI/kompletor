// Operacje na rezerwacjach i „brakuje” wewnątrz transakcji (spec 3.2, 3.7, 4.2). Wołane wyłącznie przy
// zablokowanych wierszach Stock (StockBook) i po blokadzie doradczej zamówienia.
import type { Order, OrderStatus, Prisma } from '@prisma/client'
import { BEFORE_PICKING } from './statusy'
import { type CatalogEntry, DEFAULT_WAREHOUSE, partsOf, type StockBook, type Tx } from './stan'

export type Flags = {
  brakuje?: boolean
  /** tekst dla ekranu (powody złączone „; ”); źródłem prawdy jest `powodyWyjasnienia` */
  doWyjasnienia?: string | null
  powodyWyjasnienia?: string[]
  fakturaBlad?: boolean
  /** „Ponów fakturę” z karty — próby o numerze ≤ tej liczbie nie liczą się już do limitu prób (nowa seria). */
  fakturaPonowionaPo?: number
  lastError?: string | null
  doKorekty?: boolean
  fakturaBezWz?: boolean
  wydaneBezDokumentu?: boolean
  niedoplata?: boolean
  /** Kwota częściowej wpłaty podana przez kanał („12.34”); brak = kanał nie podał albo wpłaty nie ma. */
  wplataKanalu?: string
  platnoscKanalu?: { data?: string; kwota?: string; waluta?: string }
  /**
   * Automat wygaszania zobaczył wpłatę klienta po terminie płatności i przeniósł zamówienie do „Do wyjaśnienia”
   * zamiast anulować (termin płatności zdjęty); chwila (ISO). „Wyjaśnione” bez dopłaty daje nowy termin od teraz i zdejmuje
   * znacznik; schodzi też przy pełnej wpłacie i przy każdym nowym terminie płatności (reaktywacja, cofnięcie pobrania).
   */
  niedoplataPoTerminie?: string
  /**
   * Kanał zgłosił nieudaną albo nieukończoną płatność online (bramka odrzuciła BLIK albo kartę, albo klient nie
   * dokończył płatności w bramce): nieopłacone trzyma towar tylko przez krótki czas z zasad rezerwacji. Zostaje przy
   * kolejnych odczytach (ponowna próba bramki), schodzi przy metodzie offline (przelew tradycyjny), przy wpłacie i gdy
   * bramka potwierdza wpłatę.
   */
  nieudanaPlatnoscOnline?: boolean
  /**
   * Bramka online potwierdza płatność (kanał: `paymentOnlineConfirming`, np. Woo `on-hold` z metodą online) od tej
   * chwili (ISO): złożenie zamówienia albo pierwszy odczyt tego statusu. Po progu (`onlineConfirmingExpiresAt`) bez
   * wpłaty zamówienie liczy się jako nieudana płatność online; przelicza je worker terminów, bo rewizja w sklepie się
   * nie zmienia. Schodzi przy każdym innym stanie płatności z kanału.
   */
  potwierdzanieOnlineOd?: string
  /**
   * Stan bramki online (`bramkaOnline` z lib/karta/bramka-online.ts) w chwili „Zmień na pobranie” z karty. Płatność
   * pobraniem zdejmuje znaczniki bramki, a „Zmień na nieopłacone” ich nie przywraca, więc bez tego zapisu powrót z
   * pobrania otwierałby „Oznacz jako opłacone” jednym kliknięciem bez wpłaty. Liczy się tylko przy nieopłaconym.
   */
  bramkaPrzedPobraniem?: 'NIEUDANA' | 'POTWIERDZA'
  /** Pozycje zmieniły się w kanale po wydruku karty (3.7): zebrać i spakować tylko z nowej karty; zdejmuje nowy wydruk. */
  kartaNieaktualna?: boolean
  /** gwiazdka zamówienia (krok „oznacz” automatycznych akcji, jak w BL). Opisowe: rdzeń na niej nic nie liczy. */
  gwiazdka?: boolean
  /**
   * świadoma decyzja osoby z karty („Pakuj mimo faktury z BaseLinkera”): zamówienie konta w trybie pracy
   * z fakturą BL wraca do kolejki pakowania i da się spakować (towar dodany po fakturze BL). Bez flagi pakowanie odmawia.
   */
  pakujMimoFakturyBl?: boolean
  /**
   * pozycje zmienione z karty zamówienia (lib/rdzen/edycja.ts). Kanał o zmianie nie wie, więc kolejna rewizja
   * z kanału porównuje się z `pozycjeKanalu` (stan kanału sprzed pierwszej edycji), nie z pozycjami w Kompletorze.
   */
  edytowaneLokalnie?: boolean
  /** trwały cel ścieżki zamówienia (lib/rdzen/sciezka.ts `CelSciezkiZapisany`); null = zdjęty. */
  celSciezki?: { aktywny: boolean; cel: string; zlecil: string; zrodlo: string; od: string; statusOd?: string; kod?: string; zBrakami?: boolean; trackingNo?: string } | null
  /** Status firmy czekający na dokończenie ścieżki (ręczna zmiana statusu z całą ścieżką); zdejmowany razem z celem. */
  statusFirmySciezki?: { aktywny: boolean; klucz: string; cel: string } | null
  /** Pozycje kanału sprzed pierwszej edycji z karty: externalLineId → [productId, ilość w jednostce bazowej]. */
  pozycjeKanalu?: Record<string, [string | null, number]>
  /**
   * ceny pozycji w kanale (externalLineId → cena brutto za sztukę oferty, „12.34”), z którymi porównuje się
   * kolejny odczyt kanału, gdy kwoty zamówienia są zamknięte: zdjęcie z pierwszej edycji z karty (ceny sprzed edycji)
   * albo ceny, przy których zamówienie już poszło do „Do wyjaśnienia”. Bez wpisu dla pozycji = porównanie z ceną pozycji.
   */
  cenyKanalu?: Record<string, string>
  /** Pozycje usunięte z karty (nie w kanale): id pozycji. */
  usunieteLokalnie?: string[]
  /** Kwota zapłacona przed pierwszą edycją z karty (zamówienie opłacone): podstawa „Do dopłaty” i „Do zwrotu”. */
  kwotaZaplacona?: string
  /**
   * Chwila odczytu numeru zamówienia ze sklepu przy parowaniu faktury BL (lib/cien/parowanie-faktur.ts), gdy sklep
   * numeru nie dał (nie zna zamówienia albo zamówienie nie ma numeru). Taki odczyt się nie zmieni, więc kolejne
   * przebiegi go nie powtarzają. Zapis atomowy (jsonb ||), bez zmiany innych flag.
   */
  numerKanaluSprawdzony?: string
  /**
   * Sposób wysyłki zmieniony na karcie zamówienia (lib/wysylka/zmiana-sposobu.ts): przewoźnik i moduł wybrał człowiek,
   * więc reguła przy nadaniu nie wynika już z metody dostawy z kanału (`regulaDlaZamowienia`). Kolejna rewizja
   * z kanału go nie zdejmuje (przewoźnika też nie nadpisuje); paczki z podziału i dosłania dziedziczą go z przewoźnikiem.
   */
  przewoznikRecznie?: boolean
  /**
   * Płatność zmieniona na karcie zamówienia (lib/karta/pobranie.ts): „COD” = ustawione pobranie, „UNPAID” = pobranie
   * cofnięte na nieopłacone. Kolejny odczyt kanału płatności nie cofa: „UNPAID” blokuje ponowne pobranie z kanału
   * (wpłata z kanału dalej przechodzi), a pobrania odczyt kanału i tak nie zdejmuje (zmiana tylko nieopłacone → opłacone).
   */
  platnoscZKarty?: 'COD' | 'UNPAID'
  /**
   * Tryb przedsprzedaży nadpisany dla tego zamówienia: „WAIT_ALL” = całe zamówienie czeka, aż towar z przedsprzedaży
   * wejdzie na stan; „SPLIT” = automat wydziela dosyłkę, reszta idzie do pakowania. Brak pola = ustawienie firmy
   * (`ReservationPolicy.presaleSplitMode`).
   */
  przedsprzedazTryb?: TrybPrzedsprzedazy
  /** Dlaczego automat nie wydzielił dosyłki towaru z przedsprzedaży (tryb „SPLIT”); brak pola = nic nie wstrzymuje. */
  przedsprzedazPowod?: string
  /**
   * Po przywróceniu z karty jest otwarty alert „zmień status w sklepie” (lib/kanaly/zapis-host.ts, zapis atomowy jsonb ||).
   * Pierwszy odczyt kanału z zamówieniem nieanulowanym zamyka alert i zdejmuje znacznik (`updateOrder`); dzięki
   * znacznikowi zwykły odczyt nie pyta bazy o alerty.
   */
  otworzRecznie?: boolean
  /**
   * Rewizja kanału z pierwszego odczytu nieanulowanego po alercie „zmień status w sklepie” (sklep otwarty ręcznie albo
   * zapis z niepewnym wynikiem jednak przeszedł). Późniejszy odczyt „anulowane” w nowszej rewizji to anulowanie w sklepie
   * po otwarciu (lib/rdzen/otwarcie-przywroconego.ts).
   */
  sklepOtwartyRewizja?: string
  /**
   * Zamówienie ręczne „ponowna wysyłka” (lib/zamowienia/ponowna-wysylka.ts): id zamówienia, którego zwróconą paczkę
   * nadaje się ponownie. Takie zamówienie nie ma pozycji towarowych (towar należy do źródła), więc pakowanie przechodzi
   * bez rezerwacji, a faktura ma samą pozycję dostawy. To nie `parentOrderId` (paczka tego samego zamówienia).
   */
  ponownaWysylkaZ?: string
  /** Numer zamówienia źródłowego widziany przez klienta (do karty i stanowiska bez dodatkowego odczytu). */
  ponownaWysylkaNumer?: string
}

export type TrybPrzedsprzedazy = 'WAIT_ALL' | 'SPLIT'

export function flagsOf(o: Pick<Order, 'flags'>): Flags {
  return (o.flags ?? {}) as Flags
}

export function mergeFlags(o: Pick<Order, 'flags'>, patch: Flags): Prisma.InputJsonValue {
  return { ...flagsOf(o), ...patch } as Prisma.InputJsonValue
}

/** Powody „Do wyjaśnienia”: tablica; zamówienia mają tylko tekst złączony „; ”. */
export function clarifyReasons(f: Flags): string[] {
  if (Array.isArray(f.powodyWyjasnienia)) return f.powodyWyjasnienia
  return f.doWyjasnienia ? f.doWyjasnienia.split('; ').filter(Boolean) : []
}

/** Zapis powodów: tablica (logika) + tekst dla ekranu (panel czyta `doWyjasnienia`). Bez powtórzeń. */
export function withReasons(reasons: string[]): Flags {
  const uniq = [...new Set(reasons.filter(Boolean))]
  return { powodyWyjasnienia: uniq, doWyjasnienia: uniq.length ? uniq.join('; ') : null }
}

/** Dokłada `qty` do jedynej ACTIVE rezerwacji pozycji i produktu (indeks częściowy) albo ją zakłada. */
export async function addReservation(
  tx: Tx,
  book: StockBook,
  a: { orderId: string; orderLineId: string; productId: string; qty: number },
): Promise<string> {
  if (a.qty <= 0) throw new Error('addReservation: qty <= 0')
  book.change(a.productId, { reserved: a.qty })
  const existing = await tx.reservation.findFirst({
    where: { orderLineId: a.orderLineId, productId: a.productId, warehouseId: book.warehouseId, state: 'ACTIVE' },
    select: { id: true },
  })
  if (existing) {
    await tx.reservation.update({ where: { id: existing.id }, data: { qtyBase: { increment: a.qty } } })
    return existing.id
  }
  const r = await tx.reservation.create({
    data: { orderId: a.orderId, orderLineId: a.orderLineId, productId: a.productId, warehouseId: book.warehouseId, qtyBase: a.qty },
    select: { id: true },
  })
  return r.id
}

export interface ReserveResult {
  reservedUnits: number
  shortUnits: number
}

/**
 * Rezerwuje `units` sztuk pozycji (dla zestawu: zestawów). STOCKED: min(qty, available), reszta → Shortage.
 * BUNDLE: tylko pełne zestawy (k = min(n, min floor(avail_i/q_i))), brakujące zestawy → Shortage na każdym
 * składniku; składników niekompletnego zestawu nie rezerwujemy (spec 3.2 pkt 3–4). DIGITAL: nic (0, 0).
 */
export async function reserveUnits(
  tx: Tx,
  book: StockBook,
  orderId: string,
  orderLineId: string,
  entry: CatalogEntry,
  units: number,
  opts: { shortageState?: 'OPEN' | 'SHIP_LATER' } = {},
): Promise<ReserveResult> {
  // Produkt bez stanu (e-book): ani rezerwacji, ani braku — nie liczy się też do „brak wszystkiego”.
  if (units <= 0 || entry.kind === 'DIGITAL') return { reservedUnits: 0, shortUnits: 0 }
  const parts = partsOf(entry)
  let k = units
  for (const p of parts) k = Math.min(k, Math.floor(book.available(p.productId) / p.perUnit))
  if (entry.kind === 'BUNDLE' && parts.length === 0) k = 0
  // Zestaw, którego brakuje wyłącznie przez składniki z przedsprzedaży: składnik, który sam jest na stanie, czeka razem
  // z nimi (brak z przedsprzedaży), a nie jako zwykły brak do decyzji. Gdy brakuje też zwykłego składnika, bez zmian.
  const zaMalo = parts.filter((p) => Math.floor(book.available(p.productId) / p.perUnit) < units)
  const czekaNaPrzedsprzedaz = entry.kind === 'BUNDLE' && zaMalo.length > 0 && zaMalo.every((p) => p.presale)
  for (const p of parts) {
    if (k > 0) await addReservation(tx, book, { orderId, orderLineId, productId: p.productId, qty: k * p.perUnit })
    if (units - k > 0 && p.presale) book.presalePoolChanged(p.productId)
    if (units - k > 0)
      await tx.shortage.create({
        data: {
          orderId,
          orderLineId,
          productId: p.productId,
          qtyBase: (units - k) * p.perUnit,
          state: opts.shortageState ?? 'OPEN',
          // brak z przedsprzedaży: znacznik części w chwili tworzenia braku (składnik zestawu: też gdy czeka na inne)
          presale: p.presale || czekaNaPrzedsprzedaz,
        },
      })
  }
  return { reservedUnits: k, shortUnits: units - k }
}

/**
 * Zmniejsza pozycję o `units`: najpierw zamyka „brakuje”, potem zwalnia rezerwację (spec 3.7).
 * Dla zestawu operuje na każdym składniku po `units × q`.
 */
export async function reduceUnits(
  tx: Tx,
  book: StockBook,
  orderLineId: string,
  entry: CatalogEntry,
  units: number,
  reason: string,
  now: Date,
): Promise<void> {
  for (const p of partsOf(entry)) {
    let left = units * p.perUnit
    const shortages = await tx.shortage.findMany({
      where: { orderLineId, productId: p.productId, state: { in: ['OPEN', 'SHIP_LATER'] } },
      orderBy: { createdAt: 'desc' },
    })
    for (const s of shortages) {
      if (left <= 0) break
      const take = Math.min(left, s.qtyBase)
      if (s.presale) book.presalePoolChanged(p.productId)
      if (take === s.qtyBase) await tx.shortage.update({ where: { id: s.id }, data: { state: 'CANCELLED', note: reason, resolvedAt: now } })
      else await tx.shortage.update({ where: { id: s.id }, data: { qtyBase: s.qtyBase - take } })
      left -= take
    }
    if (left <= 0) continue
    const res = await tx.reservation.findFirst({
      where: { orderLineId, productId: p.productId, warehouseId: book.warehouseId, state: 'ACTIVE' },
    })
    if (!res) throw new Error(`reduceUnits: brak ACTIVE dla pozycji ${orderLineId}`)
    const take = Math.min(left, res.qtyBase)
    if (take === res.qtyBase)
      await tx.reservation.update({ where: { id: res.id }, data: { state: 'RELEASED', releasedReason: reason, releasedAt: now } })
    else await tx.reservation.update({ where: { id: res.id }, data: { qtyBase: res.qtyBase - take } })
    book.change(p.productId, { reserved: -take })
    left -= take
    if (left > 0) throw new Error(`reduceUnits: za mało rezerwacji i braków na pozycji ${orderLineId}`)
  }
}

/** Zwalnia wszystkie ACTIVE rezerwacje zamówienia i zamyka otwarte „brakuje” (anulowanie, wygaśnięcie). */
export async function releaseOrder(tx: Tx, book: StockBook, orderId: string, reason: string, now: Date): Promise<number> {
  const active = await tx.reservation.findMany({ where: { orderId, state: 'ACTIVE', warehouseId: book.warehouseId } })
  for (const r of active) book.change(r.productId, { reserved: -r.qtyBase })
  if (active.length)
    await tx.reservation.updateMany({
      where: { id: { in: active.map((r) => r.id) } },
      data: { state: 'RELEASED', releasedReason: reason, releasedAt: now },
    })
  const presaleOpen = await tx.shortage.findMany({ where: { orderId, presale: true, state: { in: ['OPEN', 'SHIP_LATER'] } }, select: { productId: true } })
  for (const s of presaleOpen) book.presalePoolChanged(s.productId)
  await tx.shortage.updateMany({
    where: { orderId, state: { in: ['OPEN', 'SHIP_LATER'] } },
    data: { state: 'CANCELLED', resolvedAt: now, note: reason },
  })
  return active.reduce((s, r) => s + r.qtyBase, 0)
}

/** Produkty z aktywnymi rezerwacjami i otwartymi brakami zamówienia (do zablokowania przed zmianą). */
export async function productsOfOrder(tx: Tx, orderId: string): Promise<string[]> {
  const [r, s] = await Promise.all([
    tx.reservation.findMany({ where: { orderId, state: { in: ['ACTIVE', 'CONSUMING'] } }, select: { productId: true } }),
    tx.shortage.findMany({ where: { orderId, state: { in: ['OPEN', 'SHIP_LATER'] } }, select: { productId: true } }),
  ])
  return [...new Set([...r, ...s].map((x) => x.productId))]
}

/** Czy zamówienie ma jeszcze otwarte braki (flaga `brakuje`). */
export async function hasOpenShortage(tx: Tx, orderId: string): Promise<boolean> {
  return (await tx.shortage.count({ where: { orderId, state: { in: ['OPEN', 'SHIP_LATER'] } } })) > 0
}

/** Czy zamówienie ma otwarty brak z przedsprzedaży: takie zamówienie czeka na dostawę bez terminu oczekiwania. */
export async function hasOpenPresaleShortage(tx: Tx, orderId: string): Promise<boolean> {
  return (await tx.shortage.count({ where: { orderId, presale: true, state: { in: ['OPEN', 'SHIP_LATER'] } } })) > 0
}

/** Tryb przedsprzedaży ustawiony dla firmy (RLS: jedyny widoczny wiersz polityki); brak wiersza = „WAIT_ALL”. */
export async function trybPrzedsprzedazyFirmy(tx: Tx): Promise<TrybPrzedsprzedazy> {
  const row = await tx.reservationPolicy.findFirst({ select: { presaleSplitMode: true } })
  return row?.presaleSplitMode === 'SPLIT' ? 'SPLIT' : 'WAIT_ALL'
}

/** Tryb przedsprzedaży zamówienia: nadpisanie z flag, a bez niego ustawienie firmy (`trybFirmy` podany = bez odczytu). */
export async function trybPrzedsprzedazy(tx: Tx, order: Pick<Order, 'flags'>, trybFirmy?: TrybPrzedsprzedazy): Promise<TrybPrzedsprzedazy> {
  const wlasny = flagsOf(order).przedsprzedazTryb
  if (wlasny === 'WAIT_ALL' || wlasny === 'SPLIT') return wlasny
  return trybFirmy ?? (await trybPrzedsprzedazyFirmy(tx))
}

/** Odmowa pakowania zamówienia, które czeka na towar z przedsprzedaży. */
export const ODMOWA_PRZEDSPRZEDAZ = 'Zamówienie czeka na towar z przedsprzedaży. Spakujesz je, gdy towar wejdzie na stan.'

/**
 * Zamówienia, które czekają na towar z przedsprzedaży: mają otwarty brak (OPEN albo SHIP_LATER) z przedsprzedaży na
 * pozycji, o której obsługa nie zdecydowała „wyślij resztę”. Takiego zamówienia nie zbieramy ani nie pakujemy, dopóki
 * towar nie wejdzie na stan. Tryb („WAIT_ALL”/„SPLIT”) tu nie decyduje: steruje tylko automatem dosyłki, który w trybie
 * „SPLIT” przenosi brak do osobnej paczki (zamówienie główne przestaje wtedy czekać, czeka dosyłka).
 * `orderIds` pominięte = wszystkie zamówienia firmy; `statusy` zawęża do zamówień w podanych statusach (kolejka pakowania).
 */
export async function czekajaceNaPrzedsprzedaz(tx: Tx, orderIds?: string[], statusy?: readonly OrderStatus[]): Promise<Set<string>> {
  if (orderIds && !orderIds.length) return new Set()
  const braki = await tx.shortage.findMany({
    where: {
      presale: true,
      state: { in: ['OPEN', 'SHIP_LATER'] },
      ...(orderIds ? { orderId: { in: orderIds } } : {}),
      ...(statusy ? { order: { status: { in: [...statusy] } } } : {}),
    },
    select: { orderId: true, orderLineId: true },
  })
  if (!braki.length) return new Set()
  const decyzje = await tx.shortageDecision.findMany({
    where: { orderLineId: { in: [...new Set(braki.map((b) => b.orderLineId))] }, action: 'WYSLIJ_RESZTE', dryRun: false },
    select: { orderLineId: true },
  })
  const zwolnione = new Set(decyzje.map((d) => d.orderLineId))
  return new Set(braki.filter((b) => !zwolnione.has(b.orderLineId)).map((b) => b.orderId))
}

/** Czy to zamówienie czeka na towar z przedsprzedaży (patrz `czekajaceNaPrzedsprzedaz`). */
export async function czekaNaPrzedsprzedaz(tx: Tx, order: Pick<Order, 'id'>): Promise<boolean> {
  return (await czekajaceNaPrzedsprzedaz(tx, [order.id])).has(order.id)
}

/**
 * Po commicie zamówienia z otwartymi brakami przydział musi je zobaczyć, nawet jeśli `allocate` pominął to
 * zamówienie (blokada doradcza zajęta, spec 4.4 pkt 3c). Tanie: tylko gdy produkt ma wolny stan.
 */
export async function hintAllocate(tx: Tx, orderId: string, now: Date): Promise<void> {
  const rows = await tx.$queryRaw<{ productId: string }[]>`
    SELECT DISTINCT s."productId" FROM "Shortage" s
    JOIN "Stock" st ON st."productId" = s."productId" AND st."warehouseId" = ${DEFAULT_WAREHOUSE}
    JOIN "Order" o ON o.id = s."orderId"
    WHERE s."orderId" = ${orderId} AND s.state IN ('OPEN', 'SHIP_LATER') AND st.physical - st.reserved > 0
      AND o.status::text = ANY(${BEFORE_PICKING as string[]}::text[])`
  for (const r of rows) await tx.outboxEvent.create({ data: { kind: 'ALLOCATE', productId: r.productId, createdAt: now } })
}
