// Automatyczne wznawianie ofert zakończonych przez kanał z braku stanu: włączenie ustawienia ma zadziałać
// od razu także dla ofert, które już stoją zakończone przy stanie dodatnim. Sam przełącznik nie zmienia stanu, więc bez
// tego żaden zapis by nie poszedł (rejestr synchronizacji pomija treść jak w ostatnim zapisie, a nowego joba nie ma).
// Tu: wymuszone joby stanu (jak nocna pełna synchronizacja, lib/rdzen/propagacja.ts `fullSyncChannel`) dla ofert konta
// z dodatnim ostatnio wysłanym stanem. Adapter przy takim zapisie czyta publikację oferty i wznawia tylko ofertę
// zakończoną przez kanał z braku stanu. Noc i tak wymusza joby wszystkich aktywnych ofert, więc błąd tutaj tylko opóźnia
// wznowienie do nocy.
// Bez danych klientów: identyfikatory ofert i ilości.
import type { Prisma, PrismaClient } from '@prisma/client'
import { KLUCZ_WZNAWIANIE, limitWznowien, wznawianieOferty, wznawiaPoBrakuStanu } from '../adaptery/stan-zerowy'
import type { AdapterRegistry } from '../adaptery/rejestr'
import { zakonczonaPozniej } from '../adaptery/allegro-zapis'
import { kontoObslugujeWznawianie, zlecenieWazne } from './stan-zerowy-host'
import type { ChannelAccount } from '../rdzen/propagacja'

type Db = PrismaClient | Prisma.TransactionClient

export class WznawianieError extends Error {}

/**
 * Wymusza zapis stanu ofert konta z dodatnim ostatnio wysłanym stanem, dla których wznawianie jest włączone (pole
 * oferty, a gdy puste, ustawienie konta z `config`). `offerIds` zawęża do wskazanych ofert. Istniejący job dostaje
 * `force` (termin i cel bez zmian, więc job odstawiony po błędzie nie rusza przed czasem), brakujący powstaje z bieżącym
 * `lastPushedQty`. Zwraca liczbę jobów.
 */
export async function wymusZapisWznawiania(db: Db, acc: ChannelAccount, o: { config: Record<string, unknown>; offerIds?: string[]; now?: Date }): Promise<number> {
  const now = o.now ?? new Date()
  const offers = await db.channelOffer.findMany({
    // produkty cyfrowe pomijane jak w pełnej synchronizacji (fullSyncChannel): ich stanów Kompletor nie wysyła
    where: { channel: acc.channel, channelAccountId: acc.channelAccountId, active: true, needsApproval: false, lastPushedQty: { gt: 0 }, product: { kind: { not: 'DIGITAL' } }, ...(o.offerIds ? { id: { in: o.offerIds } } : {}) },
    select: { id: true, lastPushedQty: true, autoResume: true },
  })
  const ids = offers.filter((x) => wznawianieOferty(x.autoResume, o.config)).map((x) => x.id)
  if (!ids.length) return 0
  // werdykt „nie wznawiać” przy ofercie zakończonej przez Kompletor mógł zapaść bez flagi wznawiania, czyli bez wiedzy,
  // kto ją zakończył potem (lib/adaptery/allegro-zapis.ts, gałąź bez flagi); po włączeniu adapter pyta kanał od nowa
  await db.channelOffer.updateMany({ where: { id: { in: ids }, endedByZeroStockAt: { not: null }, autoResumeSkipEndedAt: { not: null } }, data: { autoResumeSkipEndedAt: null } })
  await wymusJobyStanu(
    db,
    acc,
    offers.filter((x) => ids.includes(x.id)),
    now,
  )
  return ids.length
}

/**
 * Wymuszone joby stanu dla ofert (jak nocna pełna synchronizacja): istniejący job dostaje `force` (termin i cel bez zmian),
 * brakujący powstaje z ostatnio wysłanym stanem. Oferty bez `lastPushedQty` pomijane. `teraz` (polecenie człowieka dla
 * jednej oferty, „Wznów teraz”): istniejący job także od razu i z wyzerowanymi próbami, jak „Wyślij stany ponownie”.
 */
