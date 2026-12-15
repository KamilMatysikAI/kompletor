// Ustawienia → Dokumenty sprzedaży: odczyt widoku i zapis z panelu. Klient firmy (RLS), blokada
// wiersza firmy, ślad w AuditLog. Zapis zmienia tylko swoje pola w `settings.faktury` i `settings.ksef`; ustawienia
// wFirmy z presetu (kody VAT, seria wFirmy, płatności) zostają. Do tego źródło stanu magazynu (`Warehouse.stockSource`).
import type { Prisma, PrismaClient } from '@prisma/client'
import type { AdapterManifest } from '../adaptery/kontrakt'
import { organizationIdOf } from '../db'
import { parseKonfiguracjaKsef, SRODOWISKA_FIRMY, type SrodowiskoFirmy, WZOR_FAKTUR, WZOR_KOREKT } from '../ksef/konfiguracja'
import { kluczOkresu, normalizujWzor, OKRESY_RESETU, type OkresResetu, problemySerii, type SeriaNumeracji } from '../ksef/numeracja'
import { toWarsaw } from '../rdzen/kalendarz'
import { requestFullReadInTx } from '../rdzen/kolejka-wfirmy'
import { DEFAULT_WAREHOUSE, type Tx } from '../rdzen/stan'
import { ETYKIETA_ZRODLA, type ZrodloStanu, ZRODLA_STANU, zrodloZMagazynu } from '../rdzen/zrodlo-stanu'
import { parseKonfiguracjaFaktur } from '../wfirma/konfiguracja'
import {
  ETYKIETA_PROGRAMU,
  MOMENTY_WYSTAWIENIA,
  type MomentWystawienia,
  PROGRAMY_MOMENTU_OPLACENIA,
  parseUstawieniaDokumentow,
  PROGRAMY_WBUDOWANE,
  type ProgramDokumentow,
  programZWartosci,
  RODZAJE_DOKUMENTU,
  type RodzajDokumentu,
  type UstawieniaDokumentow,
  POWOD_WZ_NIEDOSTEPNE,
  wzBezFaktury,
  korektyWlaczone,
  walutaZamowieniaWlaczona,
  ZAPIS_WZ_DOSTEPNY,
} from './ustawienia'
import { isObj } from '../pomocniki/json'

type Json = Record<string, Prisma.JsonValue>
const tekst = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null)

export class UstawieniaDokumentowError extends Error {}

const STAWKI = ['23', '8', '5', '0', 'zw'] as const

export interface ProgramDoWyboru {
  program: ProgramDokumentow
  nazwa: string
  /** Co program umie dziś (słowami, dla ekranu). */
  opis: string
}

/** Programy do wyboru: wbudowane + adaptery rodzaju `invoicing` z rejestru (poza KSeF, który jest wbudowany). */
export function programyDoWyboru(manifesty: readonly AdapterManifest[]): ProgramDoWyboru[] {
  const out: ProgramDoWyboru[] = [
    { program: 'brak', nazwa: ETYKIETA_PROGRAMU.brak, opis: 'Kompletor nie wystawia dokumentów: zamówienie zamyka się po wysyłce bez faktury. Faktury wystawiasz poza systemem.' },
    { program: 'wfirma', nazwa: ETYKIETA_PROGRAMU.wfirma, opis: 'Faktury wystawiane w wFirmie z Kompletora (po włączeniu „Wystawiaj faktury z Kompletora”), numer i PDF na karcie zamówienia. Wymaga kluczy wFirmy w konfiguracji firmy.' },
    {
      program: 'ksef',
      nazwa: ETYKIETA_PROGRAMU.ksef,
      opis: 'Kompletor sam nadaje numer z serii i wystawia fakturę: firmom (z NIP-em) wysyła ją do KSeF jako FA(3), a osobom prywatnym wystawia fakturę imienną poza KSeF (chyba że włączysz niżej „Faktury dla osób prywatnych też do KSeF”). Numer, PDF i mail „Faktura” do klienta; numer KSeF i UPO przy fakturach w KSeF. Po włączeniu „Wystawiaj faktury z Kompletora”. Wysyłka do KSeF wymaga tokenu KSeF firmy; domyślnie środowisko testowe KSeF.',
    },
  ]
  for (const m of manifesty) {
    if (m.kind !== 'invoicing' || programZWartosci(m.adapterKey) === 'ksef') continue
    const umie = [m.capabilities.includes('invoice.issue') && 'wystawia', m.capabilities.includes('invoice.correct') && 'koryguje', m.capabilities.includes('invoice.pdf') && 'daje PDF'].filter(Boolean)
    out.push({ program: m.adapterKey, nazwa: m.displayName, opis: umie.length ? `Program: ${umie.join(', ')}.` : 'Program podłączony, bez wystawiania z Kompletora.' })
  }
  return out
}

export interface WidokDokumentow {
  ustawienia: UstawieniaDokumentow
  /** Pole programu nie było zapisane: wartość wywnioskowana (firma). */
  programWywnioskowany: boolean
  seria: { kod: string; wzor: string; reset: OkresResetu } | null
  /** seria korekt KSeF i środowisko KSeF firmy. */
  seriaKorekt: { kod: string; wzor: string; reset: OkresResetu } | null
  srodowiskoKsef: SrodowiskoFirmy
  wysylka: { nazwa: string; stawkaVat: string }
  konsumenciDoKsef: boolean
  podstawaZwolnienia: string | null
  zrodloStanu: ZrodloStanu
  /** Magazyn wskazuje magazyn wFirmy (warunek źródła WFIRMA). */
  magazynWfirmy: boolean
  /** Powód, dla którego źródła stanu nie da się teraz zmienić; null = można. */
  zmianaZrodlaZablokowana: string | null
  /** Ustawienia z kodami VAT wFirmy (preset): pokazywane tylko do odczytu. */
  kodyVatWfirmy: Record<string, number>
  /** „WZ przy wysyłce bez faktury” (zapis WZ w wFirmie zamiast ruchu do ręcznego zamknięcia). */
  wzBezFaktury: boolean
  /** Powód, dla którego przełącznik jest nieaktywny (null = można włączyć). */
  wzBezFakturyNiedostepne: string | null
  /** „Korekty faktur przy zwrotach z Kompletora”. */
  korektyWlaczone: boolean
  /** „Faktury w walucie zamówienia” (wFirma). */
  walutaZamowienia: boolean
  /**
   * spakowane zamówienia sklepów w pracy bez faktury, przy stanie z wFirmy i wyłączonym
   * wystawianiu. Po włączeniu Kompletor ich nie zafakturuje (bierze tylko spakowane po włączeniu); null = nie dotyczy.
   */
  spakowaneBezFaktury: number | null
}

