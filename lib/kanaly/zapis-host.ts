// Host zapisu na kanały sprzedaży. Jedno miejsce, które decyduje, CZY i CO wychodzi do kanału:
//   - stany: adapter zapisu stanów dla `runStockPush` (rdzeń liczy targety i kolejkę, tu tylko wysyłka przez
//     `executeWrite` z deterministyczną referencją; wynik per oferta);
//   - statusy i numery nadania: wiersze `ChannelWrite` planowane ze stanu zamówień i zdarzeń, wykonywane przez worker.
// Warunki wyjścia czegokolwiek do kanału (wszystkie naraz): konto aktywne, tryb PRACA danego rodzaju (stockMode,
// statusMode, trackingMode), adapter z daną zdolnością zapisu i `zapisWlaczony: true` w konfiguracji konta. Brak
// któregokolwiek = zero żądań do kanału; w cieniu tylko ślad „wysłałbym” (ChannelPushLog / ChannelWrite CIEN).
// Wyniki zapisu: OK; PRZEJSCIOWY = ponowienie z odstępem; TRWALY = alert, bez ponowienia; NIEJEDNOZNACZNY (po
// odszukaniu po referencji dalej nie wiadomo) = alert, bez ponowienia — ponawia człowiek przyciskiem „Wypchnij teraz”.
// Zachowanie kanału (mapa statusów, słownik statusów, model stanu) bierzemy z manifestu adaptera, nie z rdzenia.
// Bez danych klientów: w wierszach, alertach i logach są tylko numery zamówień, statusy i numery nadania.
// status firmy może nadpisać status w kanale (`config.statusyFirmy`: klucz statusu firmy → status kanału).
// Bez wpisu idzie wartość z mapy enumu jak dotąd. Wiersz z nadpisaniem ma klucz `F:<klucz statusu firmy>`; anulowanie
// nieopłaconego po terminie (osłona płatności) nadpisania nie bierze.
import { czekaWZk } from '../rdzen/statusy'
import type { Carrier, Channel, ChannelMode, ChannelWriteState, OrderStatus, Prisma, PrismaClient } from '@prisma/client'
import { parseMapaStatusowFirmy, wybierzStatusFirmy, type StatusFirmyT } from '@/lib/panel/statusy'
import { statusyFirmy } from '@/lib/panel/statusy-firmy-dane'
import { accountDisplayName } from '@/lib/panel/format'
import { organizationIdOf } from '../db'
import { BEZ_STANU_Z_PUNKTU_CIECIA } from './zamkniete-przy-przejsciu'
import { createAccountAdapter, loadChannelAccounts, type ChannelAccountSettings } from '../adaptery/konta'
import {
  type AdapterContext,
  type AdapterManifest,
  type Capability,
  type ChannelAdapter,
  type FailureKind,
  hasOrderStatusWriter,
  hasStockImportStatus,
  hasStockWriter,
  hasTrackingWriter,
  etapDoSklepu,
  POWOD_ETAPU_POZA_SKLEPEM,
  STATUS_MAP_KEYS,
  type StatusMap,
  type StatusMapKey,
  type WriteOutcome,
  WYSTAWIANIE_OFERT_KLUCZ,
  CENY_KLUCZ,
  wystawianieOfertWlaczone,
} from '../adaptery/kontrakt'
import { WIADOMOSCI_KLUCZ } from '../adaptery/allegro-zapis'
import { type AdapterRegistry, deriveReference, rodzinaAdaptera } from '../adaptery/rejestr'
import { executeWrite } from '../adaptery/zapis'
import { ODLOZENIE_WYLACZONEGO_MS } from '../integracje/oslona'
import type { SecretSource } from '../sekrety'
import type { FetchLike } from '../zrodla/http'
import { type AdapterStanow, type ChannelAccount, fullSyncChannel, type PushItem, type PushStats, runStockPush } from '../rdzen/propagacja'
import { advisoryLock, alert, orderLockKey, runTx, type Tx } from '../rdzen/stan'
import { ostatnieImporty, type WierszImportu, zamknijOtwarteImporty, zapiszPrzyjetyImport } from './importy-stanow'
import { automatyWysylki } from '../wysylka/automaty'
import { AKCJA_WZNOWIENIA_ZLECONEGO, dziennikStanuZerowego, ENCJA_DZIENNIKA, kontoKonczyPrzyZerze, kontoObslugujeWznawianie, WAZNOSC_ZLECENIA_MS, wznowieniaDoby, pozycjeDlaAdaptera, type WpisDziennika, zapiszPublikacje, zlecenieWazne, zleceniaReczneDoby } from './stan-zerowy-host'
import { limitWznowien, limitZakonczen, wznawiaPoBrakuStanu } from '../adaptery/stan-zerowy'
import { ofert, ofertyZWlasnymWznawianiem, type OfertaZakonczonaZeStanem, wymusJobyStanu, zakonczoneZeStanem, zdanieWlasnychUstawien } from './wznawianie-ofert'
import { linkSledzenia } from '../wysylka/link-sledzenia'
import { przewoznikDoKanalu } from '../wysylka/zdarzenia'
import { KLUCZ_PELNY_ZAPIS, PELNY_ZAPIS_MAX_GODZ, PELNY_ZAPIS_MIN_GODZ, pelnyZapisCoGodz, planujZapis, uniewaznijKonto, zapiszWyniki } from './rejestr-synchronizacji'
import { obiekt } from '../pomocniki/json'
import { numerGlowny } from '../rdzen/waluta'
// zdarzenie przywrócenia z karty: po nim plan dokłada brakujące zlecenie otwarcia (przerwa między przyciskiem a zleceniem)
import { KLUCZ_OTWARCIA_PRZYWROCONEGO, ZDARZENIE_PRZYWROCENIA } from '../rdzen/otwarcie-przywroconego'

/**
 * Zdarzenie „numer nadania gotowy” (uzgodnione, log zadań 06.11): wiersz AuditLog z `entity` = ta nazwa,
 * `entityId` = id przesyłki, `after = { shipmentId, orderId, packageNo, carrier, trackingNumber, adapterKey }`. Emituje
 * host przesyłek (`zglosNumerNadania` w lib/wysylka/zdarzenia.ts); tu tylko odczyt.
 */
export const ZDARZENIE_NUMER_NADANIA = 'NUMER_NADANIA_GOTOWY'
/** Zadanie workera: zaplanowanie i wykonanie zapisów statusów i numerów nadania. */
export const ZAPIS_KANALOW_JOB = 'kanaly-zapis'
/** alert dla biura — anulowanie nieopłaconego trzeba zrobić ręcznie w sklepie. */
export const ALERT_ANULOWANIE_RECZNE = 'KANAL_ANULUJ_RECZNIE'

/** Okno planowania: zamówienia zmienione i zdarzenia nadania z ostatnich 2 dób (starsze nie wracają do kanału same). */
export const OKNO_PLANOWANIA_MS = 2 * 24 * 3600_000
const BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000]
const MAX_PROB = 8
/** Wiersz w WYSYLANIE dłużej niż tyle = przebieg padł w trakcie zapisu: nie wiadomo, czy kanał zapisał. */
const PORZUCONY_MS = 10 * 60_000
/** Wierszy na jedno zajęcie (mała paczka, żeby zajęcie nie starzało się w kolejce). */
const PACZKA = 10
/** Najdłuższy przebieg wykonania (kolejne paczki), potem następny przebieg workera. */
const PRZEBIEG_MS = 4 * 60_000
const NUMER_NADANIA_RE = /^[A-Za-z0-9-]{4,64}$/

export const ETYKIETY_KLUCZY: Record<StatusMapKey, string> = {
  OPLACONE: 'Opłacone linkiem do płatności',
  DO_REALIZACJI: 'Do realizacji',
  ZBIERANIE: 'Zbieranie',
  SPAKOWANE: 'Spakowane',
  DO_WYSLANIA: 'Do wysłania',
  DO_ODBIORU: 'Do odbioru',
  WYSLANE: 'Wysłane',
  ODEBRANE: 'Odebrane',
  ANULOWANE: 'Anulowane',
  ANULOWANE_NIEOPLACONE: 'Anulowane: brak płatności w terminie',
}

// ─── Konto i adapter ─────────────────────────────────────────────────────────

const CHANNEL_STATUS_RE = /^[A-Za-z0-9_-]{1,40}$/

/** Mapa statusów z konfiguracji konta (`config.statusy`) po walidacji; złe wpisy pominięte. */
export function parseMapaStatusow(raw: unknown): StatusMap {
  const out: StatusMap = {}
  for (const [k, v] of Object.entries(obiekt(raw))) {
    if ((STATUS_MAP_KEYS as readonly string[]).includes(k) && typeof v === 'string' && CHANNEL_STATUS_RE.test(v.trim())) out[k as StatusMapKey] = v.trim()
  }
  return out
}

/**
 * wartość statusu kanału w pisowni słownika kanału (`channelStatuses`), porównanie bez wielkości liter:
 * „shipped” → „SHIPPED” (Empik), „sent” → „SENT” (Allegro). Spoza słownika (np. własny status wtyczki Woo) bez zmian.
 * Jedno miejsce dla zapisu mapy z panelu, odczytu mapy konta i wykonania zaplanowanego zapisu (stare wiersze kolejki).
 */
export function kanonicznyStatusKanalu(v: string, manifest: AdapterManifest | null | undefined): string {
  const t = v.trim()
  const lista = manifest?.channelBehavior?.channelStatuses
  if (!lista) return t
  const lower = t.toLowerCase()
  return lista.find((s) => s.id.toLowerCase() === lower)?.id ?? t
}

/** wszystkie wartości mapy (enum albo statusy firmy) w pisowni słownika kanału. */
export function kanonicznaMapa<T extends Record<string, string | undefined>>(mapa: T, manifest: AdapterManifest | null | undefined): T {
  return Object.fromEntries(Object.entries(mapa).map(([k, v]) => [k, typeof v === 'string' ? kanonicznyStatusKanalu(v, manifest) : v])) as T
}

/**
 * Mapa konta: własna (`config.statusy`, także pusta = nic nie wysyłamy) albo domyślna z manifestu (preset).
 * Klucz `OPLACONE` (A-572) doszedł po mapach zapisanych z panelu: niepusta mapa zapisana bez tego klucza bierze go
 * z presetu, a zapis formularza z pustym polem zostawia `OPLACONE: ''` (świadomie wyłączone, preset już nie wraca).
 * Pusta mapa dalej znaczy „nic nie wysyłamy”.
 */
export function mapaStatusow(config: Record<string, unknown>, manifest: AdapterManifest | null | undefined): { mapa: StatusMap; wlasna: boolean } {
  const preset = manifest?.channelBehavior?.defaultStatusMap ?? {}
  // mapa zapisana z panelu przed poprawką ma wartości małymi literami („shipped”): pisownia ze słownika kanału
  if (config['statusy'] !== undefined) {
    const mapa = kanonicznaMapa(parseMapaStatusow(config['statusy']), manifest)
    if (Object.keys(mapa).length && !(KLUCZ_OPLACONE in obiekt(config['statusy'])) && preset.OPLACONE) mapa.OPLACONE = preset.OPLACONE
    return { mapa, wlasna: true }
  }
  return { mapa: { ...preset }, wlasna: false }
}

/** Klucz mapy i wiersza zapisu „opłacone”: wpłata linkiem do płatności online zapisana w Kompletorze (A-572). */
export const KLUCZ_OPLACONE = 'OPLACONE' satisfies StatusMapKey
/**
 * Autor zdarzenia `OPLACONE` po wpłacie linkiem do płatności online (`system:payu`, jak `AKTOR_PAYU` w
 * lib/platnosci-online/link.ts; tu bez importu, bo link.ts przez rdzeń wraca do tego pliku). Tylko ta wpłata idzie do
 * sklepu: zamówienie po nieudanej płatności czeka w sklepie jako „oczekuje na płatność” i sklep sam je anuluje.
 * „Oznacz jako opłacone” (`user:…`) i wpłata odczytana ze sklepu (`system:<kanał>`) bez zmian względem stanu sprzed A-572.
 */
export const AKTOR_WPLATY_ONLINE = 'system:payu'
/** Ścieżka zamówienia od wpłaty do wysyłki, po kolei (status „Do wyjaśnienia” liczy się etapem sprzed wyjaśnienia). */
const SCIEZKA_DO_WYSYLKI: readonly OrderStatus[] = ['NOWE', 'DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE', 'SPAKOWANE', 'DO_WYSLANIA', 'DO_ODBIORU']
/**
 * Etapy, przy których „opłacone” jeszcze idzie do sklepu: prefiks ścieżki do pierwszego etapu, który ma własny status
 * w sklepie (wpis w mapie konta albo nadpisanie statusu firmy z tego etapu w `config.statusyFirmy`), bez tego etapu.
 * Od pierwszego zmapowanego etapu sklep dostał już status nowszy, a spóźniony albo ponowiony wiersz „opłacone” by go
 * cofnął. `etapyFirmy` = etapy rdzenia statusów firmy, które konto nadpisuje w sklepie.
 */
export function etapyDlaOplaconego(mapa: StatusMap, etapyFirmy: ReadonlySet<OrderStatus> = new Set()): OrderStatus[] {
  const out: OrderStatus[] = []
  for (const s of SCIEZKA_DO_WYSYLKI) {
    if (mapa[s as StatusMapKey] || etapyFirmy.has(s)) break
    out.push(s)
  }
  return out
}

/**
 * Etapy ścieżki, na których TO zamówienie dostaje w sklepie status firmy nadpisany w koncie: status firmy wybrany jak
 * przy zapisie (`wybierzStatusFirmy`: przewoźnik zamówienia, tylko aktywne definicje, przypisany wprost tylko na
 * bieżącym etapie), z etapu, który idzie do sklepu, i z wpisem w `mapaFirmy`. Wpis dla innego przewoźnika albo
 * nieaktywnej definicji nie odcina „opłacone” (status przypisany na wcześniejszym etapie łapie kontrola wierszy zapisu).
 */
export function etapyFirmyZamowienia(
  mapaFirmy: Record<string, string>,
  defs: readonly StatusFirmyT[],
  o: { status: OrderStatus; statusBeforeClarify: OrderStatus | null; carrier: Carrier | null; companyStatus: string | null },
): Set<OrderStatus> {
  const out = new Set<OrderStatus>()
  if (!defs.length || !Object.keys(mapaFirmy).length) return out
  const biezacy = o.status === 'DO_WYJASNIENIA' ? (o.statusBeforeClarify ?? 'NOWE') : o.status
  for (const s of SCIEZKA_DO_WYSYLKI) {
    const d = wybierzStatusFirmy(defs, { status: s, carrier: o.carrier, companyStatus: s === biezacy ? o.companyStatus : null })
    if (d && etapDoSklepu(d.baseStatus) && mapaFirmy[d.key]) out.add(s)
  }
  return out
}