export async function wymusJobyStanu(db: Db, acc: ChannelAccount, offers: { id: string; lastPushedQty: number | null }[], now: Date, o: { teraz?: boolean } = {}): Promise<void> {
  const z = offers.filter((x) => x.lastPushedQty !== null)
  if (!z.length) return
  const ids = z.map((x) => x.id)
  const istniejace = new Set((await db.stockSyncJob.findMany({ where: { offerId: { in: ids } }, select: { offerId: true } })).map((j) => j.offerId))
  if (istniejace.size) await db.stockSyncJob.updateMany({ where: { offerId: { in: [...istniejace] } }, data: { force: true, ...(o.teraz ? { nextAttemptAt: now, attempts: 0 } : {}) } })
  const brak = z.filter((x) => !istniejace.has(x.id))
  if (brak.length)
    await db.stockSyncJob.createMany({
      data: brak.map((x) => ({ offerId: x.id, channel: acc.channel, channelAccountId: acc.channelAccountId, targetQty: x.lastPushedQty!, sourceVersion: 0, computedAt: now, firstChangeAt: now, nextAttemptAt: now, force: true })),
      skipDuplicates: true,
    })
}

/**
 * Ustawienie automatycznego wznawiania jednej oferty: true / false / null (= jak konto). Wpis w historii zmian oferty;
 * gdy po zmianie wznawianie jest włączone, wymuszony zapis stanu (oferta zakończona przy stanie dodatnim wraca od razu,
 * nie dopiero w nocy). Zmiana pola kasuje też skrót rejestru tej oferty (wyzwalacz w bazie). Ta sama wartość = bez zapisu.
 */
export async function ustawWznawianieOferty(db: PrismaClient, offerId: string, wartosc: boolean | null, o: { actorId: string; now?: Date }): Promise<'ZMIENIONO' | 'BEZ_ZMIAN'> {
  const oferta = await db.channelOffer.findFirst({ where: { id: offerId }, select: { id: true, channel: true, channelAccountId: true, externalId: true, autoResume: true } })
  if (!oferta) throw new WznawianieError('Nie ma takiej oferty')
  if (oferta.autoResume === wartosc) return 'BEZ_ZMIAN'
  const acc: ChannelAccount = { channel: oferta.channel, channelAccountId: oferta.channelAccountId }
  await db.$transaction(async (tx) => {
    await tx.channelOffer.update({ where: { id: offerId }, data: { autoResume: wartosc } })
    await tx.auditLog.create({ data: { entity: 'ChannelOffer', entityId: offerId, actorId: o.actorId, before: { autoResume: oferta.autoResume }, after: { autoResume: wartosc, oferta: oferta.externalId } } })
  })
  try {
    const cfg = await db.channelConfig.findFirst({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId }, select: { config: true } })
    const config = cfg?.config && typeof cfg.config === 'object' && !Array.isArray(cfg.config) ? (cfg.config as Record<string, unknown>) : {}
    await wymusZapisWznawiania(db, acc, { config, offerIds: [offerId], ...(o.now ? { now: o.now } : {}) })
  } catch (e) {
    // ustawienie zapisane; zapis stanu dogoni nocna pełna synchronizacja
    console.warn(`[wznawianie] ${acc.channel}/${acc.channelAccountId} oferta ${oferta.externalId}: wymuszenie zapisu nieudane (${e instanceof Error ? e.message.slice(0, 300) : String(e)})`)
  }
  return 'ZMIENIONO'
}

export interface PodgladWznawiania {
  /**
   * najwyżej tyle ofert wróci do sprzedaży po włączeniu: powiązane i aktywne w Kompletorze, z dodatnim ostatnio wysłanym
   * stanem, z wznawianiem włączonym (pole oferty albo konto po włączeniu) i według ostatniego odczytu ofert konta
   * nieaktywne w kanale, bez znacznika „zakończona przez Kompletor” i bez zapamiętanego werdyktu „nie wznawiać”.
   * Górna granica: powód zakończenia (`endedBy`) zna tylko kanał, więc wrócą z nich jedynie oferty zakończone z braku stanu.
   */
  najwyzej: number
  /** dobowy limit automatycznych wznowień konta: tyle najwyżej wróci w ciągu 24 h, reszta w kolejnych dobach. */
  limitDoby: number
}