/** Licznik zaległych spakowanych bez faktury: tani `count`, tylko konta w PRACA. */
async function spakowaneBezFaktury(db: PrismaClient): Promise<number> {
  const konta = await db.channelConfig.findMany({ where: { statusMode: 'PRACA' }, select: { channel: true, channelAccountId: true } })
  if (!konta.length) return 0
  return db.order.count({ where: { status: 'SPAKOWANE', OR: konta, invoices: { none: { state: { in: ['SENDING', 'UNKNOWN', 'ISSUED'] } } } } })
}

async function magazyn(db: PrismaClient, warehouseId: string) {
  return db.warehouse.findFirst({ where: { id: warehouseId }, select: { id: true, stockSource: true, wfirmaWarehouseId: true } })
}

const zwrotyNierozliczone = (n: number) =>
  `W magazynie są nierozliczone zwroty (${n}). Zmiana źródła stanu dopiero po ich przyjęciu albo odrzuceniu: menu „Zwroty i reklamacje”.`

/**
 * Czy można odejść z lustra wFirmy (WFIRMA → KOMPLETOR): nic nie może być w drodze między Kompletorem a wFirmą, także
 * korekta zwrotu w kolejce wFirmy (przy Kompletorze kolejka korekt już jej nie rozstrzygnie).
 */
async function blokadaZmianyZrodla(db: PrismaClient | Tx, warehouseId: string): Promise<string | null> {
  const wDrodze = await db.reservation.count({ where: { warehouseId, state: 'CONSUMING' } })
  const ruchy = await db.pendingMovement.count({ where: { warehouseId, state: { in: ['IN_FLIGHT', 'APPLIED', 'MANUAL'] } } })
  if (wDrodze || ruchy) return `W magazynie są dokumenty w toku albo ruchy do potwierdzenia w wFirmie (${wDrodze + ruchy}). Zmiana źródła stanu dopiero po ich rozliczeniu.`
  const korekty = await db.return.count({ where: { status: 'KOREKTA' } })
  if (korekty) return zwrotyNierozliczone(korekty)
  return null
}

/**
 * Czy można przejść na lustro wFirmy (KOMPLETOR → WFIRMA), zwrot zgłoszony przy stanie Kompletora
 * nie ma faktury do korekty, więc po przełączeniu nie dałoby się go przyjąć (przyjęcie przy lustrze wymaga dokumentu).
 */
async function blokadaPrzejsciaNaLustro(db: PrismaClient | Tx): Promise<string | null> {
  const n = await db.return.count({ where: { invoiceDocId: null, status: { in: ['ZGLOSZONY', 'PRZYJETY'] } } })
  return n ? zwrotyNierozliczone(n) : null
}

export async function widokDokumentow(db: PrismaClient, warehouseId = DEFAULT_WAREHOUSE): Promise<WidokDokumentow> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  const w = await magazyn(db, warehouseId)
  const zrodlo = zrodloZMagazynu(w)
  const settings = org?.settings ?? null
  const f = isObj<Json>(settings) && isObj<Json>(settings['faktury']) ? settings['faktury'] : {}
  const k = isObj<Json>(settings) && isObj<Json>(settings['ksef']) ? settings['ksef'] : {}
  const wf = parseKonfiguracjaFaktur(settings)
  const ks = parseKonfiguracjaKsef(settings)
  const reset = (OKRESY_RESETU as readonly string[]).includes(k['seriaReset'] as string) ? (k['seriaReset'] as OkresResetu) : 'ROK'
  return {
    ustawienia: parseUstawieniaDokumentow(settings, { maWfirme: zrodlo === 'WFIRMA' }),
    programWywnioskowany: !programZWartosci(f['program']),
    seria: ks.seriaKod ? { kod: ks.seriaKod, wzor: tekst(k['seriaWzor']) ?? WZOR_FAKTUR, reset } : null,
    seriaKorekt: ks.seriaKorekt ? { kod: ks.seriaKorekt.code, wzor: ks.seriaKorekt.pattern, reset: ks.seriaKorekt.resetPeriod } : null,
    srodowiskoKsef: ks.srodowisko,
    wysylka: wf.wysylka,
    konsumenciDoKsef: ks.konsumenciDoKsef,
    podstawaZwolnienia: ks.podstawaZwolnienia,
    zrodloStanu: zrodlo,
    magazynWfirmy: !!w?.wfirmaWarehouseId,
    zmianaZrodlaZablokowana: zrodlo === 'WFIRMA' ? await blokadaZmianyZrodla(db, warehouseId) : await blokadaPrzejsciaNaLustro(db),
    kodyVatWfirmy: wf.kodyVat,
    wzBezFaktury: wzBezFaktury(settings),
    wzBezFakturyNiedostepne: ZAPIS_WZ_DOSTEPNY ? null : POWOD_WZ_NIEDOSTEPNE,
    korektyWlaczone: korektyWlaczone(settings),
    walutaZamowienia: walutaZamowieniaWlaczona(settings),
    spakowaneBezFaktury: zrodlo === 'WFIRMA' && f['fakturyWlaczone'] !== true ? await spakowaneBezFaktury(db) : null,
  }
}

