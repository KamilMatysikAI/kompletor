// host zapisu stanów a zakończenie oferty przy stanie 0 (kanały z ustawieniem „stanZerowy”, np. Allegro).
//   - przed wysłaniem: znacznik „zakończona przez Kompletor” z powiązania oferty (ChannelOffer.endedByZeroStockAt) idzie
//     do adaptera (wznawia tylko takie oferty); dobowy bezpiecznik: po N zakończeniach w 24 h (ustawienie konta,
//     domyślnie 100) kolejne oferty ze stanem 0 dostają `bezKonczenia` (adapter ich nie kończy), host wysyła alert;
//   - po wyniku: znacznik ustawiony przy zakończeniu, skasowany przy wznowieniu albo gdy oferta jest znowu aktywna; każde
//     zakończenie i wznowienie to wpis w dzienniku zmian (AuditLog, encja `OfertaStanZero`), z którego liczy się limit
//     i który pokazuje ekran konta;
//   - automatyczne wznawianie: flaga z pola oferty (ChannelOffer.autoResume), a gdy puste, z ustawienia konta
//     („wznawiajPoBrakuStanu”), także na koncie, które przy stanie 0 nie kończy ofert; adapter wznawia tylko ofertę
//     zakończoną przez kanał z braku stanu, host wpisuje wznowienie do dziennika („wznowiona automatycznie po powrocie
//     stanu”). Nieudane wznowienie = pozycja z `odstaw`, więc rdzeń wysyła alert KANAL_STAN_BLAD z numerem oferty.
//     Werdykt „nie wznawiać” (zakończona ręcznie albo nie wiadomo przez kogo) host zapamiętuje na powiązaniu oferty razem
//     z chwilą zakończenia (ChannelOffer.autoResumeSkipEndedAt), żeby adapter nie pytał kanału przy każdym zapisie.
//     Dobowy limit wznowień konta (ustawienie „limitWznowienDoba”, domyślnie jak limit zakończeń), liczony z dziennika:
//     ponad limit sama ilość i alert KANAL_LIMIT_WZNOWIEN.
// Błąd zapisu znacznika albo wpisu nie zmienia wyniku wysyłki (kanał już zmienił ofertę): trafia do logu workera.
// Bez danych klientów: numery ofert, ilości i akcje.
import type { Prisma, PrismaClient } from '@prisma/client'
import type { RodzajZmianyPublikacji, StockWriteItem, WriteOutcome } from '../adaptery/kontrakt'
import { KLUCZ_STAN_ZEROWY, KLUCZ_WZNAWIANIE, konczyPrzyZerze, limitWznowien, limitZakonczen, wznawianieOferty } from '../adaptery/stan-zerowy'
import type { ChannelAccount, PushItem } from '../rdzen/propagacja'
import { alert } from '../rdzen/stan'

type Db = PrismaClient | Prisma.TransactionClient

export const ENCJA_DZIENNIKA = 'OfertaStanZero'
const DOBA_MS = 24 * 3600_000
const label = (a: ChannelAccount) => `${a.channel}/${a.channelAccountId}`
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300)

/** Akcja w dzienniku (`after.akcja`) dla zmiany publikacji; null = bez wpisu. */
const AKCJA: Partial<Record<RodzajZmianyPublikacji, string>> = {
  ZAKONCZONA: 'zakonczona',
  WZNOWIONA: 'wznowiona',
  ZAKONCZONA_POZA: 'zakonczona-poza',
  WZNOWIONA_AUTO: 'wznowiona-auto',
  ZAKONCZONA_NIEZNANE: 'zakonczona-nieznane',
  WZNOWIENIE_LIMIT: 'wznowienie-limit',
}

/**
 * Wpisy informacyjne (oferta zostaje zakończona): ta sama oferta z tą samą akcją najwyżej raz na dobę, żeby każdy zapis
 * ilości zakończonej oferty z flagą wznawiania nie dopisywał kolejnego wiersza.
 */