/** Czy „opłacone” może jeszcze wyjść dla zamówienia w tym stanie (etap z `etapyDlaOplaconego`, „Do wyjaśnienia” = etap sprzed). */
export function oplaconeWEtapie(o: { status: OrderStatus; statusBeforeClarify: OrderStatus | null }, etapy: readonly OrderStatus[]): boolean {
  const etap = o.status === 'DO_WYJASNIENIA' ? (o.statusBeforeClarify ?? 'NOWE') : o.status
  return etapy.includes(etap)
}

/** Zapis statusu nowszego etapu, który poszedł albo czeka na wysłanie: „opłacone” po nim cofnęłoby status w sklepie. */
const STANY_ZAPISU_W_SKLEPIE: readonly ChannelWriteState[] = ['OCZEKUJE', 'WYSYLANIE', 'WYSLANE', 'NIEJEDNOZNACZNY']
/** Wiersz pominięty (`WYSLANE` z wynikiem „pominięte: …”) nic nie wysłał do sklepu (jak lib/karta/pobranie.ts). */
const BEZ_POMINIETYCH = { OR: [{ result: null }, { NOT: { result: { startsWith: 'pominięte' } } }] } satisfies Prisma.ChannelWriteWhereInput

/** Czy konto ma włączony zapis (wyłącznik w konfiguracji). */
export const zapisWlaczony = (config: Record<string, unknown>) => config['zapisWlaczony'] === true

/** Klucz wersji adaptera z zapisem („woo.rest.v1” → „woo.rest.zapis.v1”), gdy taka jest w rejestrze. */
export function kluczZZapisem(registry: AdapterRegistry, adapterKey: string): string | null {
  if (/\.zapis\.v\d+$/.test(adapterKey)) return adapterKey
  const k = adapterKey.replace(/\.v(\d+)$/, '.zapis.v$1')
  return k !== adapterKey && registry.get(k) ? k : null
}

/** klucz wersji tylko do odczytu („woo.rest.zapis.v1” → „woo.rest.v1”), gdy taka jest w rejestrze. */
export function kluczTylkoOdczyt(registry: AdapterRegistry, adapterKey: string): string | null {
  const k = rodzinaAdaptera(adapterKey)
  return k !== adapterKey && registry.get(k) ? k : null
}

export interface HostCtx {
  registry: AdapterRegistry
  secrets: SecretSource
  now?: Date
  fetch?: FetchLike
  /** Odstęp i ponowienia klienta HTTP adapterów (testy na atrapach: `{ minIntervalMs: 0 }`). */
  http?: AdapterContext['http']
}

/** początek powodu blokady konta wyłączonego po błędach (wiersze zapisu czekają, nie przechodzą w błąd). */
export const POWOD_WYLACZONE_PO_BLEDACH = 'integracja wyłączona po błędach: popraw połączenie i kliknij „Włącz ponownie” w szczegółach konta'

const POWOD_TYLKO_CZYTA = 'ten rodzaj konta tylko czyta ze sklepu (wybierz wersję z zapisem)'
const POWOD_BEZ_ZDOLNOSCI = 'sklep tego nie przyjmuje: Kompletor nie ma tu nic do wysłania'

/** Powód, dla którego konto nie zapisze danego rodzaju (null = zapisze). Teksty dla człowieka, bez żargonu. */
export function powodBlokady(
  acc: Pick<ChannelAccountSettings, 'active' | 'config' | 'wylaczonePoBledach'>,
  mode: ChannelMode,
  manifest: AdapterManifest | null | undefined,
  zdolnosc: Capability,
): string | null {
  if (!acc.active) return 'konto wyłączone'
  if (acc.wylaczonePoBledach) return `${POWOD_WYLACZONE_PO_BLEDACH} (${acc.wylaczonePoBledach})`
  if (!manifest) return 'ten rodzaj konta nie ma jeszcze adaptera'
  if (manifest.readOnly) return POWOD_TYLKO_CZYTA
  // wersja z zapisem bez tej zdolności: kanał tego zapisu nie przyjmuje (np. InPost Buy bez numeru nadania i statusu)
  if (!manifest.capabilities.includes(zdolnosc)) return POWOD_BEZ_ZDOLNOSCI
  if (mode !== 'PRACA') return 'konto w trybie podglądu: liczymy, co byśmy wysłali, ale nic nie wychodzi'
  if (!zapisWlaczony(acc.config)) return 'zapis do sklepu wyłączony w ustawieniach konta'
  return null
}

/** powód braku zapisu stanów na koncie pracującym bez stanów (statusy w pracy, stany w podglądzie). */
export const POWOD_PRACA_BEZ_STANOW = 'konto pracuje bez stanów: stany ofert wysyła dotychczasowy system, Kompletor tylko liczy, co by wysłał'

/** Powód braku zapisu stanów dla ekranu konta: przy pracy bez stanów zamiast ogólnego „konto w trybie podglądu”. */
export function powodStanow(
  acc: Pick<ChannelAccountSettings, 'active' | 'config' | 'wylaczonePoBledach'>,
  tryby: { stockMode: ChannelMode; statusMode: ChannelMode; trackingMode: ChannelMode },
  manifest: AdapterManifest | null | undefined,
): string | null {
  const p = powodBlokady(acc, tryby.stockMode, manifest, 'stock.write')
  // układ jak `trybKonta` = BEZ_STANOW (lib/kanaly/tryb.ts); inny układ mieszany zostaje przy ogólnym powodzie.
  // Podmieniamy tylko powód z trybu: gdy w PRACA powód byłby inny, to tryb zatrzymał zapis (wcześniejsze bramki wygrywają)
  const bezStanow = tryby.stockMode === 'CIEN' && tryby.statusMode === 'PRACA' && tryby.trackingMode === 'PRACA'
  if (p && bezStanow && powodBlokady(acc, 'PRACA', manifest, 'stock.write') !== p) return POWOD_PRACA_BEZ_STANOW
  return p
}

const accLabel = (a: { channel: Channel; channelAccountId: string }) => `${a.channel}/${a.channelAccountId}`
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500)
/** Opcje adaptera z kontekstu hosta (fetch i klient HTTP wstrzyknięte w testach). */
// zegar hosta (testy) także dla limitów tempa i licznika błędów osłony; w produkcji bieżący czas
const adapterOpts = (ctx: HostCtx) => ({ ...(ctx.fetch ? { fetch: ctx.fetch } : {}), ...(ctx.http ? { http: ctx.http } : {}), ...(ctx.now ? { oslona: { now: () => ctx.now! } } : {}) })

/** Konto w PRACA, które z powodu konfiguracji nie może zapisać stanów (to nie jest awaria kanału). */
export interface StanyZablokowane {
  zablokowane: string
}

/**
 * Adapter zapisu stanów konta dla `runStockPush` (pkt 1). Konto w cieniu = null (rdzeń zapisuje „wysłałbym”).
 * Konto w PRACA bez możliwości zapisu = `{ zablokowane: powód }`: host nie woła wtedy `runStockPush` (przegląd
 * bez alertu „kanał niedostępny” i bez ponowień), tylko wpisuje powód do jobów (`wyslijStanyKonta`).
 * Adapter kanału (odszyfrowanie sekretów) powstaje dopiero przy pierwszej paczce.
 */
export async function adapterStanowKonta(db: PrismaClient, acc: ChannelAccount, ctx: HostCtx): Promise<AdapterStanow | StanyZablokowane | null> {
  const cfg = await db.channelConfig.findFirst({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId } })
  if (!cfg || cfg.stockMode !== 'PRACA') return null
  const settings = (await loadChannelAccounts(db, { activeOnly: false })).find((a) => a.channel === acc.channel && a.channelAccountId === acc.channelAccountId)
  if (!settings) return { zablokowane: 'brak konta' }
  const why = powodBlokady(settings, cfg.stockMode, ctx.registry.get(settings.adapterKey)?.manifest, 'stock.write')
  if (why) return { zablokowane: why }
  const organizationId = organizationIdOf(db)
  let adapter: ChannelAdapter | null = null
  return {
    async push(all: PushItem[]) {
      // rejestr synchronizacji — oferty z treścią jak w ostatnim udanym zapisie nie idą do kanału
      const now = ctx.now ?? new Date()
      const plan = await planujZapis(db, acc, all, { adapterKey: settings.adapterKey, now, pelnyZapisCoGodz: pelnyZapisCoGodz(settings.config) })
      const skipped = plan.pominiete.map((i) => ({ offerId: i.offerId, ok: true, skipped: true }))
      const items = plan.doWyslania
      if (!items.length) return skipped
      if (!adapter) {
        try {
          adapter = await createAccountAdapter(db, ctx.registry, settings, ctx.secrets, adapterOpts(ctx))
        } catch (e) {
          const results = items.map((i) => ({ offerId: i.offerId, ok: false, kind: 'TRWALY' as const, error: `nic nie wysłano: zła konfiguracja konta: ${msg(e)}` }))
          await zapiszWyniki(db, acc, plan, results, { now })
          return [...skipped, ...results]
        }
      }
      const a = adapter
      if (!hasStockWriter(a)) {
        const results = items.map((i) => ({ offerId: i.offerId, ok: false, kind: 'TRWALY' as const, error: 'nic nie wysłano: adapter nie zapisuje stanów' }))
        await zapiszWyniki(db, acc, plan, results, { now })
        return [...skipped, ...results]
      }
      // referencja z treści paczki: ta sama paczka (ponowienie) = ta sama referencja, więc kanał nie zapisze jej dwa razy
      const parts = [...items].map((i) => `${i.externalId}=${i.targetQty}`).sort()
      const reference = deriveReference([organizationId, acc.channel, acc.channelAccountId, 'stany', ...parts])
      // znacznik „zakończona przez Kompletor” i dobowy bezpiecznik zakończeń (kanały z ustawieniem stanu 0) oraz flaga
      // automatycznego wznawiania (pole oferty albo konta; także na koncie, które przy stanie 0 nie kończy ofert)
      const polaManifestu = ctx.registry.get(settings.adapterKey)?.manifest.config
      const konczy = kontoKonczyPrzyZerze(settings.config, polaManifestu)
      const wznawianie = kontoObslugujeWznawianie(polaManifestu)
      const poz = await pozycjeDlaAdaptera(db, acc, items, { konczy, wznawianie, config: settings.config, now })
      const wi = poz.wi
      const opcje = poz.wznowienZostalo !== undefined ? { wznowienZostalo: poz.wznowienZostalo } : {}
      let out: WriteOutcome
      try {
        out = await executeWrite(a, reference, () => a.pushStock(wi, reference, opcje))
      } catch (e) {
        // skróty skasowane jeszcze przed wysłaniem (planujZapis); wpis błędu, wyjątek dalej do rdzenia jak dawniej
        await zapiszWyniki(db, acc, plan, items.map((i) => ({ offerId: i.offerId, ok: false, error: msg(e) })), { now, reference })
        throw e
      }
      // kanał przyjął plik, a wynik poda później (Mirakl STO01): zapis do odczytu wyniku. Błąd zapisu tego
      // wiersza nie zmienia wyniku wysyłki (stany wyszły), trafia do logu workera. Odrzucone wiersze kasują skróty
      // rejestru po referencji (lib/kanaly/importy-stanow.ts).
      if (out.externalRef && hasStockImportStatus(a)) {
        try {
          await zapiszPrzyjetyImport(db, acc, { externalRef: out.externalRef, reference, wierszy: items.length - (out.kind === 'OK' ? 0 : (out.failedItems?.length ?? items.length)) }, now)
        } catch (e) {
          console.error(`[kanaly-zapis] ${accLabel(acc)}: nie zapisano importu stanów do sprawdzenia: ${msg(e)}`)
        }
      }
      if (konczy || wznawianie) await zapiszPublikacje(db, acc, items, out, poz, now)
      const results = ograniczWznowieniaWToku(items, out, wynikiPerOferta(items, out))
      await zapiszWyniki(db, acc, plan, results, { now, reference })
      return [...skipped, ...results]
    },
  }
}

/** Po tylu próbach z wynikiem „wznowienie w toku” (własne albo automatyczne) job jest odstawiony z alertem (ok. 50 min). */
export const WZNOWIENIE_W_TOKU_MAX = 12

/**
 * Wznowienie własne albo automatyczne, które kanał przyjął, ale nie potwierdza („w toku”), wracało jako przejściowe bez
 * końca. Od WZNOWIENIE_W_TOKU_MAX próby: TRWALY z `odstaw` (rdzeń odstawia job i wysyła alert konta). „Wznów teraz” ma
 * własny termin zlecenia, więc nie podlega temu limitowi.
 */
export function ograniczWznowieniaWToku(items: PushItem[], out: WriteOutcome, results: ReturnType<typeof wynikiPerOferta>): ReturnType<typeof wynikiPerOferta> {
  const wToku = new Set((out.publikacja ?? []).filter((z) => z.wToku && (z.zmiana === 'WZNOWIONA' || z.zmiana === 'WZNOWIONA_AUTO')).map((z) => z.offerExternalId))
  if (!wToku.size) return results
  return results.map((r, k) => {
    const it = items[k]!
    if (r.ok || r.kind !== 'PRZEJSCIOWY' || r.odlozone || !wToku.has(it.externalId) || (it.proby ?? 0) + 1 < WZNOWIENIE_W_TOKU_MAX) return r
    return { offerId: r.offerId, ok: false, kind: 'TRWALY' as const, odstaw: true, error: `sklep przyjął wznowienie oferty, ale po ${WZNOWIENIE_W_TOKU_MAX} próbach go nie potwierdził; sprawdź ofertę w sklepie` }
  })
}

/**
 * Jeden przebieg wysyłki stanów konta (zadanie workera). Konto zablokowane konfiguracją: tylko powód w jobach konta
 * (bez prób, bez zdrowia kanału, bez alertu), żeby ekran konta mówił, dlaczego stany nie wychodzą.
 */
export async function wyslijStanyKonta(db: PrismaClient, acc: ChannelAccount, ctx: HostCtx): Promise<PushStats | StanyZablokowane> {
  const ad = await adapterStanowKonta(db, acc, ctx)
  if (ad && 'zablokowane' in ad) {
    await db.stockSyncJob.updateMany({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId }, data: { lastError: `nic nie wysłano: ${ad.zablokowane}` } })
    return ad
  }
  return runStockPush(db, acc, ad, ctx.now ? { now: ctx.now } : {})
}

/** Wynik paczki → wynik per oferta: pozycje spoza `failedItems` przeszły; bez `failedItems` cała paczka ma wynik paczki. */
export function wynikiPerOferta(items: PushItem[], out: WriteOutcome): { offerId: string; ok: boolean; error?: string; kind?: FailureKind; retryAfterMs?: number; odlozone?: boolean; odstaw?: boolean }[] {
  if (out.kind === 'OK') return items.map((i) => ({ offerId: i.offerId, ok: true }))
  const failed = out.failedItems ? new Map(out.failedItems.map((f) => [f.offerExternalId, f])) : null
  // czas ponowienia i „odłożone” idą do hosta stanów (job czeka, próba się nie liczy)
  const extra = { ...(out.retryAfterMs ? { retryAfterMs: out.retryAfterMs } : {}), ...(out.odlozone ? { odlozone: true } : {}) }
  return items.map((i) => {
    if (!failed) return { offerId: i.offerId, ok: false, kind: out.kind, error: out.message, ...extra }
    const f = failed.get(i.externalId)
    return f ? { offerId: i.offerId, ok: false, kind: f.kind, error: f.message, ...(f.odstaw ? { odstaw: true } : {}), ...(f.retryAfterMs ? { retryAfterMs: f.retryAfterMs } : {}), ...(f.odlozone ? { odlozone: true } : {}) } : { offerId: i.offerId, ok: true }
  })
}