export interface FormularzDokumentow {
  program: string
  przedWysylka: boolean
  wystawiajPrzy: string
  tylkoNaZadanie: boolean
  rodzaj: string
  /** „Wystawiaj faktury z Kompletora”. Brak pola w formularzu (stary ekran) = bez zmian. */
  fakturyWlaczone?: boolean
  seriaKod: string
  seriaWzor: string
  seriaReset: string
  /** seria korekt KSeF i środowisko (brak pól w formularzu = bez zmian). */
  seriaKorektKod?: string
  seriaKorektWzor?: string
  seriaKorektReset?: string
  srodowiskoKsef?: string
  wysylkaNazwa: string
  wysylkaStawka: string
  konsumenciDoKsef: boolean
  podstawaZwolnienia: string
  /** brak pola w formularzu = wyłączone. */
  wzBezFaktury?: boolean
  /** brak pola w formularzu = bez zmian. */
  korektyWlaczone?: boolean
  /** „Faktury w walucie zamówienia”; brak pola w formularzu = bez zmian. */
  walutaZamowienia?: boolean
}

export function dokumentyZFormularza(form: FormData): FormularzDokumentow {
  const s = (k: string) => String(form.get(k) ?? '')
  const b = (k: string) => form.get(k) === 'tak'
  return {
    program: s('program'),
    przedWysylka: b('przedWysylka'),
    wystawiajPrzy: s('wystawiajPrzy'),
    tylkoNaZadanie: b('tylkoNaZadanie'),
    rodzaj: s('rodzaj'),
    ...(form.has('fakturyWlaczonePole') ? { fakturyWlaczone: b('fakturyWlaczone') } : {}),
    seriaKod: s('seriaKod'),
    seriaWzor: s('seriaWzor'),
    seriaReset: s('seriaReset'),
    ...(form.has('seriaKorektKod') ? { seriaKorektKod: s('seriaKorektKod'), seriaKorektWzor: s('seriaKorektWzor'), seriaKorektReset: s('seriaKorektReset') } : {}),
    ...(form.has('srodowiskoKsef') ? { srodowiskoKsef: s('srodowiskoKsef') } : {}),
    wysylkaNazwa: s('wysylkaNazwa'),
    wysylkaStawka: s('wysylkaStawka'),
    konsumenciDoKsef: b('konsumenciDoKsef'),
    podstawaZwolnienia: s('podstawaZwolnienia'),
    wzBezFaktury: b('wzBezFaktury'),
    ...(form.has('korektyWlaczonePole') ? { korektyWlaczone: b('korektyWlaczone') } : {}),
    ...(form.has('walutaZamowieniaPole') ? { walutaZamowienia: b('walutaZamowienia') } : {}),
  }
}

/**
 * Zapis „Dokumenty sprzedaży”. `programy` = to, co ekran pokazał do wyboru (wbudowane + adaptery rejestru); inna
 * wartość jest odrzucana. Paragon tylko z programem, który go umie (dziś żaden: odmowa z komunikatem).
 */
export async function zapiszUstawieniaDokumentow(db: PrismaClient, input: FormularzDokumentow, actorId: string, programy: readonly ProgramDoWyboru[], ctx: { now?: Date } = {}): Promise<void> {
  const plan = planDokumentow(db, input, actorId, programy, ctx)
  await db.$transaction((tx) => plan(tx))
}

type TxKlient = Prisma.TransactionClient

const MIESIACE_DOPELNIACZ = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia']

const ZNACZNIK = /\{(NR|MM|RRRR|DD|RR)\}/
// klasy wspólne dla wyrażeń JS i Postgresa
const GRUPA: Record<string, string> = { NR: '[1-9][0-9]*', MM: '[0-9]{2}', RRRR: '[0-9]{4}', DD: '[0-9]{2}', RR: '[0-9]{2}' }

/**
 * Wzór jako źródło wyrażenia. Dla JS numer i części daty to grupy nazwane, a powtórzony znacznik musi mieć tę samą
 * wartość; dla bazy (operator ~) to luźniejszy filtr wstępny bez grup.
 */
function wzorJakoWyrazenie(pattern: string, dlaBazy = false): string {
  const uzyte = new Set<string>()
  const zrodlo = normalizujWzor(pattern).split(ZNACZNIK).map((c, i) => {
    if (i % 2 === 0) return c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (dlaBazy) return GRUPA[c]
    if (uzyte.has(c)) return `\\k<${c}>`
    uzyte.add(c)
    return `(?<${c}>${GRUPA[c]})`
  })
  return `^${zrodlo.join('')}$`
}

/** Czy części daty odczytane z numeru pasują do jakiegoś dnia od `dzien` wzwyż (nowa seria numeruje tylko naprzód). */
function dataMozliwaOd(g: Record<string, string | undefined>, dzien: string): boolean {
  const rok0 = Number(dzien.slice(0, 4))
  // shortcut: rok dwucyfrowy i brak roku sprawdzane na 10 lat naprzód (jest w nich rok przestępny); kolizja dalsza niż
  // za 10 lat się nie liczy, inaczej każdy stary numer z %y blokowałby zmiany na sto lat
  const lata = (g.RRRR ? [Number(g.RRRR)] : Array.from({ length: 10 }, (_, i) => rok0 + i)).filter((r) => !g.RR || r % 100 === Number(g.RR))
  const miesiace = g.MM ? [Number(g.MM)] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  return lata.some((r) => miesiace.some((m) => {
    const ostatni = new Date(Date.UTC(r, m, 0)).getUTCDate()
    const d = g.DD ? Number(g.DD) : ostatni
    return m >= 1 && m <= 12 && d >= 1 && d <= ostatni && `${r}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` >= dzien
  }))
}