const AKCJE_INFORMACYJNE = new Set(['zakonczona-poza', 'zakonczona-nieznane', 'wznowienie-limit'])
const AKCJA_WZNOWIENIA_AUTO = 'wznowiona-auto'

export const OPIS_AKCJI: Record<string, string> = {
  zakonczona: 'oferta zakończona: stan 0',
  wznowiona: 'oferta wznowiona',
  'zakonczona-poza': 'oferta zakończona poza Kompletorem: nie wznawiam',
  'wznowiona-auto': 'wznowiona automatycznie po powrocie stanu',
  'zakonczona-nieznane': 'oferta zakończona, nie wiadomo, kto ją zakończył: nie wznawiam',
  'wznowienie-limit': 'dobowy limit automatycznych wznowień wyczerpany: oferta zostaje zakończona',
}

/** Czy konto ma ustawienie zachowania przy stanie 0 (manifest adaptera) i je włączone. */
export function kontoKonczyPrzyZerze(config: Record<string, unknown>, polaManifestu: readonly { key: string }[] | null | undefined): boolean {
  return !!polaManifestu?.some((f) => f.key === KLUCZ_STAN_ZEROWY) && konczyPrzyZerze(config)
}

/** Czy konto potrafi automatycznie wznawiać oferty (pole w manifeście adaptera); samo włączenie: pole oferty albo konta. */
export function kontoObslugujeWznawianie(polaManifestu: readonly { key: string }[] | null | undefined): boolean {
  return !!polaManifestu?.some((f) => f.key === KLUCZ_WZNAWIANIE)
}

/** Ile ofert konta Kompletor zakończył w ostatnich 24 h (wpisy dziennika). */
export async function zakonczeniaDoby(db: Db, acc: ChannelAccount, now: Date): Promise<number> {
  return db.auditLog.count({ where: { entity: ENCJA_DZIENNIKA, entityId: label(acc), createdAt: { gte: new Date(now.getTime() - DOBA_MS) }, after: { path: ['akcja'], equals: 'zakonczona' } } })
}

/** Ile ofert konta Kompletor wznowił automatycznie w ostatnich 24 h (wpisy dziennika, także wznowienia w toku). */
export async function wznowieniaDoby(db: Db, acc: ChannelAccount, now: Date): Promise<number> {
  return db.auditLog.count({ where: { entity: ENCJA_DZIENNIKA, entityId: label(acc), createdAt: { gte: new Date(now.getTime() - DOBA_MS) }, after: { path: ['akcja'], equals: AKCJA_WZNOWIENIA_AUTO } } })
}

export interface PozycjeStanuZerowego {
  wi: StockWriteItem[]
  /** Pozycje ze stanem 0, którym bezpiecznik zabronił zakończenia (dla alertu). */
  zablokowane: string[]
  limit: number
  /** ile automatycznych wznowień zostało w dobowym limicie konta; brak = żadna pozycja nie ma flagi wznawiania. */
  wznowienZostalo?: number
  /** dobowy limit automatycznych wznowień konta (dla alertu). */
  limitWznowien?: number
}

/**
 * Pozycje dla adaptera: znacznik zakończenia z powiązania oferty, bezpiecznik dobowy i flaga automatycznego wznawiania
 * (`wznawianie` = konto ma to ustawienie w manifeście). Konto bez obu ustawień = pozycje jak dawniej. Błąd odczytu
 * znaczników albo dziennika = bezpiecznie: bez wznowień i bez zakończeń w tym przebiegu.
 */