// ─── Planowanie zapisów statusów i numerów nadania ───────────────────────────

interface KontoPlan {
  settings: ChannelAccountSettings
  manifest: AdapterManifest | null
  mapa: StatusMap
  /** status firmy → status w kanale (nadpisanie wartości z mapy enumu) */
  mapaFirmy: Record<string, string>
  statusMode: ChannelMode
  trackingMode: ChannelMode
}

async function kontaDoPlanu(db: PrismaClient, registry: AdapterRegistry): Promise<Map<string, KontoPlan>> {
  const rows = await db.channelConfig.findMany({ where: { active: true }, select: { channel: true, channelAccountId: true, statusMode: true, trackingMode: true } })
  const modes = new Map(rows.map((r) => [accLabel(r), r]))
  const out = new Map<string, KontoPlan>()
  for (const s of await loadChannelAccounts(db)) {
    const m = modes.get(accLabel(s))
    if (!m) continue
    const manifest = registry.get(s.adapterKey)?.manifest ?? null
    out.set(accLabel(s), { settings: s, manifest, mapa: mapaStatusow(s.config, manifest).mapa, mapaFirmy: kanonicznaMapa(parseMapaStatusowFirmy(s.config['statusyFirmy']), manifest), statusMode: m.statusMode, trackingMode: m.trackingMode })
  }
  return out
}

/** Klucz mapy dla zamówienia: status, a anulowanie nieopłaconego po terminie osobno (gdy adapter umie sprawdzić płatność). */
export function kluczZamowienia(o: { status: OrderStatus; cancelReason: string | null }, manifest: AdapterManifest | null): StatusMapKey | null {
  if (o.status === 'ANULOWANE' && o.cancelReason === 'EXPIRED_UNPAID') return manifest?.channelBehavior?.unpaidGuard ? 'ANULOWANE_NIEOPLACONE' : null
  return (STATUS_MAP_KEYS as readonly string[]).includes(o.status) ? (o.status as StatusMapKey) : null
}

/** Prefiks klucza wiersza ze statusem firmy. */
export const KLUCZ_FIRMY = 'F:'

/**
 * klucz i status kanału zapisu statusu: nadpisanie statusu firmy (`F:<klucz>`) albo wartość z mapy enumu.
 * null = nic nie wysyłamy. Anulowanie nieopłaconego po terminie zawsze z mapy enumu (osłona płatności w kanale).
 */
export function zapisStatusu(
  o: { status: OrderStatus; cancelReason: string | null; carrier: Carrier | null; companyStatus: string | null },
  k: { mapa: StatusMap; mapaFirmy: Record<string, string>; manifest: AdapterManifest | null },
  defs: readonly StatusFirmyT[],
): { key: string; channelStatus: string } | null {
  if (czekaWZk(o)) return null
  const key = kluczZamowienia(o, k.manifest)
  const zMapy = key && k.mapa[key] ? { key, channelStatus: k.mapa[key]! } : null
  if (o.status === 'ANULOWANE' && o.cancelReason === 'EXPIRED_UNPAID') return zMapy
  const d = defs.length ? wybierzStatusFirmy(defs, o) : null
  // status firmy z etapu spoza ETAPY_DO_SKLEPU (np. nieopłacone „Nowe”) nie idzie do sklepu
  // nawet z nadpisaniem w mapie konta
  const nad = d && etapDoSklepu(d.baseStatus) ? k.mapaFirmy[d.key] : undefined
  if (d && nad) return { key: `${KLUCZ_FIRMY}${d.key}`, channelStatus: nad }
  return zMapy
}

const refZapisu = (organizationId: string, kind: 'STATUS' | 'NADANIE', orderId: string, key: string) => deriveReference([organizationId, 'kanal-zapis', kind, orderId, key])

// ─── Otwarcie w kanale zamówienia przywróconego po wpłacie ───────────
// Obsługa przywraca z karty zamówienie anulowane przez Kompletor za brak wpłaty („Przywróć i oznacz jako opłacone”).
// Sklep dalej ma je anulowane, więc host zleca kanałowi otwarcie: wiersz `ChannelWrite` STATUS z kluczem
// `PRZYWROCONE` (spoza mapy statusów), status docelowy z manifestu (`channelBehavior.reopenStatus`), wykonanie
// z osłoną `reopenCancelled`. Jeden wiersz na zamówienie (unikalne zamówienie+rodzaj+klucz). Kanał bez deklaracji,
// konto bez zapisu albo nieudany zapis = alert na zamówieniu (`KANAL_OTWORZ_RECZNIE`, ref = id zamówienia), przywrócenie
// w Kompletorze zostaje.

/** Klucz wiersza zapisu: otwarcie w kanale zamówienia przywróconego po wpłacie. */
export const KLUCZ_PRZYWROCENIA = KLUCZ_OTWARCIA_PRZYWROCONEGO
/** Alert na zamówieniu: przywrócone w Kompletorze, w sklepie dalej anulowane (karta pokazuje go w „Płatność”). */
export const ALERT_OTWORZ_RECZNIE = 'KANAL_OTWORZ_RECZNIE'

/**
 * Dlaczego Kompletor sam nie otworzy zamówienia w sklepie tego konta (null = otworzy). Konto wyłączone po błędach nie jest
 * przeszkodą: wiersz poczeka i pójdzie po „Włącz ponownie”, jak każdy zapis statusu.
 */
export function powodBrakuOtwarcia(
  acc: Pick<ChannelAccountSettings, 'active' | 'config' | 'wylaczonePoBledach' | 'channel'> | null,
  statusMode: ChannelMode | null,
  manifest: AdapterManifest | null | undefined,
): string | null {
  if (!acc || !statusMode) return 'brak konta sklepu w ustawieniach'
  if (BEZ_SKLEPU.includes(acc.channel)) return 'to zamówienie nie ma sklepu po drugiej stronie'
  const blok = powodBlokady({ ...acc, wylaczonePoBledach: null }, statusMode, manifest, 'order.status.write')
  if (blok) return blok === POWOD_TYLKO_CZYTA ? POWOD_OTWARCIA_TYLKO_ODCZYT : blok
  if (!manifest?.channelBehavior?.reopenStatus) return 'ten rodzaj sklepu nie przyjmuje z Kompletora otwarcia anulowanego zamówienia'
  return null
}

/** Konto zamówienia i jego tryb statusów w jednym odczycie (karta i zlecenie). */
async function kontoOtwarcia(db: PrismaClient, registry: AdapterRegistry, o: { channel: Channel; channelAccountId: string }) {
  const [acc, cfg] = await Promise.all([
    loadChannelAccounts(db, { activeOnly: false }).then((l) => l.find((a) => a.channel === o.channel && a.channelAccountId === o.channelAccountId) ?? null),
    db.channelConfig.findFirst({ where: { channel: o.channel, channelAccountId: o.channelAccountId }, select: { statusMode: true } }),
  ])
  const manifest = acc ? (registry.get(acc.adapterKey)?.manifest ?? null) : null
  return { acc, manifest, statusMode: cfg?.statusMode ?? null }
}

/** Karta: czy po przywróceniu Kompletor sam otworzy zamówienie w sklepie tego konta. */
export async function otwarcieWKanaleMozliwe(db: PrismaClient, registry: AdapterRegistry, o: { channel: Channel; channelAccountId: string }): Promise<boolean> {
  const k = await kontoOtwarcia(db, registry, o)
  return powodBrakuOtwarcia(k.acc, k.statusMode, k.manifest) === null
}

/** Treść alertu „zmień status w sklepie” (bez danych klienta: numer zamówienia i konto). */
export function tekstOtworzRecznie(konto: string, nr: string, powod: string): string {
  return `W sklepie ${konto} zamówienie ${nr} ma nadal status „Anulowano”. Zmień go tam na opłacone w realizacji. Dopóki tego nie zrobisz, kolejna zmiana zamówienia w sklepie przestawi je w Kompletorze na „Do wyjaśnienia”. Powód: ${powod}.`.slice(0, 2000)
}

/** Treść alertu, gdy sklep ma zamówienie zwrócone albo w koszu: rada „zmień na opłacone” byłaby błędna (pieniądze oddane). */
export function tekstZamknieteWSklepie(konto: string, nr: string): string {
  return `W sklepie ${konto} zamówienie ${nr} jest zwrócone albo usunięte. Wyjaśnij to, zanim wyślesz towar.`
}

/** Powód alertu, gdy konto sklepu jest wyłączone po błędach: wiersz otwarcia czeka i pójdzie sam po włączeniu konta. */
export const POWOD_OTWARCIA_KONTO_WYLACZONE = 'konto sklepu jest wyłączone po błędach; zmiana pójdzie sama po ponownym włączeniu konta'

/** Powód „konto tylko czyta” w alercie dla biura: bez nazw technicznych (wersja konta, adapter). */
export const POWOD_OTWARCIA_TYLKO_ODCZYT = 'konto sklepu jest podłączone tylko do odczytu'

type Klient = PrismaClient | Prisma.TransactionClient

/**
 * Alert „zmień status w sklepie”: jeden otwarty na zamówienie (klucz deduplikacji), a po zamknięciu poprzedniego nowa
 * porażka daje nowy alert (klucz zamkniętego zwolniony, jak w `alertZastepujacy` rdzenia).
 */
async function alertOtworzRecznie(db: Klient, orderId: string, powod: string, opts: { zamknieteWSklepie?: boolean } = {}): Promise<void> {
  // poza transakcją rdzenia (worker zapisów, plan): krótka transakcja pod blokadą zamówienia, żeby równoległy odczyt z
  // kanału nie nadpisał flag starą kopią. W transakcji przywrócenia blokada już jest (ponowne wzięcie przechodzi od razu).
  if ('$transaction' in db) return runTx(db as PrismaClient, (tx) => alertOtworzReczniePodBlokada(tx, orderId, powod, opts))
  return alertOtworzReczniePodBlokada(db, orderId, powod, opts)
}

async function alertOtworzReczniePodBlokada(db: Tx, orderId: string, powod: string, opts: { zamknieteWSklepie?: boolean }): Promise<void> {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { organizationId: true, channel: true, channelAccountId: true, externalId: true, channelNumber: true } })
  if (!o) return
  // blokady jak w rdzeniu: tylko zamówienie, bez wierszy stanów
  await advisoryLock(db, orderLockKey(o))
  // nazwa konta jak w panelu (nazwa nadana przez firmę albo domena sklepu), nie identyfikator techniczny
  const cfg = await db.channelConfig.findFirst({ where: { channel: o.channel, channelAccountId: o.channelAccountId }, select: { name: true, config: true } })
  const konto = accountDisplayName(o.channel, o.channelAccountId, cfg?.name, cfg?.config)
  const klucz = `otworz-recznie:${orderId}`
  await db.alert.updateMany({ where: { dedupeKey: klucz, closedAt: { not: null } }, data: { dedupeKey: null } })
  const nr = o.channelNumber ?? o.externalId
  // znacznik dla ingestu: pierwszy odczyt „otwarte” ze sklepu zamknie alert (`updateOrder`); atomowo, bez nadpisania flag
  await db.$executeRaw`UPDATE "Order" SET flags = (CASE WHEN jsonb_typeof(flags) = 'object' THEN flags ELSE '{}'::jsonb END) || jsonb_build_object('otworzRecznie', true) WHERE id = ${orderId}`
  const tekst = opts.zamknieteWSklepie ? tekstZamknieteWSklepie(konto, nr) : tekstOtworzRecznie(konto, nr, powod)
  // otwarty alert już jest (np. konto było wyłączone, a teraz sklep odmówił): bez drugiego, treść z najnowszym powodem
  if (!(await alert(db, ALERT_OTWORZ_RECZNIE, orderId, tekst, klucz))) await db.alert.updateMany({ where: { dedupeKey: klucz, closedAt: null }, data: { message: tekst.slice(0, 2000) } })
}

/** Zamknięcie alertu „zmień status w sklepie” (otwarcie przeszło); klucz zwolniony dla ewentualnej kolejnej sprawy. */
async function zamknijAlertOtworzRecznie(db: Klient, orderId: string, now: Date): Promise<void> {
  await db.alert.updateMany({ where: { kind: ALERT_OTWORZ_RECZNIE, ref: orderId, closedAt: null }, data: { closedAt: now, dedupeKey: null } })
}

/** Co zrobić z otwarciem w sklepie: wiersz zapisu (referencja, status docelowy) albo alert z powodem. */
export type PlanOtwarcia = { reference: string; channelStatus: string; uwaga?: string } | { powod: string }

/**
 * Plan otwarcia w sklepie dla zamówienia (konto, tryb, manifest); odczyt bez blokady zamówienia, więc wołający może go
 * zrobić przed transakcją przywrócenia. null = zamówienie bez sklepu po drugiej stronie albo dosyłka (nic do zrobienia).
 */
export async function planOtwarcia(db: PrismaClient, registry: AdapterRegistry, o: { id: string; channel: Channel; channelAccountId: string; externalId: string }): Promise<PlanOtwarcia | null> {
  if (BEZ_SKLEPU.includes(o.channel) || jestDosylka(o.externalId)) return null
  const k = await kontoOtwarcia(db, registry, o)
  const powod = powodBrakuOtwarcia(k.acc, k.statusMode, k.manifest)
  if (powod) return { powod }
  // konto wyłączone po błędach: wiersz czeka na „Włącz ponownie”, a do tego czasu alert na zamówieniu (zamyka go udany zapis)
  const uwaga = k.acc?.wylaczonePoBledach ? POWOD_OTWARCIA_KONTO_WYLACZONE : undefined
  return { reference: refZapisu(organizationIdOf(db), 'STATUS', o.id, KLUCZ_PRZYWROCENIA), channelStatus: k.manifest!.channelBehavior!.reopenStatus!, ...(uwaga ? { uwaga } : {}) }
}

/**
 * Zapis planu otwarcia: wiersz `PRZYWROCONE` (OCZEKUJE) albo alert „zmień status w sklepie”. Działa także w transakcji
 * przywrócenia (karta: `markPaid` z `poPrzywroceniu`), żeby odczyt „anulowane” z kanału po zdjęciu blokady zamówienia
 * widział zlecenie. Idempotentne (unikalny wiersz, alert z kluczem).
 */