/** Części numeru, jeśli seria o tym wzorze może go jeszcze wystawić (od `dzien`); inaczej null. */
function trafienie(re: RegExp, numer: string, dzien: string): Record<string, string | undefined> | null {
  const g = re.exec(numer)?.groups
  return g && dataMozliwaOd(g, dzien) ? g : null
}

/**
 * Szkielet numeru: znaczniki dają same cyfry, więc po zwinięciu każdego ciągu cyfr do # wszystkie numery serii mają
 * ten sam szkielet. Serie o różnych szkieletach nigdy nie dadzą tego samego numeru. Celowo ostrzejsze niż minimum
 * (%N/%M/%Y i %N/13/%Y też mają ten sam szkielet): w zamian reguła jest pewna i prosta do opisania w panelu.
 */
const szkielet = (pattern: string): string => normalizujWzor(pattern).replace(/\{(NR|MM|RRRR|DD|RR)\}/g, '0').replace(/\d+/g, '#')

/** Czy numer o tych częściach daty przypada na bieżący okres licznika (po resecie licznik zaczyna od 1). */
function wTymOkresie(g: Record<string, string | undefined>, reset: string, dzien: string): boolean {
  if (reset === 'NIGDY') return true
  const rokOk = g.RRRR ? g.RRRR === dzien.slice(0, 4) : g.RR === dzien.slice(2, 4)
  return rokOk && (reset === 'ROK' || g.MM === dzien.slice(5, 7))
}

/**
 * Pierwszy wystawiony numer (dowolnej serii, także tej samej przed zmianą wzoru), który nowa seria mogłaby jeszcze
 * wystawić: wysyłka odmawia numeru zajętego w firmie, bez względu na okres. `ciag` to licznik, który seria ciągnie
 * dalej; numerów do niego włącznie w bieżącym okresie już nie wystawi.
 */
async function zajetyNumer(tx: TxKlient, organizationId: string, nowa: SeriaNumeracji, dzien: string, ciag: number): Promise<{ numer: string; seriaKod: string | null } | undefined> {
  const [re, filtr] = [new RegExp(wzorJakoWyrazenie(nowa.pattern)), wzorJakoWyrazenie(nowa.pattern, true)]
  // partiami po indeksie (organizationId, numer), żeby długa historia faktur nie trafiła do pamięci naraz
  for (let po = ''; ;) {
    const partia = await tx.$queryRaw<{ numer: string; seriaKod: string | null }[]>`
      SELECT numer, "seriaKod" FROM "KsefInvoiceDraft"
      WHERE "organizationId" = ${organizationId} AND numer > ${po} AND numer ~ ${filtr} ORDER BY numer LIMIT 500`
    const zajety = partia.find((k) => {
      const g = trafienie(re, k.numer, dzien)
      return !!g && !(Number(g.NR) <= ciag && wTymOkresie(g, nowa.resetPeriod, dzien))
    })
    const ostatni = partia.at(-1)
    if (zajety || !ostatni || partia.length < 500) return zajety
    po = ostatni.numer
  }
}

type SeriaZapisana = { code: string; pattern: string; resetPeriod: string }

const takaSamaSeria = (a: SeriaZapisana, b: SeriaZapisana): boolean =>
  a.code === b.code && a.resetPeriod === b.resetPeriod && normalizujWzor(a.pattern) === normalizujWzor(b.pattern)

/** Odmowa zmiany wzoru albo resetu kodu, którego licznik ma numery w tym okresie. */
function odmowaZmianyLicznika(w: SeriaZapisana & { lastNo: number }, dzien: string): never {
  const inaczej = `Możesz użyć serii ${w.code} z jej wzorem ${w.pattern} i resetem ${w.resetPeriod} albo od razu przejść na nowy kod serii z innym wzorem.`
  if (w.resetPeriod === 'NIGDY') throw new UstawieniaDokumentowError(`Seria ${w.code} bez resetu ma już wystawione dokumenty (ostatni nr ${w.lastNo}), więc jej wzoru ani resetu nie zmienisz. ${inaczej}`)
  const [rok, miesiac] = [Number(dzien.slice(0, 4)), Number(dzien.slice(5, 7))]
  const od = w.resetPeriod === 'ROK' ? `1 stycznia ${rok + 1}` : `1 ${MIESIACE_DOPELNIACZ[miesiac % 12]} ${miesiac === 12 ? rok + 1 : rok}`
  throw new UstawieniaDokumentowError(`Seria ${w.code} ma już numery w tym okresie (ostatni nr ${w.lastNo}). Jej wzór i reset zmienisz od ${od}, inaczej numer powtórzyłby się albo numeracja straciłaby ciągłość. ${inaczej}`)
}

/**
 * Nowa albo zmieniona seria nie może ciągnąć licznika, który ma numery w tym okresie, z innym wzorem lub resetem,
 * ani dawać numerów innej serii z numerami w tym okresie: numer powtórzyłby się albo numeracja straciłaby ciągłość
 * (art. 106e ust. 1 pkt 2 ustawy o VAT). Przejście na nowy kod z innymi numerami jest dozwolone (kilka serii).
 */
async function sprawdzZmianeSerii(tx: TxKlient, organizationId: string, stara: SeriaNumeracji | null, nowa: SeriaNumeracji | null, dzien: string): Promise<void> {
  if (!nowa || (stara && takaSamaSeria(stara, nowa))) return
  const trwajace = await tx.invoiceNumberSeries.findMany({
    where: { organizationId, code: nowa.code, periodKey: { in: [kluczOkresu('ROK', dzien), kluczOkresu('MIESIAC', dzien), kluczOkresu('NIGDY', dzien)] }, lastNo: { gt: 0 } },
    select: { code: true, lastNo: true, resetPeriod: true, pattern: true },
  })
  for (const w of trwajace) if (!takaSamaSeria(w, nowa)) odmowaZmianyLicznika(w, dzien)
  const zajety = await zajetyNumer(tx, organizationId, nowa, dzien, trwajace[0]?.lastNo ?? 0)
  if (zajety) throw new UstawieniaDokumentowError(`Wzór numeru ${nowa.pattern} powtórzyłby numer ${zajety.numer} wystawiony już w serii ${zajety.seriaKod ?? 'bez kodu'}. Wybierz inny wzór.`)
}