export async function pozycjeDlaAdaptera(
  db: Db,
  acc: ChannelAccount,
  items: PushItem[],
  o: { konczy: boolean; wznawianie?: boolean; config: Record<string, unknown>; now: Date },
): Promise<PozycjeStanuZerowego> {
  const limit = limitZakonczen(o.config)
  const proste = items.map((i) => ({ offerExternalId: i.externalId, qty: i.targetQty }))
  if (!o.konczy && !o.wznawianie) return { wi: proste, zablokowane: [], limit }
  let znaczniki = new Map<string, Date>()
  let flagi = new Map<string, { autoResume: boolean | null; skipEndedAt: Date | null }>()
  let zostalo = 0
  let wznowienZostalo: number | undefined
  const limitW = limitWznowien(o.config)
  try {
    const rows = await db.channelOffer.findMany({ where: { id: { in: items.map((i) => i.offerId) } }, select: { id: true, endedByZeroStockAt: true, autoResume: true, autoResumeSkipEndedAt: true } })
    if (o.konczy) znaczniki = new Map(rows.filter((r) => r.endedByZeroStockAt).map((r) => [r.id, r.endedByZeroStockAt!]))
    if (o.wznawianie) flagi = new Map(rows.map((r) => [r.id, { autoResume: r.autoResume, skipEndedAt: r.autoResumeSkipEndedAt }]))
    if (o.konczy) zostalo = Math.max(0, limit - (await zakonczeniaDoby(db, acc, o.now)))
    // dobowy limit wznowień liczony tylko, gdy któraś pozycja może zostać wznowiona
    const ktorasZFlaga = o.wznawianie && items.some((i) => i.targetQty > 0 && flagi.has(i.offerId) && wznawianieOferty(flagi.get(i.offerId)!.autoResume, o.config))
    if (ktorasZFlaga) wznowienZostalo = Math.max(0, limitW - (await wznowieniaDoby(db, acc, o.now)))
  } catch (e) {
    console.warn(`[stan-zerowy] ${label(acc)}: odczyt znaczników albo dziennika nieudany, bez zakończeń i wznowień w tym przebiegu (${msg(e)})`)
    znaczniki = new Map()
    flagi = new Map()
    zostalo = 0
    wznowienZostalo = undefined
  }
  const zablokowane: string[] = []
  const wi = items.map((i): StockWriteItem => {
    const z = znaczniki.get(i.offerId)
    const f = flagi.get(i.offerId)
    // flaga tylko dla oferty, którą udało się odczytać (brak wiersza albo błąd odczytu = bez wznawiania)
    const wznawiaj = !!o.wznawianie && !!f && i.targetQty > 0 && wznawianieOferty(f.autoResume, o.config)
    const it: StockWriteItem = {
      offerExternalId: i.externalId,
      qty: i.targetQty,
      ...(z ? { zakonczonaPrzezNasAt: z.toISOString() } : {}),
      ...(wznawiaj ? { wznawiajPoBrakuStanu: true } : {}),
      // wznowienie dopiero po odczycie zamówień, który zaczął się po zakończeniu oferty; werdykt „nie wznawiać” z pamięci
      ...(wznawiaj && i.odczytZamowienAt ? { odczytZamowienAt: i.odczytZamowienAt } : {}),
      ...(wznawiaj && f?.skipEndedAt ? { bezWznowieniaEndedAt: f.skipEndedAt.toISOString() } : {}),
    }
    // oferta już zakończona przez nas nie zużywa limitu (adapter jej drugi raz nie kończy); bez kończenia przy 0 bez limitu
    if (o.konczy && i.targetQty === 0 && !z) {
      if (zostalo > 0) zostalo--
      else {
        it.bezKonczenia = true
        zablokowane.push(i.externalId)
      }
    }
    return it
  })
  return { wi, zablokowane, limit, ...(wznowienZostalo !== undefined ? { wznowienZostalo, limitWznowien: limitW } : {}) }
}

/**
 * Wynik → znaczniki na powiązaniach ofert, wpisy w dzienniku i alert bezpiecznika. Oferta po ofercie (błąd jednej nie
 * zatrzymuje reszty).
 */