export async function zapiszOtwarcie(db: Klient, o: { id: string; channel: Channel; channelAccountId: string }, plan: PlanOtwarcia, now: Date): Promise<'ZLECONE' | 'ALERT'> {
  if ('powod' in plan) {
    await alertOtworzRecznie(db, o.id, plan.powod)
    return 'ALERT'
  }
  await db.channelWrite.createMany({
    data: [
      {
        orderId: o.id,
        channel: o.channel,
        channelAccountId: o.channelAccountId,
        kind: 'STATUS',
        key: KLUCZ_PRZYWROCENIA,
        channelStatus: plan.channelStatus,
        mode: 'PRACA',
        state: 'OCZEKUJE',
        reference: plan.reference,
        nextAttemptAt: now,
        createdAt: now,
      },
    ],
    skipDuplicates: true,
  })
  if (plan.uwaga) await alertOtworzRecznie(db, o.id, plan.uwaga)
  return 'ZLECONE'
}

/**
 * Zlecenie otwarcia w kanale po przywróceniu z karty. Idempotentne: drugi raz nie tworzy wiersza ani alertu.
 * ZLECONE = wiersz zapisu (OCZEKUJE, wykonuje worker); ALERT = sklep nie otworzy sam; NIC = zamówienie nie jest
 * przywrócone (np. znów anulowane), dosyłka albo kanał bez sklepu.
 */
export async function zlecOtwarcieWKanale(db: PrismaClient, orderId: string, ctx: { registry: AdapterRegistry; now?: Date }): Promise<'ZLECONE' | 'ALERT' | 'NIC'> {
  const now = ctx.now ?? new Date()
  const o = await db.order.findUnique({ where: { id: orderId }, select: { id: true, channel: true, channelAccountId: true, status: true, externalId: true } })
  if (!o || o.status === 'ANULOWANE' || o.status === 'NOWE') return 'NIC'
  const plan = await planOtwarcia(db, ctx.registry, o)
  return plan ? zapiszOtwarcie(db, o, plan, now) : 'NIC'
}

/**
 * Plan: przywrócone z karty (zdarzenie `OPLACONE_PO_ANULOWANIU` od osoby, okno planu) bez zlecenia otwarcia i bez alertu
 * „zmień status w sklepie” dostają je teraz (przerwa między przyciskiem a zleceniem, np. błąd bazy po `markPaid`).
 */
async function uzupelnijOtwarcia(db: PrismaClient, registry: AdapterRegistry, since: Date, now: Date): Promise<number> {
  const zdarzenia = await db.orderEvent.findMany({
    where: {
      kind: ZDARZENIE_PRZYWROCENIA,
      actorId: { startsWith: 'user:' },
      createdAt: { gte: since },
      // zamówienia bez sklepu (ręczne) i dosyłki nie mają czego otwierać: bez nich zapytanie nie wraca do nich co przebieg
      order: { status: { notIn: ['ANULOWANE', 'NOWE'] }, channel: { notIn: [...BEZ_SKLEPU] }, AND: [BEZ_DOSYLEK], channelWrites: { none: { kind: 'STATUS', key: KLUCZ_PRZYWROCENIA } } },
    },
    select: { orderId: true },
    take: 500,
  })
  const ids = [...new Set(zdarzenia.map((z) => z.orderId))]
  if (!ids.length) return 0
  const zAlertem = new Set((await db.alert.findMany({ where: { kind: ALERT_OTWORZ_RECZNIE, ref: { in: ids } }, select: { ref: true } })).map((a) => a.ref))
  let n = 0
  for (const id of ids) {
    if (zAlertem.has(id)) continue
    if ((await zlecOtwarcieWKanale(db, id, { registry, now })) === 'ZLECONE') n++
  }
  return n
}

export interface PlanStats {
  statusy: number
  nadania: number
  /** alerty „anuluj ręcznie w sklepie” (sklep, który nie przyjmie anulowania nieopłaconego z Kompletora). */
  anulowaniaReczne?: number
  /** zlecenia otwarcia w sklepie dołożone przez plan (przywrócone z karty bez zlecenia). */
  otwarcia?: number
  /** Błędy planowania per konto (bez danych klientów); jedno konto nie zatrzymuje reszty. */
  bledyPlanu: string[]
}

/**
 * pkt 2: wiersze `ChannelWrite` dla zamówień, których status jest w mapie konta, i dla numerów nadania (zdarzenie
 * NUMER_NADANIA_GOTOWY albo numer wpisany przy „Wysłane”). Idempotentne: unikalność (zamówienie, rodzaj, klucz) +
 * `skipDuplicates`. Tylko konta, których adapter ma zdolność zapisu danego rodzaju; konto w cieniu = wiersz CIEN.
 */
export async function zaplanujZapisy(db: PrismaClient, registry: AdapterRegistry, ctx: { now?: Date } = {}): Promise<PlanStats> {
  const now = ctx.now ?? new Date()
  const since = new Date(now.getTime() - OKNO_PLANOWANIA_MS)
  const organizationId = organizationIdOf(db)
  const konta = await kontaDoPlanu(db, registry)
  // „Anuluj nieopłacone także w sklepie” (Ustawienia → Przewoźnicy); wyłączone = anulowanie tylko u nas
  const automaty = await automatyWysylki(db)
  const anulowanieWKanale = automaty.anulowanieWKanale
  const stats: PlanStats = { statusy: 0, nadania: 0, anulowaniaReczne: 0, bledyPlanu: [] }
  // statusy firmy tylko, gdy któreś konto ma nadpisanie (inaczej bez zapytania)
  const defs = [...konta.values()].some((k) => Object.keys(k.mapaFirmy).length) ? (await statusyFirmy(db)).statusy : []
  const row: RowFn = (k, orderId, kind, key, extra) => {
    const mode = kind === 'STATUS' ? k.statusMode : k.trackingMode
    return {
      orderId,
      channel: k.settings.channel,
      channelAccountId: k.settings.channelAccountId,
      kind,
      key,
      mode,
      state: mode === 'PRACA' ? 'OCZEKUJE' : 'CIEN',
      reference: refZapisu(organizationId, kind, orderId, key),
      nextAttemptAt: now,
      createdAt: now,
      ...(mode === 'PRACA' ? {} : { doneAt: now }),
      ...extra,
    }
  }
  // statusy
  for (const k of konta.values()) {
    if (!k.manifest?.capabilities.includes('order.status.write') || k.manifest.readOnly) continue
    // konto w PRACA, które i tak nie zapisze (np. zapis wyłączony) — bez wierszy; po włączeniu
    // zapisu okno 2 dób samo ogranicza, co pójdzie do sklepu. Konto w cieniu dalej dostaje „wysłałbym”.
    if (k.statusMode === 'PRACA' && powodBlokady(k.settings, 'PRACA', k.manifest, 'order.status.write')) continue
    const keys = (Object.keys(k.mapa) as StatusMapKey[]).filter((x) => x !== KLUCZ_OPLACONE)
    if (k.mapa.OPLACONE) {
      try {
        stats.statusy += await zaplanujOplacone(db, k, since, row, defs)
      } catch (e) {
        stats.bledyPlanu.push(`opłacone ${accLabel(k.settings)}: ${msg(e)}`)
      }
    }
    const bazyFirmy = defs.filter((d) => k.mapaFirmy[d.key] && etapDoSklepu(d.baseStatus)).map((d) => d.baseStatus)
    if (!keys.length && !bazyFirmy.length) continue
    try {
    const statuses = [...new Set([...keys.map((x) => (x === 'ANULOWANE_NIEOPLACONE' ? 'ANULOWANE' : x)), ...bazyFirmy])] as OrderStatus[]
    const orders = await db.order.findMany({
      // zamknięte przy przejściu z BaseLinkera w stanie z chwili cięcia: ten status w sklepie ustawił BaseLinker (zamknięcie
      // tylko podbiło updatedAt); późniejsze przejście w Kompletorze idzie do sklepu normalnie
      // dosyłka (podzamówienie `…#dosle-n`) nie ma własnego statusu w sklepie: sklep zna tylko zamówienie główne
      where: { channel: k.settings.channel, channelAccountId: k.settings.channelAccountId, updatedAt: { gte: since }, status: { in: statuses }, AND: [BEZ_STANU_Z_PUNKTU_CIECIA, BEZ_DOSYLEK] },
      select: { id: true, status: true, cancelReason: true, carrier: true, companyStatus: true },
      take: 5000,
    })
    const data: Prisma.ChannelWriteCreateManyInput[] = []
    for (const o of orders) {
      const z = zapisStatusu(o, k, defs)
      if (!z) continue
      // „Anuluj nieopłacone także w sklepie” wyłączone = anulowanie po terminie tylko u nas
      if (z.key === 'ANULOWANE_NIEOPLACONE' && !anulowanieWKanale) continue
      data.push(row(k, o.id, 'STATUS', z.key, { channelStatus: z.channelStatus }))
    }
    if (data.length) stats.statusy += (await db.channelWrite.createMany({ data, skipDuplicates: true })).count
    } catch (e) {
      stats.bledyPlanu.push(`statusy ${accLabel(k.settings)}: ${msg(e)}`)
    }
  }
  // numery nadania: zdarzenie NUMER_NADANIA_GOTOWY (dosyłka też: wiersz ma id dosyłki, a numer zamówienia głównego
  // i znacznik `dosylka` dobiera wykonanie z `externalId` dosyłki, bez osobnego pola w ChannelWrite) (przesyłka utworzona) albo numer wpisany przy „Wysłane”
  try {
    stats.nadania += await zaplanujNadania(db, konta, since, row, automaty.linkSledzeniaDoSklepu)
  } catch (e) {
    stats.bledyPlanu.push(`numery nadania: ${msg(e)}`)
  }
  // przywrócone z karty bez zlecenia otwarcia w sklepie (przerwa po przycisku) → zlecenie albo alert
  try {
    stats.otwarcia = await uzupelnijOtwarcia(db, registry, since, now)
  } catch (e) {
    stats.bledyPlanu.push(`otwarcie przywróconych: ${msg(e)}`)
  }
  // anulowane nieopłacone na kontach, które zapisują statusy, a sklep nie przyjmie anulowania → alert dla biura
  if (anulowanieWKanale) {
    for (const k of konta.values()) {
      try {
        stats.anulowaniaReczne! += await alertyAnulowaniaRecznego(db, k, since)
      } catch (e) {
        stats.bledyPlanu.push(`anulowanie w sklepie ${accLabel(k.settings)}: ${msg(e)}`)
      }
    }
  }
  return stats
}

/**
 * Wiersze „opłacone” (A-572): zamówienia konta opłacone w całości linkiem do płatności w oknie planowania (zdarzenie
 * `OPLACONE` z `system:payu`), dziś opłacone i na etapie przed pierwszym etapem z własnym statusem w sklepie
 * (`etapyDlaOplaconego`, także statusy firmy), bez zapisu statusu nowszego etapu w kolejce. Raz na zamówienie.
 */
async function zaplanujOplacone(db: PrismaClient, k: KontoPlan, since: Date, row: RowFn, defs: readonly StatusFirmyT[]): Promise<number> {
  // zapytanie po etapach z mapy konta; statusy firmy odcinają per zamówienie (przewoźnik, przypisany status firmy)
  const etapy = etapyDlaOplaconego(k.mapa)
  if (!etapy.length) return 0
  const kandydaci = await db.orderEvent.findMany({
    where: {
      kind: 'OPLACONE',
      createdAt: { gte: since },
      actorId: AKTOR_WPLATY_ONLINE,
      order: {
        channel: k.settings.channel,
        channelAccountId: k.settings.channelAccountId,
        paymentState: 'PAID',
        OR: [{ status: { in: etapy } }, { status: 'DO_WYJASNIENIA', OR: [{ statusBeforeClarify: null }, { statusBeforeClarify: { in: etapy } }] }],
        AND: [BEZ_STANU_Z_PUNKTU_CIECIA, BEZ_DOSYLEK],
      },
    },
    select: { orderId: true, order: { select: { status: true, statusBeforeClarify: true, carrier: true, companyStatus: true } } },
    distinct: ['orderId'],
    take: 5000,
  })
  const zdarzenia = kandydaci.filter((z) => oplaconeWEtapie(z.order, etapyDlaOplaconego(k.mapa, etapyFirmyZamowienia(k.mapaFirmy, defs, z.order))))
  if (!zdarzenia.length) return 0
  const ids = zdarzenia.map((z) => z.orderId)
  const pozniejsze = await db.channelWrite.findMany({
    where: { orderId: { in: ids }, channel: k.settings.channel, channelAccountId: k.settings.channelAccountId, kind: 'STATUS', key: { not: KLUCZ_OPLACONE }, state: { in: [...STANY_ZAPISU_W_SKLEPIE] }, ...BEZ_POMINIETYCH },
    select: { orderId: true },
    distinct: ['orderId'],
  })
  const bez = new Set(pozniejsze.map((p) => p.orderId))
  const data = ids.filter((id) => !bez.has(id)).map((id) => row(k, id, 'STATUS', KLUCZ_OPLACONE, { channelStatus: k.mapa.OPLACONE! }))
  return data.length ? (await db.channelWrite.createMany({ data, skipDuplicates: true })).count : 0
}

/** Dopisek dosyłki (lib/rdzen/brakuje.ts): `…#dosle-n`, także po paczce z podziału (`…#paczka-1#dosle-2`). */
const DOSYLKA_RE = /#dosle-\d+$/

/** Dosyłka = podzamówienie z dopiskiem `#dosle-n`; paczka z ręcznego podziału (`#paczka-n`) nie jest dosyłką. */
export function jestDosylka(externalId: string): boolean {
  return DOSYLKA_RE.test(externalId)
}

/** Warunek Prisma: bez dosyłek (plan statusów). */
const BEZ_DOSYLEK: Prisma.OrderWhereInput = { NOT: { externalId: { contains: '#dosle-' } } }

/** Powód pominięcia numeru dosyłki w kanale, który ma jeden numer nadania na zamówienie (nadpisuje poprzedni). */
export const POWOD_DOSYLKA_NADPISANIE = 'dosyłka: kanał przyjmuje jeden numer nadania na zamówienie (numer głównej paczki zostaje)'

/** Kanały bez sklepu po drugiej stronie (zamówienia ręczne, API, dostawca AI): nie ma czego anulować. */
const BEZ_SKLEPU: readonly Channel[] = ['RECZNE', 'AI']
/** Kanał bez sklepu po drugiej stronie (zamówienie ręczne, AI): nie ma czego otwierać ani zapisywać. */
export const kanalBezSklepu = (c: Channel): boolean => BEZ_SKLEPU.includes(c)

/**
 * Dlaczego anulowanie nieopłaconego po terminie nie pójdzie do sklepu tego konta, choć konto zapisuje statusy (null =
 * pójdzie przez host albo konto i tak nic nie zapisuje). Teksty dla biura, bez żargonu.
 * (wariant A): przeszkodą musi być sam kanał (brak sprawdzenia płatności przed anulowaniem albo brak
 * statusu w mapie konta). Konto zablokowane konfiguracją (wyłączone, zapis wyłączony, moduł tylko do odczytu, brak
 * adaptera, podgląd) = null, tak jak bez wierszy zapisu: w okresie przejścia takim sklepem rządzi BaseLinker i to on
 * anuluje zamówienie, więc polecenie „anuluj ręcznie” byłoby fałszywe, a alert na każde zamówienie zalałby biuro.
 */