/**
 * Walidacja formularza „Dokumenty sprzedaży” (rzuca UstawieniaDokumentowError) i zapis do wykonania w transakcji
 * wołającego (razem ze źródłem stanu jednym zapisem). Zapis zwraca `true`, gdy coś się zmieniło.
 */
function planDokumentow(db: PrismaClient, input: FormularzDokumentow, actorId: string, programy: readonly ProgramDoWyboru[], ctx: { now?: Date }): (tx: TxKlient) => Promise<boolean> {
  const organizationId = organizationIdOf(db)
  const program = programZWartosci(input.program)
  if (!program || !programy.some((p) => p.program === program)) throw new UstawieniaDokumentowError('Wybierz program do faktur z listy')
  if (!(MOMENTY_WYSTAWIENIA as readonly string[]).includes(input.wystawiajPrzy)) throw new UstawieniaDokumentowError('Wybierz, kiedy wystawiać dokument')
  // moment „po opłaceniu” filtruje zamówienia po płatności tylko w automacie KSeF; kolejka wFirmy wystawiłaby fakturę
  // nieopłaconemu zamówieniu (odczyt ustawień i tak zamienia go wtedy na „po spakowaniu”)
  if (input.wystawiajPrzy === 'OPLACONE' && !PROGRAMY_MOMENTU_OPLACENIA.includes(program)) throw new UstawieniaDokumentowError('„Po opłaceniu” działa dziś tylko z programem Faktury Kompletora + KSeF: wybierz inny moment wystawienia')
  if (!(RODZAJE_DOKUMENTU as readonly string[]).includes(input.rodzaj)) throw new UstawieniaDokumentowError('Wybierz rodzaj dokumentu')
  if (input.rodzaj === 'paragon') throw new UstawieniaDokumentowError('Żaden podłączony program nie wystawia jeszcze paragonów: zostaw „faktura”')
  if (program === 'brak' && input.przedWysylka) throw new UstawieniaDokumentowError('„Dokument przed wysyłką” wymaga programu do faktur')
  if (input.wzBezFaktury && program !== 'wfirma') throw new UstawieniaDokumentowError('„WZ przy wysyłce bez faktury” działa tylko z programem wFirma')
  if (input.korektyWlaczone && program !== 'wfirma') throw new UstawieniaDokumentowError('„Korekty faktur przy zwrotach z Kompletora” działają dziś tylko z programem wFirma')
  if (input.walutaZamowienia && program !== 'wfirma') throw new UstawieniaDokumentowError('„Faktury w walucie zamówienia” działają dziś tylko z programem wFirma (Faktury Kompletora + KSeF wystawia tylko w PLN)')
  if (input.wzBezFaktury && !ZAPIS_WZ_DOSTEPNY) throw new UstawieniaDokumentowError(`„WZ przy wysyłce bez faktury”: ${POWOD_WZ_NIEDOSTEPNE}`)
  // wystawianie z Kompletora działa dziś z wFirmą; inne programy dostaną je razem z adapterem zapisu
  // także z programem KSeF bezpośrednio (wysyłka do KSeF z numerem z serii)
  if (input.fakturyWlaczone && program !== 'wfirma' && program !== 'ksef') throw new UstawieniaDokumentowError('„Wystawiaj faktury z Kompletora” działa dziś z programem wFirma albo Faktury Kompletora + KSeF')
  const seriaKod = tekst(input.seriaKod)
  const seriaWzor = tekst(input.seriaWzor) ?? WZOR_FAKTUR
  const seriaReset = (OKRESY_RESETU as readonly string[]).includes(input.seriaReset) ? (input.seriaReset as OkresResetu) : 'ROK'
  if (seriaKod) {
    const p = problemySerii({ code: seriaKod, pattern: seriaWzor, resetPeriod: seriaReset })
    if (p.length) throw new UstawieniaDokumentowError(`Seria numeracji: ${p.join('; ')}`)
  }
  if (input.fakturyWlaczone && program === 'ksef' && !seriaKod) throw new UstawieniaDokumentowError('„Wystawiaj faktury z Kompletora” z KSeF wymaga serii numeracji faktur (Numeracja i KSeF)')
  const korKod = input.seriaKorektKod === undefined ? undefined : tekst(input.seriaKorektKod)
  const korWzor = tekst(input.seriaKorektWzor ?? '') ?? WZOR_KOREKT
  const korReset = (OKRESY_RESETU as readonly string[]).includes(input.seriaKorektReset ?? '') ? (input.seriaKorektReset as OkresResetu) : 'ROK'
  if (korKod) {
    const p = problemySerii({ code: korKod, pattern: korWzor, resetPeriod: korReset })
    if (p.length) throw new UstawieniaDokumentowError(`Seria korekt: ${p.join('; ')}`)
    if (seriaKod && korKod === seriaKod) throw new UstawieniaDokumentowError('Seria korekt musi mieć inny kod niż seria faktur')
    if (seriaKod && normalizujWzor(korWzor) === normalizujWzor(seriaWzor)) throw new UstawieniaDokumentowError('Seria korekt musi mieć inny wzór numeru niż seria faktur (np. z końcówką /K), inaczej numery by się powtórzyły')
  }
  const srodowisko = input.srodowiskoKsef === undefined ? undefined : input.srodowiskoKsef
  if (srodowisko !== undefined && !(SRODOWISKA_FIRMY as readonly string[]).includes(srodowisko)) throw new UstawieniaDokumentowError('Wybierz środowisko KSeF: testowe, przedprodukcyjne albo produkcyjne')
  const wysylkaNazwa = tekst(input.wysylkaNazwa)
  if (wysylkaNazwa && wysylkaNazwa.length > 100) throw new UstawieniaDokumentowError('Nazwa pozycji wysyłki: najwyżej 100 znaków')
  const wysylkaStawka = tekst(input.wysylkaStawka) ?? '23'
  if (!(STAWKI as readonly string[]).includes(wysylkaStawka)) throw new UstawieniaDokumentowError('Stawka VAT wysyłki: 23, 8, 5, 0 albo zw')
  const podstawa = tekst(input.podstawaZwolnienia)
  if (podstawa && podstawa.length > 256) throw new UstawieniaDokumentowError('Podstawa zwolnienia: najwyżej 256 znaków')

  return async (tx) => {
    const rows = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`SELECT settings FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`
    if (!rows[0]) throw new Error('Brak firmy klienta')
    // lustro wFirmy zdejmuje towar fakturą z WZ, więc wymaga programu wFirma
    if (program !== 'wfirma' && zrodloZMagazynu(await tx.warehouse.findFirst({ where: { id: DEFAULT_WAREHOUSE }, select: { stockSource: true, wfirmaWarehouseId: true } })) === 'WFIRMA')
      throw new UstawieniaDokumentowError(BLAD_PARY)
    const settings: Json = isObj<Json>(rows[0].settings) ? rows[0].settings : {}
    const f: Json = isObj<Json>(settings['faktury']) ? settings['faktury'] : {}
    const k: Json = isObj<Json>(settings['ksef']) ? settings['ksef'] : {}
    const w: Json = isObj<Json>(f['wysylka']) ? f['wysylka'] : {}
    // wyłącznik: brak pola = bez zmian; włączenie zapisuje chwilę (dokument bez rozchodu nie dostaje zaległości sprzed niej)
    const wlaczone = input.fakturyWlaczone ?? f['fakturyWlaczone'] === true
    // ×, (wariant a): WZ to wyjście awaryjne toru faktur Kompletora („Wyślij bez
    // faktury”), idzie tym samym torem zapisu (kolejka wFirmy), więc wymaga też „Wystawiaj faktury z Kompletora”
    if (input.korektyWlaczone && !wlaczone) throw new UstawieniaDokumentowError('„Korekty faktur przy zwrotach z Kompletora” wymagają włączonego „Wystawiaj faktury z Kompletora”')
    if (input.wzBezFaktury && !wlaczone) throw new UstawieniaDokumentowError('„WZ przy wysyłce bez faktury” wymaga włączonego „Wystawiaj faktury z Kompletora”')
    if (input.walutaZamowienia && !wlaczone) throw new UstawieniaDokumentowError('„Faktury w walucie zamówienia” wymagają włączonego „Wystawiaj faktury z Kompletora”')
    // chwila z zegara bazy — bramka porównuje ją z `OrderEvent.createdAt` (`now()` bazy)
    const teraz = async () => ctx.now ?? (await tx.$queryRaw<{ n: Date }[]>`SELECT now() AS n`)[0]!.n
    const wlaczoneOd = wlaczone ? (f['fakturyWlaczone'] === true && typeof f['fakturyWlaczoneOd'] === 'string' ? f['fakturyWlaczoneOd'] : (await teraz()).toISOString()) : null
    const { fakturyWlaczoneOd: _od, ...fBezOd } = f
    void _od
    const faktury: Json = {
      ...fBezOd,
      ...(wlaczone || 'fakturyWlaczone' in f ? { fakturyWlaczone: wlaczone } : {}),
      ...(wlaczoneOd ? { fakturyWlaczoneOd: wlaczoneOd } : {}),
      program,
      przedWysylka: input.przedWysylka,
      wystawiajPrzy: input.wystawiajPrzy as MomentWystawienia,
      tylkoNaZadanie: input.tylkoNaZadanie,
      rodzaj: input.rodzaj as RodzajDokumentu,
      wysylka: { ...w, ...(wysylkaNazwa ? { nazwa: wysylkaNazwa } : {}), stawkaVat: wysylkaStawka },
    }
    // pole zapisywane tylko, gdy włączone albo już było (firmy bez niego bez zmiany ustawień i wpisu w historii)
    if (input.wzBezFaktury) faktury['wzBezFaktury'] = true
    else if ('wzBezFaktury' in f) faktury['wzBezFaktury'] = false
    // pole tylko, gdy przyszło z formularza; wyłączenie faktur wyłącza też korekty
    if (input.korektyWlaczone !== undefined) faktury['korektyWlaczone'] = input.korektyWlaczone && wlaczone
    else if (!wlaczone && f['korektyWlaczone'] === true) faktury['korektyWlaczone'] = false
    // pole tylko, gdy przyszło z formularza albo już było; inny program niż wFirma albo wyłączenie faktur je zdejmuje
    if (input.walutaZamowienia !== undefined) {
      if (input.walutaZamowienia || 'walutaZamowienia' in f) faktury['walutaZamowienia'] = input.walutaZamowienia && wlaczone && program === 'wfirma'
    } else if (f['walutaZamowienia'] === true && (!wlaczone || program !== 'wfirma')) faktury['walutaZamowienia'] = false
    // chwila włączenia (przejście z wyłączonego na włączony, zegar bazy); zostaje przy kolejnych
    // zapisach z włączonym, znika przy wyłączeniu. Automat bierze tylko zamówienia, które weszły w status wystawiania od niej.
    const walutaOd =
      faktury['walutaZamowienia'] === true ? (f['walutaZamowienia'] === true && typeof f['walutaZamowieniaOd'] === 'string' ? f['walutaZamowieniaOd'] : (await teraz()).toISOString()) : null
    if (walutaOd) faktury['walutaZamowieniaOd'] = walutaOd
    else delete faktury['walutaZamowieniaOd']
    // chwila włączenia WZ; zostaje przy kolejnych zapisach z włączonym WZ, znika przy
    // wyłączeniu. WZ dostają tylko wysyłki od tej chwili (zaległe biuro udokumentowało ręcznie).
    const wzOd = input.wzBezFaktury ? (f['wzBezFaktury'] === true && typeof f['wzBezFakturyOd'] === 'string' ? f['wzBezFakturyOd'] : (await teraz()).toISOString()) : null
    if (wzOd) faktury['wzBezFakturyOd'] = wzOd
    else delete faktury['wzBezFakturyOd']
    const przedSerie = parseKonfiguracjaKsef(settings)
    const dzienSerii = toWarsaw(await teraz()).day
    const nowaFaktur = seriaKod ? { code: seriaKod, pattern: seriaWzor, resetPeriod: seriaReset } : null
    // pola serii korekt pominięte w formularzu = seria korekt bez zmian
    const nowaKorekt = korKod === undefined ? przedSerie.seriaKorekt : korKod ? { code: korKod, pattern: korWzor, resetPeriod: korReset } : null
    const bezZmian = (x: SeriaNumeracji | null, y: SeriaNumeracji | null): boolean => (x && y ? takaSamaSeria(x, y) : x === y)
    // obie serie dają numery bez kodu, więc po zmianie którejkolwiek muszą się różnić kodem i wyrenderowanym numerem
    if (nowaFaktur && nowaKorekt && !(bezZmian(przedSerie.seria, nowaFaktur) && bezZmian(przedSerie.seriaKorekt, nowaKorekt))) {
      if (nowaFaktur.code === nowaKorekt.code) throw new UstawieniaDokumentowError('Seria korekt musi mieć inny kod niż seria faktur')
      if (szkielet(nowaFaktur.pattern) === szkielet(nowaKorekt.pattern)) throw new UstawieniaDokumentowError('Seria korekt musi mieć inny wzór numeru niż seria faktur, różny czymś poza cyframi (np. końcówką /K), inaczej numery mogłyby się powtórzyć')
    }
    await sprawdzZmianeSerii(tx, organizationId, przedSerie.seria, nowaFaktur, dzienSerii)
    // brak pól serii korekt w formularzu = bez zmian
    if (korKod !== undefined) await sprawdzZmianeSerii(tx, organizationId, przedSerie.seriaKorekt, nowaKorekt, dzienSerii)
    const ksef: Json = { ...k, konsumenciDoKsef: input.konsumenciDoKsef }
    if (seriaKod) Object.assign(ksef, { seriaKod, seriaWzor, seriaReset })
    else for (const key of ['seriaKod', 'seriaWzor', 'seriaReset']) delete ksef[key]
    if (podstawa) ksef['podstawaZwolnienia'] = podstawa
    else delete ksef['podstawaZwolnienia']
    // seria korekt i środowisko KSeF tylko, gdy przyszły z formularza
    if (korKod) Object.assign(ksef, { seriaKorektKod: korKod, seriaKorektWzor: korWzor, seriaKorektReset: korReset })
    else if (korKod === null) for (const key of ['seriaKorektKod', 'seriaKorektWzor', 'seriaKorektReset']) delete ksef[key]
    if (srodowisko) ksef['srodowisko'] = srodowisko
    const przed = { faktury: f, ksef: k }
    const po = { faktury, ksef }
    if (JSON.stringify(przed) === JSON.stringify(po)) return false
    await tx.organization.update({ where: { id: organizationId }, data: { settings: { ...settings, faktury, ksef } as Prisma.InputJsonValue } })
    await tx.auditLog.create({ data: { entity: 'Organization.faktury', entityId: organizationId, actorId, before: przed as Prisma.InputJsonValue, after: po as Prisma.InputJsonValue } })
    return true
  }
}

