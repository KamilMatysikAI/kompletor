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
//   - wznowienie w toku (kanał przyjął komendę, wynik po oknie odpytywania): wpis od razu z uczciwą treścią („polecenie
//     przyjęte przez sklep, wynik za chwilę”, `wToku` we wpisie); znacznik i zlecenie zostają do potwierdzenia przy
//     ponowieniu. Wpisy wznowień najwyżej raz na (akcja, oferta) w oknie OKNO_POWTORKI_MS (ponowienie może nieść inną
//     paczkę, czyli inną referencję), dla „Wznów teraz” raz na zlecenie. Odmowa kanału po czasie = wpis odmowy z powodem;
//   - „Wznów teraz” (ChannelOffer.manualResumeAt, zlecenie z ekranu konta, lib/kanaly/zapis-host.ts
//     `zlecWznowienieReczne`): pozycja dostaje `wznowRecznie`; po rozstrzygnięciu (wznowiona, zbędna, odmowa kanału)
//     host kasuje zlecenie i wpisuje wynik do dziennika. Zlecenie ważne WAZNOSC_ZLECENIA_MS: starsze nie wznawia, host
//     kasuje je przy najbliższym zapisie stanu oferty z wpisem „wygasło, nic nie zmieniono”.
// Błąd zapisu znacznika albo wpisu nie zmienia wyniku wysyłki (kanał już zmienił ofertę): trafia do logu workera.
// Bez danych klientów: numery ofert, ilości i akcje.
import type { Prisma, PrismaClient } from '@prisma/client'
import type { RodzajZmianyPublikacji, StockWriteItem, WriteOutcome } from '../adaptery/kontrakt'
import { KLUCZ_STAN_ZEROWY, KLUCZ_WZNAWIANIE, konczyPrzyZerze, LIMIT_ZAKONCZEN_WYCZERPANY, limitWznowien, limitZakonczen, wznawianieOferty } from '../adaptery/stan-zerowy'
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
  WZNOWIONA_RECZNIE: 'wznowiona-recznie',
  WZNOWIENIE_RECZNE_ZBEDNE: 'wznowienie-reczne-zbedne',
  WZNOWIENIE_ODMOWA: 'wznowienie-odmowa',
}

/** Okno, w którym ten sam wpis wznowienia tej samej oferty nie powtarza się (ponowienie po wznowieniu w toku). */
export const OKNO_POWTORKI_MS = 15 * 60_000
/** Ważność zlecenia „Wznów teraz”: starsze nie wznawia (worker mógł je zgubić; człowiek nie kontroluje już chwili). */
export const WAZNOSC_ZLECENIA_MS = 30 * 60_000
/** Czy zlecenie „Wznów teraz” z tej chwili jest jeszcze ważne. */
export const zlecenieWazne = (at: Date | null | undefined, now: Date): at is Date => !!at && now.getTime() - at.getTime() < WAZNOSC_ZLECENIA_MS

/**
 * Wpisy informacyjne (oferta zostaje zakończona): ta sama oferta z tą samą akcją najwyżej raz na dobę, żeby każdy zapis
 * ilości zakończonej oferty z flagą wznawiania nie dopisywał kolejnego wiersza.
 */
const AKCJE_INFORMACYJNE = new Set(['zakonczona-poza', 'zakonczona-nieznane', 'wznowienie-limit'])
const AKCJA_WZNOWIENIA_AUTO = 'wznowiona-auto'
/** „Wznów teraz” zlecone z ekranu konta (wpis z użytkownikiem); z tych wpisów liczy się dobowy limit ręcznych wznowień. */
export const AKCJA_WZNOWIENIA_ZLECONEGO = 'wznowienie-reczne-zlecone'
/**
 * Wznowienia (także w toku) i ich odmowy: najwyżej raz na (akcja, oferta) w oknie OKNO_POWTORKI_MS (wznowienie w toku
 * i jego potwierdzenie przy ponowieniu, także w innej paczce, to jedno wznowienie; limit automatycznych nie liczy dwa razy).
 */