export function powodAnulowaniaRecznego(k: Pick<KontoPlan, 'settings' | 'manifest' | 'mapa' | 'statusMode'>): string | null {
  if (powodBlokady(k.settings, k.statusMode, k.manifest, 'order.status.write')) return null
  if (!k.manifest?.channelBehavior?.unpaidGuard) return 'ten sklep nie pozwala bezpiecznie anulować nieopłaconego zamówienia z Kompletora'
  if (!k.mapa.ANULOWANE_NIEOPLACONE) return 'w ustawieniach konta nie ma statusu sklepu dla „Anulowane: brak płatności w terminie”'
  return null
}

/**
 * Konto w trybie aktywnym z włączonym zapisem (statusy prowadzi Kompletor), którego sklep nie przyjmie anulowania
 * nieopłaconego: jeden alert na zamówienie (klucz zamówienia), żeby biuro anulowało ręcznie, zanim klient zapłaci za
 * zwolniony towar. Konto w podglądzie albo z wyłączonym zapisem: nic (sklepem i statusami rządzi BaseLinker).
 */
async function alertyAnulowaniaRecznego(db: PrismaClient, k: KontoPlan, since: Date): Promise<number> {
  if (k.statusMode !== 'PRACA' || BEZ_SKLEPU.includes(k.settings.channel)) return 0
  const powod = powodAnulowaniaRecznego(k)
  if (!powod) return 0
  const orders = await db.order.findMany({
    where: { channel: k.settings.channel, channelAccountId: k.settings.channelAccountId, status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID', updatedAt: { gte: since } },
    select: { id: true, externalId: true, channelNumber: true },
    take: 500,
  })
  for (const o of orders) {
    await alert(
      db,
      ALERT_ANULOWANIE_RECZNE,
      accLabel(k.settings),
      `Sklep ${accLabel(k.settings)}, zamówienie ${o.channelNumber ?? o.externalId}: anulowane w Kompletorze (brak płatności w terminie), w sklepie dalej czeka na płatność. Anuluj je ręcznie w sklepie, żeby klient nie zapłacił za zwolniony towar. Powód: ${powod}.`,
      `anulowanie-recznie:${o.id}`,
    )
  }
  return orders.length
}

type RowFn = (k: KontoPlan, orderId: string, kind: 'STATUS' | 'NADANIE', key: string, extra: Partial<Prisma.ChannelWriteCreateManyInput>) => Prisma.ChannelWriteCreateManyInput

/**
 * Adresy stron śledzenia dla numerów nadania (`orderId|numer` → link), z przesyłki utworzonej w Kompletorze; link tylko
 * z modułu samego przewoźnika (lib/wysylka/link-sledzenia.ts). Plan woła to wyłącznie przy włączonym „Wysyłaj do sklepu
 * link do śledzenia paczki”: link trafia do sklepu razem z numerem (np. notatka zamówienia Woo, adres przewoźnika w Empiku).
 */
async function linkiSledzenia(db: PrismaClient, pary: { orderId: string; nr: string }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!pary.length) return out
  const rows = await db.shipment.findMany({
    where: { orderId: { in: [...new Set(pary.map((x) => x.orderId))] }, trackingNumber: { in: [...new Set(pary.map((x) => x.nr))] }, state: 'UTWORZONA', extraNo: 0 },
    select: { orderId: true, trackingNumber: true, carrier: true, adapterKey: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  for (const s of rows) {
    const link = linkSledzenia(s.carrier, s.trackingNumber, s.adapterKey)
    if (link && s.trackingNumber) out.set(`${s.orderId}|${s.trackingNumber}`, link)
  }
  return out
}

async function zaplanujNadania(db: PrismaClient, konta: Map<string, KontoPlan>, since: Date, row: RowFn, linkDoSklepu = false): Promise<number> {
  // żadne konto nie zapisuje numerów nadania (sklepy tylko do odczytu): bez zapytania co 30 s
  if (![...konta.values()].some((k) => k.manifest?.capabilities.includes('order.tracking.write') && !k.manifest.readOnly)) return 0
  const events = await db.$queryRaw<{ orderId: string; channel: Channel; channelAccountId: string; nadanie: string | null; przewoznik: string | null; url: string | null; carrier: string | null; zrodlo: string }[]>`
    SELECT o.id AS "orderId", o.channel, o."channelAccountId", x.nadanie, x.przewoznik, x.url, o.carrier::text AS carrier, x.zrodlo
    FROM (
      SELECT a.after->>'orderId' AS "orderId", a.after->>'trackingNumber' AS nadanie, a.after->>'carrier' AS przewoznik, a.after->>'url' AS url, a."createdAt", 'P' AS zrodlo
      FROM "AuditLog" a WHERE a.entity = ${ZDARZENIE_NUMER_NADANIA} AND a."createdAt" >= ${since}
        -- numer anulowanej przesyłki nie idzie do kanału
        AND NOT EXISTS (SELECT 1 FROM "Shipment" s WHERE s.id = a."entityId" AND s.state = 'ANULOWANA')
      UNION ALL
      SELECT e."orderId", e.data->>'nadanie', e.data->>'przewoznik', e.data->>'url', e."createdAt", 'W'
      FROM "OrderEvent" e WHERE e.kind = 'WYSLANE' AND e."createdAt" >= ${since} AND jsonb_typeof(e.data) = 'object' AND e.data ? 'nadanie'
    ) x JOIN "Order" o ON o.id = x."orderId"
    ORDER BY x."createdAt" LIMIT 5000`
  // jeden wiersz na (zamówienie, numer); ten sam numer z przesyłki i ze zdarzenia „Wysłane” (numer wpisany przy
  // „Wysłane” tworzy przesyłkę ręczną) bierze przewoźnika z przesyłki: to ten wybrany przy numerze
  const plan = new Map<string, { data: Prisma.ChannelWriteCreateManyInput; zPrzesylki: boolean }>()
  // wyłączone (domyślnie) = bez zapytania o przesyłki: do sklepu idzie sam numer, jak przed dodaniem linków
  const linki = linkDoSklepu ? await linkiSledzenia(db, events.filter((e) => !e.url && e.nadanie?.trim()).map((e) => ({ orderId: e.orderId, nr: e.nadanie!.trim() }))) : new Map<string, string>()
  for (const e of events) {
    const k = konta.get(accLabel(e))
    const nr = e.nadanie?.trim() ?? ''
    if (!k || !NUMER_NADANIA_RE.test(nr)) continue
    if (!k.manifest?.capabilities.includes('order.tracking.write') || k.manifest.readOnly) continue
    if (k.trackingMode === 'PRACA' && powodBlokady(k.settings, 'PRACA', k.manifest, 'order.tracking.write')) continue
    const url = e.url && /^https:\/\/\S{1,300}$/i.test(e.url) ? e.url : (linki.get(`${e.orderId}|${nr}`) ?? null)
    const klucz = `${e.orderId}|${nr}`
    const zPrzesylki = e.zrodlo === 'P'
    if (plan.get(klucz)?.zPrzesylki === true || (plan.has(klucz) && !zPrzesylki)) continue
    plan.set(klucz, { data: row(k, e.orderId, 'NADANIE', nr, { carrier: przewoznikDoKanalu(e.przewoznik, e.carrier).slice(0, 40), trackingUrl: url }), zPrzesylki })
  }
  const data = [...plan.values()].map((x) => x.data)
  return data.length ? (await db.channelWrite.createMany({ data, skipDuplicates: true })).count : 0
}

// ─── Wykonanie zapisów ───────────────────────────────────────────────────────

export interface RunStats {
  /** zamówienie poszło dalej niż status wiersza — bez wywołania kanału (nie cofamy sklepu). */
  pominiete: number
  wyslane: number
  ponowienia: number
  bledy: number
  niejednoznaczne: number
  porzucone: number
}

type Claimed = { id: string; orderId: string; channel: Channel; channelAccountId: string; kind: 'STATUS' | 'NADANIE'; key: string; channelStatus: string | null; carrier: string | null; trackingUrl: string | null; reference: string; attempts: number }

async function claim(db: PrismaClient, now: Date): Promise<Claimed[]> {
  // zajęcie atomowe (UPDATE … FOR UPDATE SKIP LOCKED): dwa przebiegi workera nie dostaną tego samego wiersza
  return db.$queryRaw<Claimed[]>`
    UPDATE "ChannelWrite" w SET state = 'WYSYLANIE', "lockedAt" = ${now}, attempts = w.attempts + 1
    WHERE w.id IN (
      SELECT id FROM "ChannelWrite" WHERE state = 'OCZEKUJE' AND "nextAttemptAt" <= ${now}
      ORDER BY "createdAt", id LIMIT ${PACZKA} FOR UPDATE SKIP LOCKED)
    RETURNING w.id, w."orderId", w.channel, w."channelAccountId", w.kind::text AS kind, w.key, w."channelStatus", w.carrier, w."trackingUrl", w.reference, w.attempts`
}

/** czytelna nazwa klucza wiersza statusu: etap z mapy enumu albo nazwa statusu firmy (`F:<klucz>`). */
export function nazwaKluczaZapisu(key: string, defs: readonly Pick<StatusFirmyT, 'key' | 'name'>[]): string {
  if (key === KLUCZ_PRZYWROCENIA) return 'Przywrócone po wpłacie (otwarcie w sklepie)'
  const etap = ETYKIETY_KLUCZY[key as StatusMapKey]
  if (etap) return etap
  if (!key.startsWith(KLUCZ_FIRMY)) return key
  const k = key.slice(KLUCZ_FIRMY.length)
  return defs.find((d) => d.key === k)?.name ?? k
}

/** Statusy firmy czytane raz na przebieg: dopiero przy pierwszym wierszu `F:`. */
type DefsFirmy = () => Promise<StatusFirmyT[]>
const defsLeniwie = (db: PrismaClient): DefsFirmy => {
  let p: Promise<StatusFirmyT[]> | null = null
  return () => (p ??= statusyFirmy(db).then((x) => x.statusy))
}

async function alertZapisu(db: PrismaClient, kind: string, w: Pick<Claimed, 'id' | 'orderId' | 'channel' | 'channelAccountId' | 'kind' | 'key' | 'attempts'>, tekst: string, now: Date, defs: DefsFirmy): Promise<void> {
  const o = await db.order.findUnique({ where: { id: w.orderId }, select: { externalId: true, channelNumber: true } })
  const nr = o?.channelNumber ?? o?.externalId ?? w.orderId
  const co = w.kind === 'STATUS' ? `status „${nazwaKluczaZapisu(w.key, w.key.startsWith(KLUCZ_FIRMY) ? await defs().catch(() => []) : [])}”` : `numer nadania ${w.key}`
  await alert(db, kind, accLabel(w), `Sklep ${accLabel(w)}, zamówienie ${nr}: ${co} — ${tekst}`.slice(0, 2000), `zapis:${w.id}:${kind}:${w.attempts}:${now.toISOString()}`)
}

/**
 * pkt 2–5: wykonuje oczekujące zapisy statusów i numerów nadania. Każdy wiersz osobno (błąd jednego nie zatrzymuje
 * reszty); stan WYSYLANIE ustawiany PRZED wywołaniem kanału, więc podwójny przebieg nie zapisze drugi raz.
 */
export async function wykonajZapisy(db: PrismaClient, ctx: HostCtx): Promise<RunStats> {
  const now = ctx.now ?? new Date()
  const stats: RunStats = { pominiete: 0, wyslane: 0, ponowienia: 0, bledy: 0, niejednoznaczne: 0, porzucone: 0 }
  const clock = () => ctx.now ?? new Date()
  const defs = defsLeniwie(db)
  // porzucone w trakcie zapisu (przebieg padł): nie wiadomo, czy kanał zapisał → człowiek
  const stale = await db.channelWrite.findMany({ where: { state: 'WYSYLANIE', lockedAt: { lt: new Date(now.getTime() - PORZUCONY_MS) } } })
  for (const w of stale) {
    const r = await db.channelWrite.updateMany({ where: { id: w.id, state: 'WYSYLANIE', lockedAt: w.lockedAt }, data: { state: 'NIEJEDNOZNACZNY', lastError: 'przebieg przerwany w trakcie zapisu: sprawdź w sklepie i kliknij „Wypchnij teraz”', lockedAt: null } })
    if (r.count) {
      stats.porzucone++
      await alertZapisu(db, 'KANAL_ZAPIS_NIEJEDNOZNACZNY', { ...w, kind: w.kind }, 'przebieg przerwany w trakcie zapisu, nie wiadomo, czy sklep go wykonał', now, defs)
      if (w.key === KLUCZ_PRZYWROCENIA) await alertOtworzRecznie(db, w.orderId, 'przebieg przerwany w trakcie zmiany statusu, nie wiadomo, czy sklep ją przyjął')
    }
  }
  const started = Date.now()
  let rows = await claim(db, now)
  if (!rows.length) return stats
  const accounts = new Map((await loadChannelAccounts(db, { activeOnly: false })).map((a) => [accLabel(a), a]))
  const modes = new Map((await db.channelConfig.findMany({ select: { channel: true, channelAccountId: true, statusMode: true, trackingMode: true } })).map((c) => [accLabel(c), c]))
  const adapters = new Map<string, ChannelAdapter | string>()
  const finish = async (id: string, data: Prisma.ChannelWriteUpdateManyMutationInput) => {
    const r = await db.channelWrite.updateMany({ where: { id, state: 'WYSYLANIE' }, data: { lockedAt: null, ...data } })
    if (!r.count) console.warn(`[${ZAPIS_KANALOW_JOB}] wiersz ${id} zabrany w trakcie zapisu (wynik ${String(data.state)} nie zapisany)`)
    return r
  }
  for (;;) {
  for (const w of rows) {
    try {
      // zajęcie odświeżone tuż przed wywołaniem kanału — próg porzucenia liczy się od tej chwili
      const fresh = await db.channelWrite.updateMany({ where: { id: w.id, state: 'WYSYLANIE' }, data: { lockedAt: clock() } })
      if (!fresh.count) continue
      const label = accLabel(w)
      const acc = accounts.get(label)
      const m = modes.get(label)
      const cap: Capability = w.kind === 'STATUS' ? 'order.status.write' : 'order.tracking.write'
      const why = !acc || !m ? 'brak konta' : powodBlokady(acc, w.kind === 'STATUS' ? m.statusMode : m.trackingMode, ctx.registry.get(acc.adapterKey)?.manifest, cap)
      if (why && acc?.wylaczonePoBledach) {
        // konto wyłączone po błędach — wiersz czeka (bez próby), po „Włącz ponownie” pójdzie sam
        await finish(w.id, { state: 'OCZEKUJE', attempts: w.attempts - 1, nextAttemptAt: new Date(now.getTime() + ODLOZENIE_WYLACZONEGO_MS), lastError: `nic nie wysłano: ${why}`.slice(0, 1000) })
        // otwarcie przywróconego czeka bez limitu: obsługa ma to widzieć na karcie (jeden alert, klucz deduplikacji)
        if (w.key === KLUCZ_PRZYWROCENIA) await alertOtworzRecznie(db, w.orderId, POWOD_OTWARCIA_KONTO_WYLACZONE)
        stats.ponowienia++
        continue
      }
      if (why) {
        // warunek zapisu przestał być spełniony po zaplanowaniu: nic nie wysyłamy, wiersz czeka na „Wypchnij teraz”
        await finish(w.id, { state: 'BLAD', lastError: `nic nie wysłano: ${why}` })
        if (w.key === KLUCZ_PRZYWROCENIA) await alertOtworzRecznie(db, w.orderId, why)
        stats.bledy++
        continue
      }
      let a = adapters.get(label)
      if (a === undefined) {
        try {
          a = await createAccountAdapter(db, ctx.registry, acc!, ctx.secrets, adapterOpts(ctx))
        } catch (e) {
          a = `zła konfiguracja konta: ${msg(e)}`
        }
        adapters.set(label, a)
      }
      if (typeof a === 'string') {
        await finish(w.id, { state: 'BLAD', lastError: `nic nie wysłano: ${a}` })
        await alertZapisu(db, 'KANAL_ZAPIS_BLAD', w, a, now, defs)
        if (w.key === KLUCZ_PRZYWROCENIA) await alertOtworzRecznie(db, w.orderId, a)
        stats.bledy++
        continue
      }
      const out = await wykonajJeden(db, a, w, defs, acc!)
      if (out === 'POMINIETE' || 'pominiete' in out) {
        const powod = out === 'POMINIETE' ? 'zamówienie poszło dalej' : out.pominiete
        await finish(w.id, { state: 'WYSLANE', doneAt: now, lastError: null, result: `pominięte: ${powod}`.slice(0, 200) })
        stats.pominiete++
      } else if (out.kind === 'OK') {
        await finish(w.id, { state: 'WYSLANE', doneAt: now, lastError: null, result: out.externalRef?.slice(0, 200) ?? null })
        // otwarcie przeszło (np. po „Wypchnij teraz”): alert „zmień status w sklepie” jest załatwiony
        if (w.key === KLUCZ_PRZYWROCENIA) {
          await zamknijAlertOtworzRecznie(db, w.orderId, now)
          await ponowZapisyPoOtwarciu(db, w.orderId, now)
        }
        stats.wyslane++
      } else if (out.kind === 'PRZEJSCIOWY' && out.odlozone) {
        // host odłożył zapis (limit tempa, wyłączenie) — nic nie wyszło, więc próba się nie liczy
        await finish(w.id, { state: 'OCZEKUJE', attempts: w.attempts - 1, nextAttemptAt: new Date(now.getTime() + Math.max(1_000, out.retryAfterMs ?? 60_000)), lastError: out.message.slice(0, 1000) })
        stats.ponowienia++
      } else if (out.kind === 'PRZEJSCIOWY' && w.attempts < MAX_PROB) {
        const delay = Math.max(out.retryAfterMs ?? 0, BACKOFF_MS[Math.min(w.attempts - 1, BACKOFF_MS.length - 1)]!)
        await finish(w.id, { state: 'OCZEKUJE', nextAttemptAt: new Date(now.getTime() + delay), lastError: out.message.slice(0, 1000) })
        stats.ponowienia++
      } else if (out.kind === 'NIEJEDNOZNACZNY') {
        await finish(w.id, { state: 'NIEJEDNOZNACZNY', lastError: out.message.slice(0, 1000) })
        await alertZapisu(db, 'KANAL_ZAPIS_NIEJEDNOZNACZNY', w, `nie wiadomo, czy sklep zapisał (${out.message.slice(0, 300)}); sprawdź w sklepie i kliknij „Wypchnij teraz”`, now, defs)
        if (w.key === KLUCZ_PRZYWROCENIA) await alertOtworzRecznie(db, w.orderId, `nie wiadomo, czy sklep przyjął zmianę statusu (${out.message.slice(0, 300)})`)
        stats.niejednoznaczne++
      } else {
        const tekst = out.kind === 'PRZEJSCIOWY' ? `nie udało się po ${w.attempts} próbach: ${out.message}` : out.message
        await finish(w.id, { state: 'BLAD', lastError: tekst.slice(0, 1000) })
        await alertZapisu(db, 'KANAL_ZAPIS_BLAD', w, tekst.slice(0, 500), now, defs)
        // nieudane otwarcie nie cofa przywrócenia w Kompletorze: alert na zamówieniu, status w sklepie zmienia obsługa
        if (w.key === KLUCZ_PRZYWROCENIA) await alertOtworzRecznie(db, w.orderId, `sklep odrzucił zmianę statusu (${tekst.slice(0, 300)})`, { zamknieteWSklepie: out.zamknieteWKanale === true })
        stats.bledy++
      }
    } catch (e) {
      // nieoczekiwany wyjątek (baza): nie wiadomo, czy kanał zapisał — wiersz do człowieka, reszta paczki leci dalej
      await finish(w.id, { state: 'NIEJEDNOZNACZNY', lastError: `błąd w trakcie zapisu: ${msg(e)}` }).catch(() => {})
      if (w.key === KLUCZ_PRZYWROCENIA) await alertOtworzRecznie(db, w.orderId, 'błąd w trakcie zmiany statusu, nie wiadomo, czy sklep ją przyjął').catch(() => {})
      stats.niejednoznaczne++
    }
  }
  if (rows.length < PACZKA || Date.now() - started > PRZEBIEG_MS) break
  rows = await claim(db, now)
  if (!rows.length) break
  }
  return stats
}

/**
 * Po udanym otwarciu przywróconego: zwykłe zapisy statusu tego zamówienia, które po przywróceniu skończyły się „bez zmian”
 * (sklep miał jeszcze anulowane, np. zapis wyszedł w przerwie między przyciskiem a zleceniem otwarcia), wracają do kolejki.
 * Wykonanie i tak sprawdza, czy klucz wiersza jest dalej aktualny dla zamówienia.
 */
async function ponowZapisyPoOtwarciu(db: PrismaClient, orderId: string, now: Date): Promise<number> {
  const p = await db.orderEvent.findFirst({ where: { orderId, kind: ZDARZENIE_PRZYWROCENIA, actorId: { startsWith: 'user:' } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } })
  if (!p) return 0
  const r = await db.channelWrite.updateMany({
    where: { orderId, kind: 'STATUS', key: { not: KLUCZ_PRZYWROCENIA }, state: 'WYSLANE', result: { startsWith: 'bez-zmian:' }, doneAt: { gte: p.createdAt } },
    data: { state: 'OCZEKUJE', nextAttemptAt: now, attempts: 0, lockedAt: null, doneAt: null, result: null, lastError: null },
  })
  return r.count
}

/** odstęp ponownej próby statusu, który czeka na numer nadania tego zamówienia (bez liczenia próby). */
export const STATUS_PO_NUMERZE_MS = 60_000

async function wykonajJeden(db: PrismaClient, a: ChannelAdapter, w: Claimed, defs: DefsFirmy, acc: Pick<ChannelAccountSettings, 'config'>): Promise<WriteOutcome | 'POMINIETE' | { pominiete: string }> {
  const o = await db.order.findUnique({ where: { id: w.orderId }, select: { externalId: true, status: true, statusBeforeClarify: true, cancelReason: true, carrier: true, companyStatus: true, paymentState: true } })
  if (!o) return { kind: 'TRWALY', reference: w.reference, message: 'zamówienia nie ma w bazie' }
  const dosylka = jestDosylka(o.externalId)
  if (w.kind === 'STATUS') {
    if (czekaWZk(o)) return 'POMINIETE'
    // wiersz statusu dosyłki zaplanowany przed wyłączeniem dosyłek z planu: sklep ma status zamówienia głównego
    if (dosylka) return { pominiete: 'dosyłka: status w sklepie ma zamówienie główne' }
    // ponowienie starego wiersza po tym, jak zamówienie poszło dalej, cofnęłoby status w sklepie.
    // wiersz statusu firmy — zamówienie musi mieć dalej ten sam status firmy
    if (w.key === KLUCZ_PRZYWROCENIA) {
      // otwarcie przywróconego: zamówienie znów anulowane (albo cofnięte do nieopłaconego) przed wysłaniem = nic nie wysyłamy
      if (o.status === 'ANULOWANE' || o.status === 'NOWE') return { pominiete: 'zamówienie w Kompletorze znów nie jest w realizacji' }
      const cel = a.manifest.channelBehavior?.reopenStatus
      if (!hasOrderStatusWriter(a) || !cel) return { kind: 'TRWALY', reference: w.reference, message: 'ten rodzaj sklepu nie przyjmuje z Kompletora otwarcia anulowanego zamówienia' }
      // status docelowy z manifestu (nie z mapy firmy ani ze starego wiersza)
      return executeWrite(a, w.reference, () => a.setOrderStatus(o.externalId, cel, w.reference, { reopenCancelled: true }))
    }
    if (w.key === KLUCZ_OPLACONE) {
      // wpłatę cofnięto albo zamówienie poszło dalej (etap z własnym statusem w sklepie, z mapy konta albo status firmy):
      // „opłacone” już nie wychodzi; tak samo, gdy status nowszego etapu poszedł albo czeka w kolejce
      const mapaFirmy = parseMapaStatusowFirmy(acc.config['statusyFirmy'])
      const etapy = etapyDlaOplaconego(mapaStatusow(acc.config, a.manifest).mapa, etapyFirmyZamowienia(mapaFirmy, Object.keys(mapaFirmy).length ? await defs() : [], o))
      if (o.paymentState !== 'PAID' || !oplaconeWEtapie(o, etapy)) return { pominiete: 'zamówienie nie jest już opłacone albo poszło dalej' }
      const pozniejszy = await db.channelWrite.findFirst({
        where: { orderId: w.orderId, channel: w.channel, channelAccountId: w.channelAccountId, kind: 'STATUS', key: { not: KLUCZ_OPLACONE }, state: { in: [...STANY_ZAPISU_W_SKLEPIE] }, ...BEZ_POMINIETYCH },
        select: { id: true },
      })
      if (pozniejszy) return { pominiete: 'status nowszego etapu poszedł już do sklepu albo czeka w kolejce' }
    } else if (w.key.startsWith(KLUCZ_FIRMY)) {
      const d = wybierzStatusFirmy(await defs(), o)
      // wiersz zaplanowany przed odcięciem etapów spoza ETAPY_DO_SKLEPU też nie wychodzi
      if (!d || `${KLUCZ_FIRMY}${d.key}` !== w.key || !etapDoSklepu(d.baseStatus)) return 'POMINIETE'
    } else if (kluczZamowienia(o, a.manifest) !== w.key) return 'POMINIETE'
    if (!hasOrderStatusWriter(a) || !w.channelStatus) return { kind: 'TRWALY', reference: w.reference, message: 'adapter nie zapisuje statusów' }
    // kanał chce numer nadania przed statusem (Empik: OR23 przed OR24) — status czeka, póki numer jest w drodze
    if (a.manifest.channelBehavior?.trackingBeforeStatus) {
      const numer = await db.channelWrite.findFirst({
        where: { orderId: w.orderId, channel: w.channel, channelAccountId: w.channelAccountId, kind: 'NADANIE', state: { in: ['OCZEKUJE', 'WYSYLANIE'] } },
        select: { id: true },
      })
      if (numer) return { kind: 'PRZEJSCIOWY', reference: w.reference, message: 'czeka na wysłanie numeru nadania (kanał przyjmuje status po numerze)', retryAfterMs: STATUS_PO_NUMERZE_MS, odlozone: true }
    }
    // zamówienie przywrócone po wpłacie: zwykły status czeka, póki otwarcie w sklepie jest w drodze (sklep z anulowanym
    // zamówieniem przyjąłby go jako „bez zmian” i status firmy by nie doszedł)
    const otwarcie = await db.channelWrite.findFirst({
      where: { orderId: w.orderId, kind: 'STATUS', key: KLUCZ_PRZYWROCENIA, state: { in: ['OCZEKUJE', 'WYSYLANIE'] } },
      select: { id: true },
    })
    if (otwarcie) return { kind: 'PRZEJSCIOWY', reference: w.reference, message: 'czeka na otwarcie zamówienia w sklepie (przywrócone po wpłacie)', retryAfterMs: STATUS_PO_NUMERZE_MS, odlozone: true }
    const guard = w.key === 'ANULOWANE_NIEOPLACONE' ? { onlyIfUnpaid: true } : {}
    // wiersz zaplanowany przed poprawką może mieć „shipped” zamiast „SHIPPED”
    const channelStatus = kanonicznyStatusKanalu(w.channelStatus, a.manifest)
    return executeWrite(a, w.reference, () => a.setOrderStatus(o.externalId, channelStatus, w.reference, guard))
  }
  if (!hasTrackingWriter(a)) return { kind: 'TRWALY', reference: w.reference, message: 'adapter nie zapisuje numerów nadania' }
  if (!dosylka) return executeWrite(a, w.reference, () => a.setTracking(o.externalId, { number: w.key, carrier: w.carrier ?? 'BRAK', url: w.trackingUrl }, w.reference))
  // dosyłka: sklep zna tylko zamówienie główne, więc numer idzie pod jego numerem; kanał z jednym numerem na zamówienie
  // (nadpisuje) nie dostaje go wcale, bo zgubiłby numer głównej paczki
  if (a.manifest.channelBehavior?.trackingOverwrite) return { pominiete: POWOD_DOSYLKA_NADPISANIE }
  const glowny = numerGlowny(o.externalId)
  if (!glowny) return { kind: 'TRWALY', reference: w.reference, message: 'dosyłka bez numeru zamówienia głównego' }
  return executeWrite(a, w.reference, () => a.setTracking(glowny, { number: w.key, carrier: w.carrier ?? 'BRAK', url: w.trackingUrl, dosylka: true }, w.reference))
}

/** Zadanie workera: najpierw plan, potem wykonanie (jedno wywołanie = jeden przebieg firmy). */
export async function przebiegZapisuKanalow(db: PrismaClient, ctx: HostCtx): Promise<PlanStats & RunStats> {
  const plan = await zaplanujZapisy(db, ctx.registry, ctx.now ? { now: ctx.now } : {})
  const run = await wykonajZapisy(db, ctx)
  // błąd planu jednego konta nie zatrzymał reszty ani wykonania; ślad w Job.lastError
  if (plan.bledyPlanu.length) throw new Error(`planowanie zapisów: ${plan.bledyPlanu.join('; ')}`.slice(0, 4000))
  return { ...plan, ...run }
}

// ─── „Wypchnij teraz” i ekran konta ──────────────────────────────────────────

/**
 * pkt 6: „Wypchnij teraz” na koncie kanału. Pełna synchronizacja stanów konta (joby wymuszone, od razu), zapisy
 * statusów i numerów nadania z błędem albo niejednoznaczne wracają do kolejki. Samo zlecenie (baza); kanał woła worker.
 */
export async function wypchnijTeraz(db: PrismaClient, acc: ChannelAccount, ctx: { now?: Date; actorId: string }): Promise<{ stany: number; zapisy: number }> {
  const now = ctx.now ?? new Date()
  const skroty = await uniewaznijKonto(db, acc) // wymuszone wysłanie nie patrzy na rejestr synchronizacji
  const stany = await fullSyncChannel(db, acc, { now })
  await db.stockSyncJob.updateMany({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId }, data: { nextAttemptAt: now, attempts: 0 } }) // bez zerowania odstawiony job dostałby jedną próbę
  // tylko zapisy z okna planowania (2 doby) — starsze zostają do podglądu, nie idą lawiną do sklepu
  const z = await db.channelWrite.updateMany({
    where: { channel: acc.channel, channelAccountId: acc.channelAccountId, state: { in: ['BLAD', 'NIEJEDNOZNACZNY'] }, createdAt: { gte: new Date(now.getTime() - OKNO_PLANOWANIA_MS) } },
    data: { state: 'OCZEKUJE', nextAttemptAt: now, attempts: 0, lockedAt: null },
  })
  await db.auditLog.create({ data: { entity: 'ChannelConfig', entityId: accLabel(acc), actorId: ctx.actorId, after: { akcja: 'wypchnij-teraz', stany, zapisy: z.count, skroty } } })
  return { stany, zapisy: z.count }
}

/**
 * „Wyślij stany ponownie” na ekranie konta: kasuje skróty rejestru synchronizacji konta i zleca pełną
 * wysyłkę stanów (joby wymuszone, od razu). Statusów i numerów nadania nie rusza. Samo zlecenie; kanał woła worker.
 */
export async function wyslijStanyPonownie(db: PrismaClient, acc: ChannelAccount, ctx: { now?: Date; actorId: string }): Promise<{ stany: number; skroty: number }> {
  const now = ctx.now ?? new Date()
  const skroty = await uniewaznijKonto(db, acc)
  const stany = await fullSyncChannel(db, acc, { now })
  await db.stockSyncJob.updateMany({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId }, data: { nextAttemptAt: now, attempts: 0 } })
  await db.auditLog.create({ data: { entity: 'ChannelConfig', entityId: accLabel(acc), actorId: ctx.actorId, after: { akcja: 'wyslij-stany-ponownie', stany, skroty } } })
  return { stany, skroty }
}

/** Odmowa „Wznów teraz” z tekstem dla człowieka (ekran konta pokazuje go w powiadomieniu). */
export class WznowienieReczneError extends Error {}

/**
 * „Wznów teraz” na ekranie konta (lista „Zakończone w sklepie, choć mają stan”): zlecenie ręcznego wznowienia jednej
 * oferty. Panel nie pisze do sklepu: zapisuje zlecenie na powiązaniu oferty (`manualResumeAt`), wpis w dzienniku konta
 * z użytkownikiem i wymuszony job stanu od razu; worker przy zapisie stanu wznawia ofertę zakończoną w kanale niezależnie
 * od powodu zakończenia (lib/adaptery/allegro-zapis.ts, `wznowRecznie`), wpisuje „wznowiona ręcznie z Kompletora” i kasuje
 * zlecenie. Idempotentne: zlecenie już czekające = bez nowego wpisu i bez zużycia limitu (`JUZ_ZLECONE`). Dobowy limit:
 * ten sam co automatycznych wznowień konta (`limitWznowienDoba`), liczony osobno ze zleceń. Tylko konto, którego adapter
 * potrafi wznawiać i które może teraz zapisywać stany; tylko oferta aktywna w Kompletorze z wysłanym stanem > 0, zakończona
 * według ostatniego odczytu ofert. Zlecenie ważne 30 min (WAZNOSC_ZLECENIA_MS): przeterminowane worker pomija i kasuje,
 * a ponowne kliknięcie traktuje je jak brak. Wydanie: najpierw worker, potem panel (stary worker zjadłby zlecenie).
 */
export async function zlecWznowienieReczne(
  db: PrismaClient,
  acc: ChannelAccount,
  offerIdRaw: unknown,
  ctx: { registry: AdapterRegistry; actorId: string; now?: Date },
): Promise<{ wynik: 'ZLECONO' | 'JUZ_ZLECONE'; oferta: string }> {
  const now = ctx.now ?? new Date()
  const offerId = typeof offerIdRaw === 'string' && /^[a-z0-9]{1,40}$/i.test(offerIdRaw) ? offerIdRaw : null
  if (!offerId) throw new WznowienieReczneError('Nie ma takiej oferty na tym koncie.')
  const settings = (await loadChannelAccounts(db, { activeOnly: false })).find((a) => a.channel === acc.channel && a.channelAccountId === acc.channelAccountId)
  const cfg = await db.channelConfig.findFirst({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId }, select: { stockMode: true } })
  if (!settings || !cfg) throw new WznowienieReczneError('Nie ma takiego konta.')
  const manifest = ctx.registry.get(settings.adapterKey)?.manifest
  if (!kontoObslugujeWznawianie(manifest?.config)) throw new WznowienieReczneError('Ten rodzaj konta nie wznawia ofert z Kompletora.')
  const why = powodBlokady(settings, cfg.stockMode, manifest, 'stock.write')
  if (why) throw new WznowienieReczneError(`Nie można wznowić oferty: ${why}.`)
  const o = await db.channelOffer.findFirst({
    where: { id: offerId, channel: acc.channel, channelAccountId: acc.channelAccountId },
    select: { id: true, externalId: true, active: true, needsApproval: true, lastPushedQty: true, manualResumeAt: true, product: { select: { kind: true } } },
  })
  if (!o) throw new WznowienieReczneError('Nie ma takiej oferty na tym koncie.')
  if (!o.active || o.needsApproval || o.product.kind === 'DIGITAL') throw new WznowienieReczneError(`Oferta ${o.externalId}: powiązanie nieaktywne w Kompletorze, stan do niej nie idzie.`)
  if (!o.lastPushedQty || o.lastPushedQty <= 0) throw new WznowienieReczneError(`Oferta ${o.externalId}: wysłany stan to 0, sklep nie wznowi oferty bez sztuk.`)
  // tylko oferta z listy „Zakończone w sklepie, choć mają stan” (ostatni odczyt ofert: nieaktywna, zakończona albo bez
  // statusu kanału); spreparowany formularz nie zleci wznowienia oferty aktywnej i nie zużyje limitu
  const odczyt = await db.channelOfferRead.findFirst({
    where: { channel: acc.channel, channelAccountId: acc.channelAccountId, externalId: o.externalId, active: false, OR: [{ channelStatus: null }, { channelStatus: 'ENDED' }] },
    select: { externalId: true },
  })
  if (!odczyt) throw new WznowienieReczneError(`Oferta ${o.externalId}: według ostatniego pobrania ofert nie jest zakończona w sklepie. Odśwież ekran.`)
  // przeterminowane zlecenie (WAZNOSC_ZLECENIA_MS) traktujemy jak brak: worker go nie wykona
  if (zlecenieWazne(o.manualResumeAt, now)) return { wynik: 'JUZ_ZLECONE', oferta: o.externalId }
  const limit = limitWznowien(settings.config)
  const wynik = await db.$transaction(async (tx) => {
    // limit liczony w transakcji pod blokadą konta: równoległe kliknięcia różnych ofert nie przekroczą go
    await advisoryLock(tx, `wznow-teraz:${organizationIdOf(db)}:${acc.channel}:${acc.channelAccountId}`)
    if ((await zleceniaReczneDoby(tx, acc, now)) >= limit) return 'LIMIT' as const
    // warunkowo: dwa kliknięcia naraz dają jedno zlecenie i jeden wpis
    const z = await tx.channelOffer.updateMany({
      where: { id: o.id, OR: [{ manualResumeAt: null }, { manualResumeAt: { lte: new Date(now.getTime() - WAZNOSC_ZLECENIA_MS) } }] },
      data: { manualResumeAt: now },
    })
    if (z.count === 0) return 'JUZ_ZLECONE' as const
    await tx.auditLog.create({ data: { entity: ENCJA_DZIENNIKA, entityId: accLabel(acc), actorId: ctx.actorId, after: { akcja: AKCJA_WZNOWIENIA_ZLECONEGO, oferta: o.externalId, offerId: o.id, ilosc: o.lastPushedQty } } })
    await wymusJobyStanu(tx, acc, [{ id: o.id, lastPushedQty: o.lastPushedQty }], now, { teraz: true })
    return 'ZLECONO' as const
  })
  if (wynik === 'LIMIT')
    throw new WznowienieReczneError(`Dobowy limit wznowień (${limit}) na tym koncie wyczerpany. Spróbuj później albo podnieś „Limit automatycznych wznowień na dobę” w ustawieniach konta.`)
  return { wynik, oferta: o.externalId }
}