/**
 * Źródło stanu magazynu z panelu. WFIRMA tylko przy magazynie wskazującym magazyn wFirmy; zmiana zablokowana, gdy coś
 * jest w drodze (rezerwacje w fakturze, ruchy do potwierdzenia). Ślad w AuditLog.
 */
export async function zmienZrodloStanu(db: PrismaClient, zrodlo: string, actorId: string, warehouseId = DEFAULT_WAREHOUSE): Promise<ZrodloStanu> {
  const plan = planZrodla(db, zrodlo, actorId, warehouseId)
  const wynik = await db.$transaction((tx) => plan(tx))
  // zlecenie pełnego odczytu lustra wFirmy jest w tej samej transakcji (planZrodla)
  return wynik.nowe
}

/**
 * Sprawdzenia i zapis źródła stanu do wykonania w transakcji wołającego. `tylkoZmiana`: to samo źródło co wynika
 * z magazynu = nic (ekran „Dokumenty sprzedaży” wysyła źródło przy każdym zapisie).
 */
function planZrodla(db: PrismaClient, zrodlo: string, actorId: string, warehouseId: string, o: { tylkoZmiana?: boolean } = {}): (tx: TxKlient) => Promise<{ przed: ZrodloStanu; nowe: ZrodloStanu; zmiana: boolean }> {
  if (!(ZRODLA_STANU as readonly string[]).includes(zrodlo)) throw new UstawieniaDokumentowError('Wybierz, kto prowadzi stan magazynu')
  const nowe = zrodlo as ZrodloStanu
  const organizationId = organizationIdOf(db)
  // sprawdzenia i zapis w jednej transakcji, pod blokadą wiersza firmy i magazynu (ten sam wiersz
  // firmy blokuje zapis „Dokumenty sprzedaży”, więc para źródło/program nie rozjedzie się przy równoległym zapisie)
  return async (tx) => {
    const org = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`SELECT settings FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`
    if (!org[0]) throw new Error('Brak firmy klienta')
    const rows = await tx.$queryRaw<{ stockSource: ZrodloStanu | null; wfirmaWarehouseId: string | null }[]>`
      SELECT "stockSource", "wfirmaWarehouseId" FROM "Warehouse" WHERE id = ${warehouseId} FOR UPDATE`
    const w = rows[0]
    if (!w) throw new UstawieniaDokumentowError('Nie ma takiego magazynu')
    const przed = zrodloZMagazynu(w)
    if (przed === nowe && (w.stockSource === nowe || o.tylkoZmiana)) return { przed, nowe, zmiana: false }
    if (nowe === 'WFIRMA' && !w.wfirmaWarehouseId) throw new UstawieniaDokumentowError('Lustro wFirmy wymaga magazynu wFirmy podłączonego do tego magazynu (konfiguracja firmy)')
    if (nowe === 'WFIRMA' && parseUstawieniaDokumentow(org[0].settings, { maWfirme: true }).program !== 'wfirma') throw new UstawieniaDokumentowError(BLAD_PARY)
    if (przed !== nowe) {
      // przebieg kolejki wFirmy w toku mógłby założyć fakturę w drodze już po zmianie.
      // Wiersz dzierżawy pod blokadą (kolejność Organization → Warehouse → WfirmaQueueState, kolejka bierze dzierżawę
      // pojedynczym UPDATE, bez innych blokad), więc nowy przebieg zaczyna się dopiero po tej transakcji.
      // wiersz kolejki zakładany przed blokadą (firma, której kolejka jeszcze nie ruszyła), żeby
      // równoległy pierwszy przebieg kolejki nie zderzył się z upsertem zlecenia odczytu niżej (P2002)
      await tx.$executeRaw`INSERT INTO "WfirmaQueueState" ("organizationId", "updatedAt") VALUES (${organizationId}, now()) ON CONFLICT ("organizationId") DO NOTHING`
      const q = await tx.$queryRaw<{ runLockUntil: Date | null }[]>`SELECT "runLockUntil" FROM "WfirmaQueueState" WHERE "organizationId" = ${organizationId} FOR UPDATE`
      const teraz = (await tx.$queryRaw<{ n: Date }[]>`SELECT now() AS n`)[0]!.n
      if (q[0]?.runLockUntil && q[0].runLockUntil > teraz) throw new UstawieniaDokumentowError('Kolejka wFirmy właśnie pracuje: spróbuj za chwilę.')
      // z lustra wFirmy: rzeczy w drodze należą do wFirmy (powrót na lustro rozliczy je sam); na lustro: zwroty bez
      // faktury zgłoszone przy Kompletorze muszą się najpierw zakończyć
      const blokada = przed === 'WFIRMA' ? await blokadaZmianyZrodla(tx, warehouseId) : await blokadaPrzejsciaNaLustro(tx)
      if (blokada) throw new UstawieniaDokumentowError(blokada)
    }
    await tx.warehouse.update({ where: { organizationId_id: { organizationId: organizationIdOf(db), id: warehouseId } }, data: { stockSource: nowe } })
    await tx.auditLog.create({ data: { entity: 'Warehouse.stockSource', entityId: warehouseId, actorId, before: { zrodlo: przed, jawne: w.stockSource ?? null }, after: { zrodlo: nowe } } })
    if (przed !== nowe) {
      const teraz = (await tx.$queryRaw<{ n: Date }[]>`SELECT now() AS n`)[0]!.n
      // (w tej samej transakcji): lustro po przełączeniu z Kompletora — stan z korekt panelu zastąpi pełny
      // odczyt wFirmy przy najbliższym przebiegu. Odwrotnie: zlecony odczyt lustra już nie dotyczy, zdejmujemy go.
      if (nowe === 'WFIRMA') await requestFullReadInTx(tx, organizationId, teraz)
      else await tx.wfirmaQueueState.updateMany({ where: { organizationId }, data: { fullReadDueSince: null, fullReadPage: 0 } })
    }
    return { przed, nowe, zmiana: przed !== nowe }
  }
}