/**
 * Podgląd przed włączeniem automatycznego wznawiania na koncie (panel konta): liczba ofert, które mogą wrócić, policzona
 * z danych lokalnych, bez pytania kanału (jedno zapytanie COUNT w bazie, `zakonczoneZeStanem`). `config` = konfiguracja
 * konta; liczone tak, jakby ustawienie konta było włączone (pole oferty `false` dalej wyłącza). Oferta bez odczytu
 * w kanale (brak wiersza ChannelOfferRead) albo ze statusem innym niż zakończona (szkic) nie jest liczona.
 */
export async function podgladWznawiania(db: Db, acc: ChannelAccount, o: { config: Record<string, unknown> }): Promise<PodgladWznawiania> {
  const z = await zakonczoneZeStanem(db, acc, { config: o.config, konczy: false, limit: 0 })
  return { najwyzej: z.podglad, limitDoby: limitWznowien(o.config) }
}

// ─── Panel: przełącznik przy ofercie, ustawienie konta, oferty zakończone przy stanie dodatnim ────────────

/** Ustawienie wznawiania z formularza: „konto” (null, jak konto), „tak”, „nie”. Inna wartość = błąd. */
export function wartoscWznawiania(v: unknown): boolean | null {
  if (v === 'konto') return null
  if (v === 'tak') return true
  if (v === 'nie') return false
  throw new WznawianieError('Nieznane ustawienie wznawiania.')
}

/** Ustawienie oferty jako wartość formularza (odwrotność `wartoscWznawiania`). */
export const poleWznawiania = (v: boolean | null): 'konto' | 'tak' | 'nie' => (v === null ? 'konto' : v ? 'tak' : 'nie')

/** Wynik dla oferty i tekst do panelu: „jak konto: włączone”, „tak”, „nie”. */
export function opisWznawiania(poleOferty: boolean | null, kontoWlaczone: boolean): { wynik: boolean; tekst: string } {
  if (poleOferty === null) return { wynik: kontoWlaczone, tekst: `jak konto: ${kontoWlaczone ? 'włączone' : 'wyłączone'}` }
  return { wynik: poleOferty, tekst: poleOferty ? 'tak' : 'nie' }
}

const klucz = (a: ChannelAccount) => `${a.channel}.${a.channelAccountId}`

/**
 * Konta, które potrafią automatycznie wznawiać oferty (pole `wznawiajPoBrakuStanu` w manifeście adaptera konta), z
 * ustawieniem konta. Klucz mapy jak `kodKonta` (kanał i numer konta po kropce). Konta bez tej zdolności w mapie nie ma: przy ich
 * ofertach panel nie pokazuje przełącznika.
 */
export async function wznawianieKont(db: Db, registry: AdapterRegistry, konta?: ChannelAccount[]): Promise<Map<string, { wlaczone: boolean }>> {
  const rows = await db.channelConfig.findMany({
    where: konta ? { OR: konta.map((k) => ({ channel: k.channel, channelAccountId: k.channelAccountId })) } : {},
    select: { channel: true, channelAccountId: true, adapterKey: true, config: true },
  })
  const out = new Map<string, { wlaczone: boolean }>()
  for (const r of rows) {
    if (!kontoObslugujeWznawianie(registry.get(r.adapterKey)?.manifest.config)) continue
    const config = r.config && typeof r.config === 'object' && !Array.isArray(r.config) ? (r.config as Record<string, unknown>) : {}
    out.set(klucz(r), { wlaczone: wznawiaPoBrakuStanu(config) })
  }
  return out
}

/**
 * Przełącznik na karcie produktu (Powiązania): oferta musi należeć do produktu, a konto mieć zdolność wznawiania.
 * Dalej jak `ustawWznawianieOferty` (historia zmian oferty, wymuszony zapis stanu przy włączeniu). Zwraca tekst wyniku.
 */