export async function zapiszPublikacje(db: Db, acc: ChannelAccount, items: PushItem[], out: WriteOutcome, p: PozycjeStanuZerowego, now: Date): Promise<void> {
  const byExt = new Map(items.map((i) => [i.externalId, i]))
  const zmiany = out.publikacja ?? []
  // wpisy z ostatniej doby jednym zapytaniem na paczkę: informacyjne raz na dobę, wznowienie raz na referencję zapisu
  // (wznowienie w toku i jego potwierdzenie przy ponowieniu tej samej paczki to jedno wznowienie)
  const potrzebne = new Set(zmiany.map((z) => AKCJA[z.zmiana]).filter((a): a is string => !!a && (AKCJE_INFORMACYJNE.has(a) || a === AKCJA_WZNOWIENIA_AUTO)))
  let wpisane = new Set<string>()
  if (potrzebne.size)
    try {
      wpisane = await wpisyDoby(db, acc, [...potrzebne], now)
    } catch (e) {
      console.error(`[stan-zerowy] ${label(acc)}: odczyt dziennika z ostatniej doby nieudany, wpisy bez sprawdzenia powtórek: ${msg(e)}`)
    }
  let ponadLimit = 0
  for (const z of zmiany) {
    const i = byExt.get(z.offerExternalId)
    if (!i) continue
    if (z.zmiana === 'WZNOWIENIE_LIMIT') ponadLimit++
    try {
      if (z.zmiana === 'ZAKONCZONA') await db.channelOffer.update({ where: { id: i.offerId }, data: { endedByZeroStockAt: now } })
      else if (z.zmiana === 'WZNOWIONA' || z.zmiana === 'AKTYWNA' || z.zmiana === 'WZNOWIONA_AUTO') await db.channelOffer.updateMany({ where: { id: i.offerId, endedByZeroStockAt: { not: null } }, data: { endedByZeroStockAt: null } })
      // werdykt „nie wznawiać” dla tego zakończenia: adapter nie pyta kanału drugi raz, dopóki chwila zakończenia się nie zmieni
      // (pole poza wyzwalaczem rejestru synchronizacji, bo nie zmienia treści zapisu)
      // „nie wiadomo, kto zakończył” pamiętamy dopiero dla zakończenia starszego niż doba: świeża odpowiedź bez powodu
      // może być chwilowa, a zapamiętana zablokowałaby wznowienie na stałe
      const swiezeNieznane = z.zmiana === 'ZAKONCZONA_NIEZNANE' && !!z.endedAt && now.getTime() - Date.parse(z.endedAt) < DOBA_MS
      if ((z.zmiana === 'ZAKONCZONA_POZA' || z.zmiana === 'ZAKONCZONA_NIEZNANE') && !swiezeNieznane && z.endedAt && Number.isFinite(Date.parse(z.endedAt)))
        await db.channelOffer.update({ where: { id: i.offerId }, data: { autoResumeSkipEndedAt: new Date(z.endedAt) } })
      const akcja = AKCJA[z.zmiana]
      if (!akcja) continue
      const ref = akcja === AKCJA_WZNOWIENIA_AUTO ? out.reference : null
      const klucz = kluczWpisu(akcja, z.offerExternalId, ref)
      if ((AKCJE_INFORMACYJNE.has(akcja) || ref) && wpisane.has(klucz)) continue
      await db.auditLog.create({ data: { entity: ENCJA_DZIENNIKA, entityId: label(acc), actorId: 'system', after: { akcja, oferta: z.offerExternalId, offerId: i.offerId, ilosc: i.targetQty, ...(ref ? { ref } : {}) } } })
      wpisane.add(klucz)
    } catch (e) {
      console.error(`[stan-zerowy] ${label(acc)} oferta ${z.offerExternalId}: zapis zmiany publikacji (${z.zmiana}) nieudany: ${msg(e)}`)
    }
  }
  if (ponadLimit > 0) {
    const day = now.toISOString().slice(0, 10)
    try {
      await alert(
        db,
        'KANAL_LIMIT_WZNOWIEN',
        label(acc),
        `Kanał ${label(acc)}: dobowy limit automatycznych wznowień ofert (${p.limitWznowien ?? '?'}) wyczerpany. ${ponadLimit} ofert zakończonych z braku stanu dostało samą liczbę sztuk i zostaje zakończonych. Sprawdź stany (czy odczyt magazynu był poprawny); jeśli tak, podnieś limit w ustawieniach konta i kliknij „Wyślij stany ponownie”. Bez podniesienia limitu oferty wrócą przy kolejnych zapisach stanów, gdy w limicie zrobi się miejsce (limit liczy ostatnie 24 godziny).`,
        `limit-wznowien:${label(acc)}:${day}`,
      )
    } catch (e) {
      console.error(`[stan-zerowy] ${label(acc)}: alert limitu wznowień nieudany: ${msg(e)}`)
    }
  }
  if (p.zablokowane.length && out.kind !== 'OK') {
    const zatrzymane = new Set((out.failedItems ?? []).filter((f) => f.odstaw).map((f) => f.offerExternalId))
    const n = p.zablokowane.filter((id) => zatrzymane.has(id)).length
    if (n > 0) {
      const day = now.toISOString().slice(0, 10)
      try {
        await alert(
          db,
          'KANAL_LIMIT_ZAKONCZEN',
          label(acc),
          `Kanał ${label(acc)}: dobowy limit zakończeń ofert (${p.limit}) wyczerpany. ${n} ofert ze stanem 0 zostaje aktywnych ze starą liczbą sztuk i Kompletor ich nie ponawia. Sprawdź stany (czy odczyt magazynu był poprawny); jeśli tak, podnieś limit w ustawieniach konta i kliknij „Wyślij stany ponownie”.`,
          `limit-zakonczen:${label(acc)}:${day}`,
        )
      } catch (e) {
        console.error(`[stan-zerowy] ${label(acc)}: alert bezpiecznika nieudany: ${msg(e)}`)
      }
    }
  }
}