/** co ile godzin stan oferty idzie do kanału mimo braku zmiany (siatka rejestru synchronizacji). */
export async function zapiszPelnyZapisStanow(db: PrismaClient, acc: ChannelAccount, godziny: number, ctx: { actorId: string }): Promise<number> {
  if (!Number.isInteger(godziny) || godziny < PELNY_ZAPIS_MIN_GODZ || godziny > PELNY_ZAPIS_MAX_GODZ) throw new Error(`Zły odstęp: podaj liczbę godzin od ${PELNY_ZAPIS_MIN_GODZ} do ${PELNY_ZAPIS_MAX_GODZ}`)
  const row = await db.channelConfig.findFirst({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId } })
  if (!row) throw new Error('Nie ma takiego konta')
  const before = obiekt(row.config)
  const config = { ...before, [KLUCZ_PELNY_ZAPIS]: godziny }
  await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: organizationIdOf(db), channel: acc.channel, channelAccountId: acc.channelAccountId } }, data: { config: config as Prisma.InputJsonValue } })
  await db.auditLog.create({ data: { entity: 'ChannelConfig', entityId: accLabel(acc), actorId: ctx.actorId, before: { [KLUCZ_PELNY_ZAPIS]: (before[KLUCZ_PELNY_ZAPIS] ?? null) as Prisma.InputJsonValue }, after: { [KLUCZ_PELNY_ZAPIS]: godziny } } })
  return godziny
}