export async function ustawWznawianieOfertyProduktu(
  db: PrismaClient,
  registry: AdapterRegistry,
  w: { productId: string; offerId: unknown; wartosc: unknown; actorId: string; now?: Date },
): Promise<{ info: string; zmieniono: boolean }> {
  const offerId = typeof w.offerId === 'string' && /^[a-z0-9]{1,40}$/i.test(w.offerId) ? w.offerId : null
  if (!offerId) throw new WznawianieError('Nie ma takiej oferty.')
  const wartosc = wartoscWznawiania(w.wartosc)
  const o = await db.channelOffer.findFirst({ where: { id: offerId, productId: w.productId }, select: { channel: true, channelAccountId: true, externalId: true } })
  if (!o) throw new WznawianieError('Ta oferta nie jest powiązana z tym produktem.')
  const konto = (await wznawianieKont(db, registry, [o])).get(klucz(o))
  if (!konto) throw new WznawianieError('To konto nie wznawia ofert automatycznie.')
  const wynik = await ustawWznawianieOferty(db, offerId, wartosc, { actorId: w.actorId, ...(w.now ? { now: w.now } : {}) })
  const opis = opisWznawiania(wartosc, konto.wlaczone)
  if (wynik === 'BEZ_ZMIAN') return { info: `Bez zmian: wznawianie oferty ${o.externalId} ${opis.tekst}.`, zmieniono: false }
  return {
    info: opis.wynik
      ? `Oferta ${o.externalId}: wznawianie ${opis.tekst}. Gdy kanał zakończy ją z braku stanu, Kompletor wznowi ją po powrocie stanu.`
      : `Oferta ${o.externalId}: wznawianie ${opis.tekst}. Kompletor nie wznowi jej automatycznie.`,
    zmieniono: true,
  }
}

export type PowodZakonczenia = 'KOMPLETOR' | 'POZNIEJ_INNY' | 'NIE_WZNAWIAC' | 'NIEZNANY'

export interface OfertaZakonczonaZeStanem {
  id: string
  externalId: string
  nazwa: string | null
  productId: string | null
  /** ostatnio wysłany stan (> 0) */
  stan: number
  /**
   * KOMPLETOR = zakończył Kompletor przy stanie 0 na koncie, które kończy oferty (adapter wznowi przy najbliższym zapisie);
   * POZNIEJ_INNY = zakończył Kompletor, ale potem zakończył ją ktoś inny (werdykt „nie wznawiać”, adapter nie wznowi);
   * NIE_WZNAWIAC = zapamiętany werdykt (zakończona ręcznie albo nie wiadomo przez kogo); NIEZNANY = powód zna tylko kanał
   */
  powod: PowodZakonczenia
  /** ustawienie oferty: jak konto / tak / nie */
  ustawienie: 'konto' | 'tak' | 'nie'
  /** czy automatyczne wznawianie dotyczy tej oferty (pole oferty albo konta) */
  wznawianie: boolean
  /** tekst do panelu: powód i to, co Kompletor zrobi przy najbliższym zapisie */
  opis: string
  zakonczonaAt: Date | null
  /** „Wznów teraz” zlecone, ważne (30 min) i czeka na zapis stanu (ChannelOffer.manualResumeAt) */
  zlecone: boolean
}

/**
 * Powód zakończenia z danych lokalnych, tak jak go rozstrzyga adapter przy zapisie stanu (lib/adaptery/allegro-zapis.ts):
 * znacznik Kompletora liczy się tylko na koncie, które kończy oferty; werdykt „nie wznawiać” późniejszy niż nasze
 * zakończenie (ponad tolerancję) = ofertę zakończył potem ktoś inny i adapter jej nie wznowi.
 */
export function powodZakonczenia(r: { endedByZeroStockAt: Date | null; autoResumeSkipEndedAt: Date | null }, konczy: boolean): PowodZakonczenia {
  const nasze = konczy ? r.endedByZeroStockAt : null
  const werdykt = r.autoResumeSkipEndedAt
  if (nasze) return werdykt && zakonczonaPozniej(werdykt.toISOString(), nasze.toISOString()) ? 'POZNIEJ_INNY' : 'KOMPLETOR'
  return werdykt ? 'NIE_WZNAWIAC' : 'NIEZNANY'
}