const kluczWpisu = (akcja: string, oferta: string, ref: string | null) => `${akcja}|${oferta}|${ref ?? ''}`

/** Wpisy dziennika konta z ostatniej doby o podanych akcjach jako klucze (akcja, oferta, referencja wznowienia). */
async function wpisyDoby(db: Db, acc: ChannelAccount, akcje: string[], now: Date): Promise<Set<string>> {
  const rows = await db.auditLog.findMany({
    where: { entity: ENCJA_DZIENNIKA, entityId: label(acc), createdAt: { gte: new Date(now.getTime() - DOBA_MS) }, OR: akcje.map((a) => ({ after: { path: ['akcja'], equals: a } })) },
    select: { after: true },
  })
  const out = new Set<string>()
  for (const r of rows) {
    const a = (r.after && typeof r.after === 'object' && !Array.isArray(r.after) ? r.after : {}) as Record<string, unknown>
    if (typeof a['akcja'] !== 'string' || typeof a['oferta'] !== 'string') continue
    out.add(kluczWpisu(a['akcja'], a['oferta'], a['akcja'] === AKCJA_WZNOWIENIA_AUTO ? (typeof a['ref'] === 'string' ? a['ref'] : null) : null))
  }
  return out
}

export interface WpisDziennika {
  kiedy: Date
  oferta: string
  opis: string
}

/** Ostatnie zakończenia i wznowienia ofert konta (ekran konta) i liczba zakończeń w 24 h. */
export async function dziennikStanuZerowego(db: Db, acc: ChannelAccount, now: Date, take = 10): Promise<{ wpisy: WpisDziennika[]; zakonczone24h: number; zakonczoneTeraz: number }> {
  const [rows, zakonczone24h, zakonczoneTeraz] = await Promise.all([
    db.auditLog.findMany({ where: { entity: ENCJA_DZIENNIKA, entityId: label(acc) }, orderBy: { createdAt: 'desc' }, take, select: { createdAt: true, after: true } }),
    zakonczeniaDoby(db, acc, now),
    db.channelOffer.count({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId, endedByZeroStockAt: { not: null } } }),
  ])
  const wpisy = rows.map((r) => {
    const a = (r.after && typeof r.after === 'object' && !Array.isArray(r.after) ? r.after : {}) as Record<string, unknown>
    const akcja = typeof a['akcja'] === 'string' ? a['akcja'] : ''
    return { kiedy: r.createdAt, oferta: typeof a['oferta'] === 'string' ? a['oferta'] : '', opis: OPIS_AKCJI[akcja] ?? akcja }
  })
  return { wpisy, zakonczone24h, zakonczoneTeraz }
}