/** Zapis mapy statusów konta (`config.statusy`); pusty status = przejście nie idzie do kanału. Status spoza słownika (wtyczka statusów sklepu) wolno wpisać ręcznie. */
export async function zapiszMapeStatusow(db: PrismaClient, acc: ChannelAccount, form: Record<string, string>, ctx: { registry: AdapterRegistry; actorId: string }): Promise<StatusMap> {
  const row = await db.channelConfig.findFirst({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId } })
  if (!row) throw new Error('Nie ma takiego konta')
  // wartość ze słownika kanału zostaje w jego pisowni (Empik „SHIPPED”, Allegro „SENT”); reszta małymi
  // literami jak dotąd (identyfikatory statusów sklepów, np. wtyczka statusów Woo)
  const manifest = ctx.registry.get(row.adapterKey)?.manifest ?? null
  const status = (raw: string | undefined) => kanonicznyStatusKanalu((raw ?? '').trim().toLowerCase(), manifest)
  const mapa: StatusMap = {}
  for (const k of STATUS_MAP_KEYS) {
    const v = status(form[`status_${k}`])
    // puste „Opłacone” w formularzu zostaje jako '' (wyłączone): bez tego mapa bez klucza brałaby preset (mapaStatusow)
    if (!v && k === KLUCZ_OPLACONE && form[`status_${k}`] !== undefined) (mapa as Record<string, string>)[k] = ''
    if (!v) continue
    if (!CHANNEL_STATUS_RE.test(v)) throw new Error(`Zły status kanału dla „${ETYKIETY_KLUCZY[k]}”`)
    mapa[k] = v
  }
  // nadpisania statusów firmy (`statusfirmy_<klucz>`), tylko istniejące statusy firmy; puste = z mapy enumu.
  // status firmy z etapu spoza ETAPY_DO_SKLEPU (Nowe, Do wyjaśnienia, Reklamacja) = odmowa zapisu.
  const defs = new Map((await statusyFirmy(db)).statusy.map((d) => [d.key, d]))
  const mapaFirmy: Record<string, string> = {}
  for (const [pole, raw] of Object.entries(form)) {
    if (!pole.startsWith('statusfirmy_')) continue
    const k = pole.slice('statusfirmy_'.length)
    const v = status(raw)
    const d = defs.get(k)
    if (!v || !d) continue
    if (!etapDoSklepu(d.baseStatus)) throw new Error(`Status firmy „${d.name}” ${POWOD_ETAPU_POZA_SKLEPEM}. Zostaw pole puste.`)
    if (!CHANNEL_STATUS_RE.test(v)) throw new Error(`Zły status kanału dla statusu firmy „${d.name}”`)
    mapaFirmy[k] = v
  }
  const before = obiekt(row.config)
  const config = { ...before, statusy: mapa, statusyFirmy: mapaFirmy }
  await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: organizationIdOf(db), channel: acc.channel, channelAccountId: acc.channelAccountId } }, data: { config: config as Prisma.InputJsonValue } })
  await db.auditLog.create({ data: { entity: 'ChannelConfig', entityId: accLabel(acc), actorId: ctx.actorId, before: { statusy: (before['statusy'] ?? null) as Prisma.InputJsonValue, statusyFirmy: (before['statusyFirmy'] ?? null) as Prisma.InputJsonValue }, after: { statusy: mapa, statusyFirmy: mapaFirmy } } })
  return mapa
}

export type RodzajKonta = 'zapis' | 'odczyt'

/**
 * zmiana rodzaju konta w obrębie rodziny adaptera: „tylko odczyt” ↔ „z zapisem za wyłącznikiem” (ten sam
 * kanał). Sekrety konta są przypisane do konta, nie do adaptera, a ustawienia zostają w całości (także te, które zna
 * tylko wersja z zapisem: wracają przy kolejnym przełączeniu). Kursor dziennika zamówień zostaje (`rodzinaAdaptera`).
 * Zapis do sklepu po każdej zmianie jest wyłączony: włącza go człowiek osobnym przyciskiem.
 * Wpis w dzienniku zmian (AuditLog) z kluczem przed i po. Ten sam rodzaj = bez zmian i bez wpisu.
 */