/** Tekst przy ofercie na liście „zakończone, choć mają stan”: powód i co Kompletor zrobi przy najbliższym zapisie stanów. */
export function opisZakonczonej(powod: PowodZakonczenia, ustawienie: 'konto' | 'tak' | 'nie', kontoWlaczone: boolean): string {
  if (powod === 'KOMPLETOR') return 'zakończył Kompletor przy stanie 0: wznowi ją przy najbliższym zapisie stanów.'
  const wlasne = ustawienie === 'nie' ? ' Wznawianie tej oferty ustawione na „nie”.' : ''
  if (powod === 'POZNIEJ_INNY') return `zakończył Kompletor, a potem ktoś inny (np. ręcznie w sklepie): Kompletor sam jej nie wznowi.${wlasne}`
  if (powod === 'NIE_WZNAWIAC') return `zakończona ręcznie albo nie wiadomo przez kogo: Kompletor sam jej nie wznowi.${wlasne}`
  if (ustawienie === 'nie') return 'powód nieznany. Wznawianie tej oferty ustawione na „nie”: Kompletor sam jej nie wznowi.'
  if (ustawienie === 'tak') return 'powód nieznany. Wznawianie tej oferty: „tak”, więc Kompletor wznowi ją, jeśli sklep zakończył ją z braku stanu.'
  return kontoWlaczone
    ? 'powód nieznany. Kompletor wznowi ją, jeśli sklep zakończył ją z braku stanu.'
    : 'powód nieznany. Wznawianie na koncie wyłączone: Kompletor sam jej nie wznowi.'
}

type WierszZakonczonej = {
  id: string
  externalId: string
  productId: string | null
  lastPushedQty: number | null
  autoResume: boolean | null
  endedByZeroStockAt: Date | null
  autoResumeSkipEndedAt: Date | null
  manualResumeAt: Date | null
  name: string | null
}

/**
 * Oferty konta, które według ostatniego odczytu ofert stoją zakończone w kanale, choć Kompletor wysłał na nie stan
 * większy niż 0 (lista na ekranie konta), z liczbą wszystkich i podglądem „najwyżej tyle wróci po włączeniu wznawiania
 * na koncie”. Liczy baza: jedno zapytanie z LIMIT po wiersze i jedno COUNT ze zliczeniem warunkowym, bez wczytywania
 * odczytów ofert do pamięci. Zakończona = odczyt nieaktywny ze statusem kanału ENDED; odczyt bez statusu (kanał go nie
 * podaje albo odczyt sprzed jego zapisu) liczy się jak dawniej, szkic (INACTIVE) i oferta w trakcie aktywacji nie.
 * Produkty cyfrowe pominięte (Kompletor nie wysyła ich stanów). Dane lokalne: odczyt ofert może być sprzed kilku godzin.
 */