const AKCJE_WZNOWIEN = new Set(['wznowiona', AKCJA_WZNOWIENIA_AUTO, 'wznowienie-odmowa'])
/** Rozstrzygnięcia „Wznów teraz”: najwyżej raz na zlecenie (wpis nowszy niż chwila zlecenia). */
const AKCJE_ZLECENIA = new Set(['wznowiona-recznie', 'wznowienie-reczne-zbedne', 'wznowienie-reczne-odmowa', 'wznowienie-reczne-wygaslo'])

export const OPIS_AKCJI: Record<string, string> = {
  zakonczona: 'oferta zakończona: stan 0',
  wznowiona: 'oferta wznowiona',
  'zakonczona-poza': 'oferta zakończona poza Kompletorem: nie wznawiam',
  'wznowiona-auto': 'wznowiona automatycznie po powrocie stanu',
  'zakonczona-nieznane': 'oferta zakończona, nie wiadomo, kto ją zakończył: nie wznawiam',
  'wznowienie-limit': 'dobowy limit automatycznych wznowień wyczerpany: oferta zostaje zakończona',
  'wznowienie-odmowa': 'sklep odmówił wznowienia oferty, zostaje zakończona',
  [AKCJA_WZNOWIENIA_ZLECONEGO]: '„Wznów teraz”: zlecone, wznowienie przy najbliższym zapisie stanów',
  'wznowiona-recznie': 'wznowiona ręcznie z Kompletora („Wznów teraz”)',
  'wznowienie-reczne-zbedne': '„Wznów teraz”: oferta nie była zakończona albo stan spadł do 0, nic nie zmieniono',
  'wznowienie-reczne-odmowa': '„Wznów teraz”: sklep odmówił wznowienia',
  'wznowienie-reczne-wygaslo': '„Wznów teraz” wygasło (30 min bez zapisu stanu), nic nie zmieniono',
}

/** Treść wpisu, gdy sklep przyjął polecenie wznowienia, a wyniku jeszcze nie ma (`wToku` we wpisie). */
const OPIS_W_TOKU: Record<string, string> = {
  wznowiona: 'polecenie wznowienia przyjęte przez sklep, wynik za chwilę',
  'wznowiona-auto': 'wznowienie automatyczne po powrocie stanu: polecenie przyjęte przez sklep, wynik za chwilę',
  'wznowiona-recznie': '„Wznów teraz”: polecenie wznowienia przyjęte przez sklep, wynik za chwilę',
}

/** Zlecenie wygasło, choć sklep przyjął wcześniej polecenie wznowienia (`poPrzyjeciu` we wpisie). */
const OPIS_WYGASLO_PO_PRZYJECIU = '„Wznów teraz” wygasło: sklep przyjął polecenie, ale wznowienia nie potwierdził; sprawdź ofertę w sklepie'