export async function zmienRodzajKonta(db: PrismaClient, acc: ChannelAccount, rodzaj: RodzajKonta, ctx: { registry: AdapterRegistry; actorId: string }): Promise<string> {
  const row = await db.channelConfig.findFirst({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId } })
  if (!row) throw new Error('Nie ma takiego konta')
  const key =
    rodzaj === 'zapis' ? kluczZZapisem(ctx.registry, row.adapterKey) : rodzinaAdaptera(row.adapterKey) === row.adapterKey ? row.adapterKey : kluczTylkoOdczyt(ctx.registry, row.adapterKey)
  if (!key) throw new Error(rodzaj === 'zapis' ? 'Ten rodzaj konta nie ma wersji z zapisem' : 'Ten rodzaj konta nie ma wersji tylko do odczytu')
  if (key === row.adapterKey) return key
  if (ctx.registry.get(key)!.manifest.channel !== acc.channel) throw new Error(`Wersja ${rodzaj === 'zapis' ? 'z zapisem' : 'tylko do odczytu'} jest dla innego kanału`)
  // przełączenie zawsze zostawia zapis wyłączony (także gdy w konfiguracji było już `zapisWlaczony: true`)
  const before = obiekt(row.config)
  // wystawianie ofert też wraca do wyłączonego (osobny przełącznik, ten sam powód); wiadomości do kupujących tylko tam,
  // gdzie wyłącznik istnieje (ustawienie konta albo pole którejś z dwóch wersji adaptera): kanał bez wiadomości go nie dostaje
  const maWiadomosci = WIADOMOSCI_KLUCZ in before || [row.adapterKey, key].some((k) => ctx.registry.get(k)?.manifest.config.some((f) => f.key === WIADOMOSCI_KLUCZ))
  const config = { ...before, zapisWlaczony: false, [WYSTAWIANIE_OFERT_KLUCZ]: false, [CENY_KLUCZ]: false, ...(maWiadomosci ? { [WIADOMOSCI_KLUCZ]: false } : {}) }
  await db.channelConfig.update({
    where: { organizationId_channel_channelAccountId: { organizationId: organizationIdOf(db), channel: acc.channel, channelAccountId: acc.channelAccountId } },
    data: { adapterKey: key, config: config as Prisma.InputJsonValue },
  })
  // inna wersja adaptera = pełny zapis. Zmiana już zapisana, więc błąd rejestru tylko do logu;
  // bez skasowanych skrótów i tak nie pominie: adapter jest w skrócie, a `ChannelConfig.updatedAt` właśnie się zmienił
  await uniewaznijKonto(db, acc).catch((e) => console.warn(`[rejestr-synchronizacji] ${accLabel(acc)}: kasowanie skrótów po zmianie rodzaju konta nieudane (${e instanceof Error ? e.message : String(e)})`))
  await db.auditLog.create({
    data: {
      entity: 'ChannelConfig',
      entityId: accLabel(acc),
      actorId: ctx.actorId,
      before: { adapterKey: row.adapterKey, zapisWlaczony: (before['zapisWlaczony'] ?? null) as Prisma.InputJsonValue },
      after: { akcja: 'rodzaj-konta', rodzaj, adapterKey: key, zapisWlaczony: false },
    },
  })
  // wersja tylko do odczytu nie czyta wyniku importów, więc otwarte zamykamy od razu (bez alertu)
  if (rodzaj === 'odczyt') await zamknijOtwarteImporty(db, acc, new Date())
  return key
}

/** Przełączenie konta na wersję adaptera z zapisem (ten sam kanał). Zapis zostaje wyłączony, dopóki ktoś go nie włączy. */
export function przelaczNaWersjeZZapisem(db: PrismaClient, acc: ChannelAccount, ctx: { registry: AdapterRegistry; actorId: string }): Promise<string> {
  return zmienRodzajKonta(db, acc, 'zapis', ctx)
}

export interface WierszZapisu {
  id: string
  zamowienie: string
  orderId: string
  rodzaj: 'STATUS' | 'NADANIE'
  co: string
  stan: string
  blad: string | null
  wynik: string | null
  kiedy: Date
}

export interface EkranZapisu {
  manifest: AdapterManifest | null
  kluczZZapisem: string | null
  /** wersja tylko do odczytu tego konta (konto z zapisem), do przycisku „Przełącz na tylko odczyt”. */
  kluczTylkoOdczyt: string | null
  zapisWlaczony: boolean
  /** osobny przełącznik wystawiania ofert; null = ten rodzaj konta nie wystawia ofert. */
  wystawianieOfert: boolean | null
  /** „Wysyłaj ceny z Kompletora” (null = adapter konta nie wysyła cen) */
  cenyWlaczone: boolean | null
  tryby: { stany: ChannelMode; statusy: ChannelMode; nadania: ChannelMode }
  powody: { stany: string | null; statusy: string | null; nadania: string | null }
  mapa: StatusMap
  mapaWlasna: boolean
  /** statusy firmy (do nadpisania statusu w kanale) i bieżące nadpisania */
  /** `doSklepu` = false: status z etapu spoza ETAPY_DO_SKLEPU, formularz pokazuje go bez pola, z powodem */
  statusyFirmy: { key: string; name: string; baseStatus: OrderStatus; doSklepu: boolean }[]
  mapaFirmy: Record<string, string>
  statusyKanalu: readonly { id: string; label: string }[] | null
  stany: { ostatniZapis: Date | null; wyslane24h: number; wCieniu24h: number; czekajace: number; bledy: { oferta: string; blad: string; proby: number }[] }
  /** wynik importów stanów w kanale (tylko adaptery ze zdolnością `stock.import.status`); null = kanał tego nie ma. */
  importy: WierszImportu[] | null
  /** rejestr synchronizacji — ostatni przebieg wysyłki stanów i siatka pełnego zapisu. */
  bezZmian: { przebiegAt: Date | null; wyslane: number; pominiete: number; zapamietane: number; pelnyZapisCoGodz: number }
  /** zakończenie oferty przy stanie 0 (null = adapter konta tego nie ma albo konto wysyła liczbę 0). */
  stanZerowy: {
    /** konto kończy oferty przy stanie 0 (false = wysyła liczbę 0, sekcja jest dla samego wznawiania) */
    konczy: boolean
    limit: number
    zakonczone24h: number
    zakonczoneTeraz: number
    wpisy: WpisDziennika[]
    /** automatyczne wznawianie ofert zakończonych przez kanał z braku stanu (null = adapter konta tego nie ma) */
    wznawianie: {
      wlaczone: boolean
      limit: number
      wznowione24h: number
      /** oferty z własnym ustawieniem zamiast „jak konto” */
      ofertyTak: number
      ofertyNie: number
      /** zdanie o ofertach z własnym ustawieniem do panelu (null = żadna) */
      wlasneZdanie: string | null
      /** licznik wznowień doby widoczny: konto włączone albo któraś oferta ma własne „tak” (zużywa ten sam limit) */
      pokazLicznik: boolean
      /** przy wyłączonym ustawieniu konta: najwyżej tyle ofert wróci po włączeniu (lib/kanaly/wznawianie-ofert.ts) */
      podglad: number | null
      /** to samo słownie z odmianą („1 oferta”), null = brak podglądu */
      podgladTekst: string | null
      /** oferty zakończone w kanale (ostatni odczyt ofert) przy wysłanym stanie > 0 */
      zakonczoneZeStanem: OfertaZakonczonaZeStanem[]
      zakonczoneZeStanemWszystkich: number
      /** „Wznów teraz” w ostatnich 24 h i dobowy limit (ten sam co automatycznych, liczony osobno) */
      reczne24h: number
      /** powód, dla którego „Wznów teraz” nie zadziała (konto w podglądzie, zapis wyłączony); null = działa */
      reczneBlokada: string | null
    } | null
  } | null
  zapisy: { ostatnie: WierszZapisu[]; bledy: number; niejednoznaczne: number; oczekujace: number }
}

const STAN_ZAPISU: Record<string, string> = { OCZEKUJE: 'czeka', WYSYLANIE: 'w toku', WYSLANE: 'wysłane', CIEN: 'wysłałbym (podgląd)', NIEJEDNOZNACZNY: 'niepewne', BLAD: 'błąd' }

/**
 * Sekcja „Stan 0” ekranu konta: zakończenia przy stanie 0 i automatyczne wznawianie. Pokazywana, gdy konto kończy oferty
 * albo jego adapter potrafi wznawiać (wcześniej tylko przy kończeniu, więc konto wysyłające liczbę 0 nie widziało
 * dziennika wznowień). Bez danych klientów.
 */
async function sekcjaStanuZerowego(
  db: PrismaClient,
  acc: ChannelAccount,
  config: Record<string, unknown>,
  polaManifestu: readonly { key: string }[] | null | undefined,
  now: Date,
  reczneBlokada: string | null = null,
): Promise<EkranZapisu['stanZerowy']> {
  const konczy = kontoKonczyPrzyZerze(config, polaManifestu)
  const obsluguje = kontoObslugujeWznawianie(polaManifestu)
  if (!konczy && !obsluguje) return null
  const wlaczone = wznawiaPoBrakuStanu(config)
  // lista i podgląd z jednego przebiegu (LIMIT + COUNT w bazie), bez osobnego liczenia podglądu przy wyłączonym koncie
  const [dziennik, wznowione24h, reczne24h, wlasne, zakonczone] = await Promise.all([
    dziennikStanuZerowego(db, acc, now),
    obsluguje ? wznowieniaDoby(db, acc, now) : Promise.resolve(0),
    obsluguje ? zleceniaReczneDoby(db, acc, now) : Promise.resolve(0),
    obsluguje ? ofertyZWlasnymWznawianiem(db, acc) : Promise.resolve({ tak: 0, nie: 0 }),
    obsluguje ? zakonczoneZeStanem(db, acc, { config, konczy, limit: 20, now }) : Promise.resolve({ oferty: [], wszystkich: 0, podglad: 0 }),
  ])
  const podglad = obsluguje && !wlaczone ? zakonczone.podglad : null
  return {
    konczy,
    limit: limitZakonczen(config),
    ...dziennik,
    wznawianie: obsluguje
      ? {
          wlaczone,
          limit: limitWznowien(config),
          wznowione24h,
          ofertyTak: wlasne.tak,
          ofertyNie: wlasne.nie,
          wlasneZdanie: zdanieWlasnychUstawien(wlasne.tak, wlasne.nie),
          pokazLicznik: wlaczone || wlasne.tak > 0,
          podglad,
          podgladTekst: podglad === null ? null : ofert(podglad),
          zakonczoneZeStanem: zakonczone.oferty,
          zakonczoneZeStanemWszystkich: zakonczone.wszystkich,
          reczne24h,
          reczneBlokada,
        }
      : null,
  }
}

/** Dane sekcji „Zapis do sklepu” na ekranie konta kanału. Bez danych klientów. */
export async function ekranZapisu(db: PrismaClient, registry: AdapterRegistry, acc: ChannelAccount, now: Date): Promise<EkranZapisu | null> {
  const row = await db.channelConfig.findFirst({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId } })
  if (!row) return null
  const settings = (await loadChannelAccounts(db, { activeOnly: false })).find((a) => a.channel === acc.channel && a.channelAccountId === acc.channelAccountId)!
  const manifest = registry.get(settings.adapterKey)?.manifest ?? null
  const { mapa, wlasna } = mapaStatusow(settings.config, manifest)
  const wszystkieSf = (await statusyFirmy(db)).statusy
  const sf = wszystkieSf.filter((d) => d.active)
  const day = new Date(now.getTime() - 24 * 3600_000)
  const where = { channel: acc.channel, channelAccountId: acc.channelAccountId }
  const [last, sent, shadow, waiting, failing, writes, bledy, niejednoznaczne, oczekujace, health, zapamietane] = await Promise.all([
    db.channelPushLog.findFirst({ where: { ...where, mode: 'PRACA' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    db.channelPushLog.count({ where: { ...where, mode: 'PRACA', createdAt: { gte: day } } }),
    db.channelPushLog.count({ where: { ...where, mode: 'CIEN', createdAt: { gte: day } } }),
    db.stockSyncJob.count({ where }),
    db.stockSyncJob.findMany({ where: { ...where, lastError: { not: null } }, orderBy: { updatedAt: 'desc' }, take: 10, select: { offerId: true, lastError: true, attempts: true } }),
    db.channelWrite.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20, include: { order: { select: { externalId: true, channelNumber: true } } } }),
    db.channelWrite.count({ where: { ...where, state: 'BLAD' } }),
    db.channelWrite.count({ where: { ...where, state: 'NIEJEDNOZNACZNY' } }),
    db.channelWrite.count({ where: { ...where, state: { in: ['OCZEKUJE', 'WYSYLANIE'] } } }),
    db.channelHealth.findFirst({ where, select: { lastPassAt: true, lastPassSent: true, lastPassSkipped: true } }),
    db.channelSyncState.count({ where: { ...where, contentHash: { not: null } } }),
  ])
  const offers = new Map((await db.channelOffer.findMany({ where: { id: { in: failing.map((f) => f.offerId) } }, select: { id: true, externalId: true } })).map((o) => [o.id, o.externalId]))
  const label = (s: string | null) => manifest?.channelBehavior?.channelStatuses?.find((x) => x.id === s)?.label ?? s ?? ''
  return {
    manifest,
    kluczZZapisem: kluczZZapisem(registry, settings.adapterKey),
    kluczTylkoOdczyt: kluczTylkoOdczyt(registry, settings.adapterKey),
    zapisWlaczony: zapisWlaczony(settings.config),
    wystawianieOfert: manifest?.config.some((f) => f.key === WYSTAWIANIE_OFERT_KLUCZ) ? wystawianieOfertWlaczone(settings.config) : null,
    cenyWlaczone: manifest?.config.some((f) => f.key === CENY_KLUCZ) ? settings.config[CENY_KLUCZ] === true : null,
    tryby: { stany: row.stockMode, statusy: row.statusMode, nadania: row.trackingMode },
    powody: {
      stany: powodStanow(settings, row, manifest),
      statusy: powodBlokady(settings, row.statusMode, manifest, 'order.status.write'),
      nadania: powodBlokady(settings, row.trackingMode, manifest, 'order.tracking.write'),
    },
    mapa,
    mapaWlasna: wlasna,
    statusyFirmy: sf.map((d) => ({ key: d.key, name: d.name, baseStatus: d.baseStatus, doSklepu: etapDoSklepu(d.baseStatus) })),
    mapaFirmy: kanonicznaMapa(parseMapaStatusowFirmy(settings.config['statusyFirmy']), manifest),
    statusyKanalu: manifest?.channelBehavior?.channelStatuses ?? null,
    stany: {
      ostatniZapis: last?.createdAt ?? null,
      wyslane24h: sent,
      wCieniu24h: shadow,
      czekajace: waiting,
      bledy: failing.map((f) => ({ oferta: offers.get(f.offerId) ?? f.offerId, blad: (f.lastError ?? '').slice(0, 300), proby: f.attempts })),
    },
    importy: manifest?.capabilities.includes('stock.import.status') ? await ostatnieImporty(db, acc) : null,
    bezZmian: {
      przebiegAt: health?.lastPassAt ?? null,
      wyslane: health?.lastPassSent ?? 0,
      pominiete: health?.lastPassSkipped ?? 0,
      zapamietane,
      pelnyZapisCoGodz: pelnyZapisCoGodz(settings.config),
    },
    stanZerowy: await sekcjaStanuZerowego(db, acc, settings.config, manifest?.config, now, powodBlokady(settings, row.stockMode, manifest, 'stock.write')),
    zapisy: {
      ostatnie: writes.map((w) => ({
        id: w.id,
        zamowienie: w.order.channelNumber ?? w.order.externalId,
        orderId: w.orderId,
        rodzaj: w.kind,
        co: w.kind === 'STATUS' ? `${nazwaKluczaZapisu(w.key, wszystkieSf)} → ${label(w.channelStatus)}` : `numer nadania ${w.key}`,
        stan: STAN_ZAPISU[w.state] ?? w.state,
        blad: w.lastError,
        wynik: w.result,
        kiedy: w.doneAt ?? w.createdAt,
      })),
      bledy,
      niejednoznaczne,
      oczekujace,
    },
  }
}