export async function zakonczoneZeStanem(
  db: Db,
  acc: ChannelAccount,
  o: { config: Record<string, unknown>; konczy: boolean; limit?: number; now?: Date },
): Promise<{ oferty: OfertaZakonczonaZeStanem[]; wszystkich: number; podglad: number }> {
  // FROM/WHERE jest wpisany w oba zapytania (szablon $queryRaw z parametrami, bez sklejania fragmentów SQL,
  // których strażnik sesji nie dopuszcza); zmiana warunku = zmiana w obu miejscach
  const limit = Math.min(Math.max(o.limit ?? 20, 0), 200)
  const [licz, rows] = await Promise.all([
    // podgląd jak przy włączonym koncie: bez naszego znacznika, bez werdyktu „nie wznawiać”, oferta nie ustawiona na „nie”
    db.$queryRaw<{ wszystkich: number; podglad: number }[]>`
      SELECT count(*)::int AS wszystkich,
        (count(*) FILTER (WHERE o."endedByZeroStockAt" IS NULL AND o."autoResumeSkipEndedAt" IS NULL AND o."autoResume" IS DISTINCT FROM false))::int AS podglad
        FROM "ChannelOffer" o
        JOIN "ChannelOfferRead" r ON r."organizationId" = o."organizationId" AND r.channel = o.channel AND r."channelAccountId" = o."channelAccountId" AND r."externalId" = o."externalId"
        JOIN "Product" p ON p.id = o."productId"
        WHERE o.channel = ${acc.channel}::"Channel" AND o."channelAccountId" = ${acc.channelAccountId}
          AND o.active AND NOT o."needsApproval" AND o."lastPushedQty" > 0 AND p.kind::text <> 'DIGITAL'
          AND r.active = false AND (r."channelStatus" IS NULL OR r."channelStatus" = 'ENDED')`,
    limit
      ? db.$queryRaw<WierszZakonczonej[]>`
      SELECT o.id, o."externalId", o."productId", o."lastPushedQty", o."autoResume", o."endedByZeroStockAt", o."autoResumeSkipEndedAt", o."manualResumeAt", r.name
        FROM "ChannelOffer" o
        JOIN "ChannelOfferRead" r ON r."organizationId" = o."organizationId" AND r.channel = o.channel AND r."channelAccountId" = o."channelAccountId" AND r."externalId" = o."externalId"
        JOIN "Product" p ON p.id = o."productId"
        WHERE o.channel = ${acc.channel}::"Channel" AND o."channelAccountId" = ${acc.channelAccountId}
          AND o.active AND NOT o."needsApproval" AND o."lastPushedQty" > 0 AND p.kind::text <> 'DIGITAL'
          AND r.active = false AND (r."channelStatus" IS NULL OR r."channelStatus" = 'ENDED')
      ORDER BY o."lastPushedQty" DESC, o."externalId" ASC
      LIMIT ${limit}`
      : Promise.resolve([] as WierszZakonczonej[]),
  ])
  const kontoWlaczone = wznawiaPoBrakuStanu(o.config)
  return {
    wszystkich: licz[0]?.wszystkich ?? 0,
    podglad: licz[0]?.podglad ?? 0,
    oferty: rows.map((r) => {
      const powod = powodZakonczenia(r, o.konczy)
      const ustawienie = poleWznawiania(r.autoResume)
      return {
        id: r.id,
        externalId: r.externalId,
        nazwa: r.name,
        productId: r.productId,
        stan: r.lastPushedQty ?? 0,
        powod,
        ustawienie,
        wznawianie: wznawianieOferty(r.autoResume, o.config),
        opis: opisZakonczonej(powod, ustawienie, kontoWlaczone),
        zakonczonaAt: r.endedByZeroStockAt ?? r.autoResumeSkipEndedAt ?? null,
        // tylko ważne zlecenie (przeterminowane nie wznowi, przycisk wraca)
        zlecone: zlecenieWazne(r.manualResumeAt, o.now ?? new Date()),
      }
    }),
  }
}

const forma = (n: number, jeden: string, kilka: string, wiele: string) => (n === 1 ? jeden : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? kilka : wiele)

/** Liczebnik ofert: „1 oferta”, „2 oferty”, „5 ofert”. */
export const ofert = (n: number) => `${n} ${forma(n, 'oferta', 'oferty', 'ofert')}`

/** Zdanie o ofertach z własnym ustawieniem (ekran konta), np. „Własne ustawienie ma 2 oferty: 1 wznawiana zawsze, 1 nigdy.” */
export function zdanieWlasnychUstawien(tak: number, nie: number): string | null {
  if (tak + nie <= 0) return null
  const czesci = [tak ? `${tak} ${forma(tak, 'wznawiana', 'wznawiane', 'wznawianych')} zawsze` : null, nie ? `${nie} nigdy` : null].filter(Boolean)
  return `Własne ustawienie ma ${ofert(tak + nie)}: ${czesci.join(', ')}.`
}

/** Ile ofert konta ma własne ustawienie wznawiania (tak / nie) zamiast „jak konto”. */
export async function ofertyZWlasnymWznawianiem(db: Db, acc: ChannelAccount): Promise<{ tak: number; nie: number }> {
  const w = { channel: acc.channel, channelAccountId: acc.channelAccountId, active: true }
  const [tak, nie] = await Promise.all([db.channelOffer.count({ where: { ...w, autoResume: true } }), db.channelOffer.count({ where: { ...w, autoResume: false } })])
  return { tak, nie }
}