/** Tekst wpisu dziennika z pól `after` (akcja, w toku, powód odmowy). */
export function opisWpisu(a: Record<string, unknown>): string {
  const akcja = typeof a['akcja'] === 'string' ? a['akcja'] : ''
  const opis =
    (a['wToku'] === true ? OPIS_W_TOKU[akcja] : undefined) ??
    (akcja === 'wznowienie-reczne-wygaslo' && a['poPrzyjeciu'] === true ? OPIS_WYGASLO_PO_PRZYJECIU : undefined) ??
    OPIS_AKCJI[akcja] ??
    akcja
  return typeof a['powod'] === 'string' && a['powod'] ? `${opis}: ${a['powod']}` : opis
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

/** Ile razy w ostatnich 24 h zlecono „Wznów teraz” na koncie (wpisy dziennika; dobowy limit ręcznych wznowień). */
export async function zleceniaReczneDoby(db: Db, acc: ChannelAccount, now: Date): Promise<number> {
  return db.auditLog.count({ where: { entity: ENCJA_DZIENNIKA, entityId: label(acc), createdAt: { gte: new Date(now.getTime() - DOBA_MS) }, after: { path: ['akcja'], equals: AKCJA_WZNOWIENIA_ZLECONEGO } } })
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
  /** ważne zlecenia „Wznów teraz” w paczce: numer oferty → chwila zlecenia (wpisy rozstrzygnięć raz na zlecenie). */
  zlecenia?: Map<string, Date>
  /** przeterminowane zlecenia „Wznów teraz” w paczce (bez wznowienia; host kasuje je z wpisem). */
  wygasle?: { offerId: string; oferta: string; at: Date }[]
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
  const proste = items.map((i): StockWriteItem => ({ offerExternalId: i.externalId, qty: i.targetQty, ...(i.probaAt ? { probaAt: i.probaAt } : {}) }))
  if (!o.konczy && !o.wznawianie) return { wi: proste, zablokowane: [], limit }
  let znaczniki = new Map<string, Date>()
  let flagi = new Map<string, { autoResume: boolean | null; skipEndedAt: Date | null }>()
  // „Wznów teraz”: ważne zlecenia ręcznego wznowienia (tylko konto, które potrafi wznawiać); przeterminowane osobno
  let reczne = new Map<string, Date>()
  let wygasleId = new Map<string, Date>()
  let zostalo = 0
  let wznowienZostalo: number | undefined
  const limitW = limitWznowien(o.config)
  try {
    const rows = await db.channelOffer.findMany({ where: { id: { in: items.map((i) => i.offerId) } }, select: { id: true, endedByZeroStockAt: true, autoResume: true, autoResumeSkipEndedAt: true, manualResumeAt: true } })
    if (o.konczy) znaczniki = new Map(rows.filter((r) => r.endedByZeroStockAt).map((r) => [r.id, r.endedByZeroStockAt!]))
    if (o.wznawianie) flagi = new Map(rows.map((r) => [r.id, { autoResume: r.autoResume, skipEndedAt: r.autoResumeSkipEndedAt }]))
    if (o.wznawianie) {
      reczne = new Map(rows.filter((r) => zlecenieWazne(r.manualResumeAt, o.now)).map((r) => [r.id, r.manualResumeAt!]))
      wygasleId = new Map(rows.filter((r) => r.manualResumeAt && !zlecenieWazne(r.manualResumeAt, o.now)).map((r) => [r.id, r.manualResumeAt!]))
    }
    if (o.konczy) zostalo = Math.max(0, limit - (await zakonczeniaDoby(db, acc, o.now)))
    // dobowy limit wznowień liczony tylko, gdy któraś pozycja może zostać wznowiona
    const ktorasZFlaga = o.wznawianie && items.some((i) => i.targetQty > 0 && flagi.has(i.offerId) && wznawianieOferty(flagi.get(i.offerId)!.autoResume, o.config))
    if (ktorasZFlaga) wznowienZostalo = Math.max(0, limitW - (await wznowieniaDoby(db, acc, o.now)))
  } catch (e) {
    console.warn(`[stan-zerowy] ${label(acc)}: odczyt znaczników albo dziennika nieudany, bez zakończeń i wznowień w tym przebiegu (${msg(e)})`)
    znaczniki = new Map()
    flagi = new Map()
    reczne = new Map()
    wygasleId = new Map()
    zostalo = 0
    wznowienZostalo = undefined
  }
  const zablokowane: string[] = []
  const wi = items.map((i): StockWriteItem => {
    const z = znaczniki.get(i.offerId)
    const f = flagi.get(i.offerId)
    // flaga tylko dla oferty, którą udało się odczytać (brak wiersza albo błąd odczytu = bez wznawiania)
    const wznawiaj = !!o.wznawianie && !!f && i.targetQty > 0 && wznawianieOferty(f.autoResume, o.config)
    const recznie = reczne.has(i.offerId)
    const it: StockWriteItem = {
      offerExternalId: i.externalId,
      qty: i.targetQty,
      ...(z ? { zakonczonaPrzezNasAt: z.toISOString() } : {}),
      ...(wznawiaj ? { wznawiajPoBrakuStanu: true } : {}),
      // wznowienie dopiero po odczycie zamówień, który zaczął się po zakończeniu oferty; werdykt „nie wznawiać” z pamięci
      ...((wznawiaj || recznie) && i.odczytZamowienAt ? { odczytZamowienAt: i.odczytZamowienAt } : {}),
      ...(wznawiaj && f?.skipEndedAt ? { bezWznowieniaEndedAt: f.skipEndedAt.toISOString() } : {}),
      ...(recznie ? { wznowRecznie: true, wznowRecznieAt: reczne.get(i.offerId)!.toISOString() } : {}),
      ...(i.probaAt ? { probaAt: i.probaAt } : {}),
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
  const zlecenia = new Map(items.filter((i) => reczne.has(i.offerId)).map((i) => [i.externalId, reczne.get(i.offerId)!]))
  const wygasle = items.filter((i) => wygasleId.has(i.offerId)).map((i) => ({ offerId: i.offerId, oferta: i.externalId, at: wygasleId.get(i.offerId)! }))
  return {
    wi,
    zablokowane,
    limit,
    ...(wznowienZostalo !== undefined ? { wznowienZostalo, limitWznowien: limitW } : {}),
    ...(zlecenia.size ? { zlecenia } : {}),
    ...(wygasle.length ? { wygasle } : {}),
  }
}

/**
 * Wynik → znaczniki na powiązaniach ofert, wpisy w dzienniku i alert bezpiecznika. Oferta po ofercie (błąd jednej nie
 * zatrzymuje reszty).
 */
export async function zapiszPublikacje(db: Db, acc: ChannelAccount, items: PushItem[], out: WriteOutcome, p: PozycjeStanuZerowego, now: Date): Promise<void> {
  const byExt = new Map(items.map((i) => [i.externalId, i]))
  const zmiany = out.publikacja ?? []
  const zlecenia = p.zlecenia ?? new Map<string, Date>()
  // „Wznów teraz” odrzucone przez kanał na stałe (każdy trwały błąd pozycji ze zleceniem): zlecenie kasowane, wpis
  // z powodem (alert stanu wysyła rdzeń)
  const odmowy = out.kind === 'OK' ? [] : (out.failedItems ?? []).filter((f) => zlecenia.has(f.offerExternalId) && f.kind === 'TRWALY')
  // wpisy z ostatniej doby jednym zapytaniem na paczkę: informacyjne raz na dobę, wznowienia raz w oknie powtórki,
  // rozstrzygnięcia „Wznów teraz” raz na zlecenie
  const potrzebne = new Set(zmiany.map((z) => AKCJA[z.zmiana]).filter((a): a is string => !!a && (AKCJE_INFORMACYJNE.has(a) || AKCJE_WZNOWIEN.has(a) || AKCJE_ZLECENIA.has(a))))
  if (odmowy.length) potrzebne.add('wznowienie-reczne-odmowa')
  if (p.wygasle?.length) potrzebne.add('wznowienie-reczne-wygaslo')
  // potwierdzenie albo wygaśnięcie zlecenia sprawdza, czy sklep przyjął już polecenie dla tego zlecenia
  if (zmiany.some((z) => z.zmiana === 'WZNOWIENIE_RECZNE_ZBEDNE') || p.wygasle?.length) potrzebne.add('wznowiona-recznie')
  let wpisane = new Map<string, Date>()
  if (potrzebne.size)
    try {
      wpisane = await wpisyDoby(db, acc, [...potrzebne], now)
    } catch (e) {
      console.error(`[stan-zerowy] ${label(acc)}: odczyt dziennika z ostatniej doby nieudany, wpisy bez sprawdzenia powtórek: ${msg(e)}`)
    }
  // od kiedy ten sam wpis tej oferty blokuje nowy: informacyjne doba, wznowienia okno powtórki, „Wznów teraz” zlecenie
  const odKiedy = (akcja: string, oferta: string, zlecenieAt?: Date): Date | null => {
    if (AKCJE_INFORMACYJNE.has(akcja)) return new Date(now.getTime() - DOBA_MS)
    if (AKCJE_WZNOWIEN.has(akcja)) return new Date(now.getTime() - OKNO_POWTORKI_MS)
    if (AKCJE_ZLECENIA.has(akcja)) return zlecenieAt ?? zlecenia.get(oferta) ?? new Date(now.getTime() - OKNO_POWTORKI_MS)
    return null
  }
  const juzJest = (akcja: string, oferta: string, zlecenieAt?: Date) => {
    const od = odKiedy(akcja, oferta, zlecenieAt)
    const k = wpisane.get(kluczWpisu(akcja, oferta))
    return !!od && !!k && k.getTime() >= od.getTime()
  }
  const wpisz = async (akcja: string, i: PushItem, extra: Record<string, unknown> = {}) => {
    await db.auditLog.create({ data: { entity: ENCJA_DZIENNIKA, entityId: label(acc), actorId: 'system', after: { akcja, oferta: i.externalId, offerId: i.offerId, ilosc: i.targetQty, ...(out.reference ? { ref: out.reference } : {}), ...extra } } })
    wpisane.set(kluczWpisu(akcja, i.externalId), now)
  }
  let ponadLimit = 0
  for (const z of zmiany) {
    const i = byExt.get(z.offerExternalId)
    if (!i) continue
    if (z.zmiana === 'WZNOWIENIE_LIMIT') ponadLimit++
    try {
      // zlecenie „Wznów teraz” z tej paczki, którego sklep już przyjął polecenie (wpis „przyjęte” nowszy niż zlecenie)
      const przyjete = zlecenia.has(z.offerExternalId) && juzJest('wznowiona-recznie', z.offerExternalId)
      if (z.zmiana === 'ZAKONCZONA') await db.channelOffer.update({ where: { id: i.offerId }, data: { endedByZeroStockAt: now } })
      // wznowienie w toku: znacznik zostaje do potwierdzenia przy ponowieniu (wpis „polecenie przyjęte” już teraz)
      else if (((z.zmiana === 'WZNOWIONA' || z.zmiana === 'WZNOWIONA_AUTO') && !z.wToku) || z.zmiana === 'AKTYWNA')
        await db.channelOffer.updateMany({ where: { id: i.offerId, endedByZeroStockAt: { not: null } }, data: { endedByZeroStockAt: null } })
      // „Wznów teraz” wznowione: zlecenie i znacznik kasowane; w toku oba zostają do potwierdzenia przy ponowieniu
      // (oferta aktywna = potwierdzenie, dalej zakończona = ponowne polecenie, odmowa = wpis i alert)
      else if (z.zmiana === 'WZNOWIONA_RECZNIE' && !z.wToku) await db.channelOffer.update({ where: { id: i.offerId }, data: { endedByZeroStockAt: null, manualResumeAt: null } })
      else if (z.zmiana === 'WZNOWIENIE_RECZNE_ZBEDNE') {
        await db.channelOffer.updateMany({ where: { id: i.offerId, manualResumeAt: { not: null } }, data: { manualResumeAt: null } })
        // oferta aktywna po wpisie „polecenie przyjęte” dla tego zlecenia: to potwierdzenie wznowienia, bez „nic nie zmieniono”
        if (przyjete) continue
      }
      // werdykt „nie wznawiać” dla tego zakończenia: adapter nie pyta kanału drugi raz, dopóki chwila zakończenia się nie zmieni
      // (pole poza wyzwalaczem rejestru synchronizacji, bo nie zmienia treści zapisu)
      // „nie wiadomo, kto zakończył” pamiętamy dopiero dla zakończenia starszego niż doba: świeża odpowiedź bez powodu
      // może być chwilowa, a zapamiętana zablokowałaby wznowienie na stałe
      const swiezeNieznane = z.zmiana === 'ZAKONCZONA_NIEZNANE' && !!z.endedAt && now.getTime() - Date.parse(z.endedAt) < DOBA_MS
      if ((z.zmiana === 'ZAKONCZONA_POZA' || z.zmiana === 'ZAKONCZONA_NIEZNANE') && !swiezeNieznane && z.endedAt && Number.isFinite(Date.parse(z.endedAt)))
        await db.channelOffer.update({ where: { id: i.offerId }, data: { autoResumeSkipEndedAt: new Date(z.endedAt) } })
      const akcja = AKCJA[z.zmiana]
      if (!akcja) continue
      if (juzJest(akcja, z.offerExternalId)) continue
      await wpisz(akcja, i, { ...(z.wToku ? { wToku: true } : {}), ...(z.powod ? { powod: z.powod.slice(0, 200) } : {}) })
    } catch (e) {
      console.error(`[stan-zerowy] ${label(acc)} oferta ${z.offerExternalId}: zapis zmiany publikacji (${z.zmiana}) nieudany: ${msg(e)}`)
    }
  }
  for (const f of odmowy) {
    const i = byExt.get(f.offerExternalId)
    if (!i) continue
    try {
      await db.channelOffer.updateMany({ where: { id: i.offerId, manualResumeAt: { not: null } }, data: { manualResumeAt: null } })
      if (juzJest('wznowienie-reczne-odmowa', f.offerExternalId)) continue
      await wpisz('wznowienie-reczne-odmowa', i, { powod: f.message.slice(0, 200) })
    } catch (e) {
      console.error(`[stan-zerowy] ${label(acc)} oferta ${f.offerExternalId}: zapis odmowy „Wznów teraz” nieudany: ${msg(e)}`)
    }
  }
  // przeterminowane zlecenia: kasowane tylko, gdy to dalej to samo zlecenie (nowe kliknięcie w międzyczasie zostaje)
  for (const w of p.wygasle ?? []) {
    const i = byExt.get(w.oferta)
    if (!i) continue
    try {
      const z = await db.channelOffer.updateMany({ where: { id: w.offerId, manualResumeAt: w.at }, data: { manualResumeAt: null } })
      if (z.count === 0 || juzJest('wznowienie-reczne-wygaslo', w.oferta, w.at)) continue
      await wpisz('wznowienie-reczne-wygaslo', i, juzJest('wznowiona-recznie', w.oferta, w.at) ? { poPrzyjeciu: true } : {})
    } catch (e) {
      console.error(`[stan-zerowy] ${label(acc)} oferta ${w.oferta}: skasowanie przeterminowanego „Wznów teraz” nieudane: ${msg(e)}`)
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
    // tylko pozycje zatrzymane limitem (inne odstawione, np. oferty nie ma w kanale, mają własny alert stanu)
    const zatrzymane = new Set((out.failedItems ?? []).filter((f) => f.odstaw && f.message === LIMIT_ZAKONCZEN_WYCZERPANY).map((f) => f.offerExternalId))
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

const kluczWpisu = (akcja: string, oferta: string) => `${akcja}|${oferta}`

/** Wpisy dziennika konta z ostatniej doby o podanych akcjach: (akcja, oferta) → chwila najnowszego wpisu. */
async function wpisyDoby(db: Db, acc: ChannelAccount, akcje: string[], now: Date): Promise<Map<string, Date>> {
  const rows = await db.auditLog.findMany({
    where: { entity: ENCJA_DZIENNIKA, entityId: label(acc), createdAt: { gte: new Date(now.getTime() - DOBA_MS) }, OR: akcje.map((a) => ({ after: { path: ['akcja'], equals: a } })) },
    select: { after: true, createdAt: true },
  })
  const out = new Map<string, Date>()
  for (const r of rows) {
    const a = (r.after && typeof r.after === 'object' && !Array.isArray(r.after) ? r.after : {}) as Record<string, unknown>
    if (typeof a['akcja'] !== 'string' || typeof a['oferta'] !== 'string') continue
    const k = kluczWpisu(a['akcja'], a['oferta'])
    const byl = out.get(k)
    if (!byl || byl.getTime() < r.createdAt.getTime()) out.set(k, r.createdAt)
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
    return { kiedy: r.createdAt, oferta: typeof a['oferta'] === 'string' ? a['oferta'] : '', opis: opisWpisu(a) }
  })
  return { wpisy, zakonczone24h, zakonczoneTeraz }
}