/**
 * ekran „Dokumenty sprzedaży” jednym zapisem: źródło stanu i ustawienia dokumentów w jednej transakcji
 * (wszystko albo nic). Kolejność wewnątrz wynika z pary źródło/program: przejście na lustro wFirmy wymaga najpierw
 * programu wFirma, a zmiana programu z wFirmy na inny wymaga najpierw źródła „Kompletor”. `zrodlo` puste = bez zmiany
 * (np. zmiana źródła zablokowana i pole wyłączone).
 */
export async function zapiszDokumentySprzedazy(
  db: PrismaClient,
  dane: { zrodlo: string | null; dokumenty: FormularzDokumentow },
  actorId: string,
  programy: readonly ProgramDoWyboru[],
  ctx: { now?: Date } = {},
): Promise<{ zrodlo: boolean; dokumenty: boolean }> {
  const pD = planDokumentow(db, dane.dokumenty, actorId, programy, ctx)
  const pZ = dane.zrodlo ? planZrodla(db, dane.zrodlo, actorId, DEFAULT_WAREHOUSE, { tylkoZmiana: true }) : null
  const wynik = await db.$transaction(async (tx) => {
    if (pZ && dane.zrodlo === 'WFIRMA') {
      const dokumenty = await pD(tx)
      return { zrodlo: (await pZ(tx)).zmiana, dokumenty }
    }
    const zrodlo = pZ ? (await pZ(tx)).zmiana : false
    return { zrodlo, dokumenty: await pD(tx) }
  })
  // zlecenie pełnego odczytu lustra idzie w tej samej transakcji (planZrodla)
  return wynik
}

export const BLAD_PARY = 'Lustro magazynu wFirmy wymaga programu wFirma (to faktura zdejmuje towar). Żeby wybrać inny program, najpierw przełącz „Kto prowadzi stan magazynu” na Kompletor.'

export { ETYKIETA_ZRODLA, PROGRAMY_WBUDOWANE }
