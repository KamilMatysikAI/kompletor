// ręczna zmiana statusu „do przodu” z przejściem całej wcześniejszej ścieżki (np. ze „Zbierania” od razu
// „Do wysłania”). Nie nadpisuje pola statusu: wykonuje po kolei te same kroki co zwykła praca, wspólną funkcją rdzenia
// `przeprowadzZamowienie` (lib/rdzen/sciezka.ts): spakowanie wyłącznie `packOrder` (faktura i rozchód wg
// ustawień firmy), dalej przejścia `moveOrder`. Zatrzymanie w połowie zostawia zamówienie na ostatnim udanym kroku
// z powodem w historii (i alertem przy odmowie).
//
// Kto i dokąd:
//  - firma wybiera w ustawieniach, na które statusy wolno tak przejść (`Organization.settings.procedury.zmianaDoPrzodu`,
//    lista celów; brak pola = funkcja wyłączona, zachowanie sprzed zmiany). Wartość pierwszej firmy jest w jej presecie;
//  - osoba potrzebuje dwóch uprawnień: „Zmiana statusu na dowolny dozwolony” i „Zmiana statusu do przodu z całą
//    ścieżką” (domyślnie tylko Właściciel; Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia);
//  - tylko do przodu: cofnięcia zostają przy „Zmień status” (COFNIECIA w status-dowolny.ts).
// Przed wykonaniem człowiek widzi listę kroków (`podgladSciezki`) i świadomie ją potwierdza; serwer odrzuca zlecenie
// bez potwierdzenia (także z akcji masowej). Ślad: zdarzenie STATUS_SCIEZKA (kto, z jakiego statusu, na jaki cel,
// wykonane kroki, zatrzymanie, powód) obok zdarzeń samych kroków.
// Zamówienie zatrzymane CZEKA (faktura w drodze, okno stanowiska) przechodzi dalej samo: trwały cel rdzenia
// `flags.celSciezki` i przebieg workera `kontynuujSciezki`, także bez przesyłki (sekcja „dokończenie” niżej).
// Komunikat zatrzymania mówi, co zrobić, według kodu rdzenia (`komunikatZatrzymania`, `KodZatrzymania`).
import type { Carrier, Order, OrderStatus, Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '@/lib/db'
import { STATUS_LABEL } from '@/lib/panel/format'
import { ETYKIETA_MOMENTU, ETYKIETA_PROGRAMU, momentDlaZrodla, parseUstawieniaDokumentow, statusyMomentu, type MomentWystawienia, type ProgramWbudowany } from '@/lib/dokumenty/ustawienia'
import { parseStatusBl } from '@/lib/kanaly/status-bl'
import { sortujStatusy, type StatusFirmyT } from '@/lib/panel/statusy'
import { statusyFirmy } from '@/lib/panel/statusy-firmy-dane'
import { blokadaPakowaniaFakturaBl, fakturaZBl, odmowaPakowaniaFakturaBl } from '@/lib/rdzen/faktura-bl'
import { bezPaczki, faktyPrzejscia, type FaktyPrzejscia } from '@/lib/rdzen/przejscia'
import { lockOrder } from '@/lib/rdzen/przejscia'
import { flagsOf, mergeFlags } from '@/lib/rdzen/rezerwacja'
import { CELE_SCIEZKI, celSciezkiZFlag, planSciezki, przeprowadzZamowienie, type CelSciezki, type RodzajKroku, type WynikSciezki, type ZatrzymanieSciezki } from '@/lib/rdzen/sciezka'
import { runTx } from '@/lib/rdzen/stan'
import { blokadaFakturyWaluta } from '@/lib/rdzen/waluta'
import { zrodloStanu } from '@/lib/rdzen/zrodlo-stanu'
import { wczytajZamowienieEkranu } from './dane'
import { kontoZamowienia, pracaDostepna } from './wlacznik'
import { obiekt } from '../pomocniki/json'

type Db = PrismaClient

/** Cele ręcznej ścieżki (zakres: od „Spakowane” w górę). */
export const CELE_DO_PRZODU = ['SPAKOWANE', 'DO_WYSLANIA', 'DO_ODBIORU', 'WYSLANE', 'ODEBRANE'] as const satisfies readonly CelSciezki[]
export type CelDoPrzodu = (typeof CELE_DO_PRZODU)[number]
export const isCelDoPrzodu = (v: unknown): v is CelDoPrzodu => typeof v === 'string' && (CELE_DO_PRZODU as readonly string[]).includes(v)

export const UPRAWNIENIE_SCIEZKI = 'zamowienia.status_sciezka'
/** Wartość opcji listy „Nowy status”: `S:<cel>` albo `S:F:<klucz statusu firmy>`. */
export const PREFIKS_SCIEZKI = 'S:'
/** Zdarzenie zamówienia: ręczna zmiana z całą ścieżką (i przypisanie statusu firmy po jej dokończeniu). */
export const STATUS_SCIEZKA = 'STATUS_SCIEZKA'
export const ZRODLO_RECZNE = 'RECZNIE'


/** Odczyt `procedury.zmianaDoPrzodu`; brak pola albo zła wartość = [] (funkcja wyłączona). Kolejność jak CELE_DO_PRZODU. */
export function parseZmianaDoPrzodu(settings: Prisma.JsonValue | null | undefined): CelDoPrzodu[] {
  const v = obiekt(obiekt(settings)['procedury'])['zmianaDoPrzodu']
  if (!Array.isArray(v)) return []
  return CELE_DO_PRZODU.filter((c) => v.includes(c))
}

export async function celeDoPrzodu(db: Db): Promise<CelDoPrzodu[]> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  return parseZmianaDoPrzodu(org?.settings ?? null)
}

/** Zapis z panelu (jak `zapiszPoEtykiecie`): blokada wiersza firmy, tylko to pole, ślad w AuditLog przy zmianie. */
export async function zapiszZmianaDoPrzodu(db: Db, cele: readonly unknown[], actorId: string): Promise<CelDoPrzodu[]> {
  const nowe = CELE_DO_PRZODU.filter((c) => cele.includes(c))
  const organizationId = organizationIdOf(db)
  await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`SELECT settings FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`
    if (!rows[0]) throw new Error('Brak firmy klienta')
    const settings = obiekt(rows[0].settings)
    const procedury = obiekt(settings['procedury'])
    const przed = parseZmianaDoPrzodu(rows[0].settings)
    if (przed.join() === nowe.join() && procedury['zmianaDoPrzodu'] !== undefined) return
    await tx.organization.update({ where: { id: organizationId }, data: { settings: { ...settings, procedury: { ...procedury, zmianaDoPrzodu: nowe } } as Prisma.InputJsonValue } })
    await tx.auditLog.create({ data: { entity: 'Organization.procedury', entityId: organizationId, actorId, before: { zmianaDoPrzodu: przed }, after: { zmianaDoPrzodu: nowe } } })
  })
  return nowe
}

// ——— podgląd skutku ———

export interface ZasadyPodgladu {
  /** Stan prowadzi Kompletor: „Do wysłania” zdejmuje towar ze stanu. Inaczej (wFirma) rozchód idzie fakturą. */
  wydanieWlasne: boolean
  /** Dokument musi być przed wydaniem (wydanie czeka na fakturę); per zamówienie, jak `faktyPrzejscia` (obca waluta). */
  dokumentWymagany: boolean
  /**
   * Kompletor wystawia dokumenty: nazwa programu i moment wyznaczony tak samo jak przy wystawianiu (`momentDlaZrodla`:
   * przy magazynie wFirmy zawsze po spakowaniu i dla każdego zamówienia); null = nie wystawia.
   */
  faktura: { program: string; moment: MomentWystawienia; tylkoNaZadanie: boolean } | null
  /**
   * Powód, dla którego Kompletor sam nie wystawi faktury temu zamówieniu (faktura z BaseLinkera, obca waluta): te same
   * warunki co rdzeń przy wydaniu (`fakturaNiePowstanieSama` w lib/rdzen/sciezka.ts); brak = faktura może powstać.
   */
  bezFaktury?: string | null
  /** Co zmiana statusu na „Wysłane”/„Odebrane” robi poza Kompletorem dla konta tego zamówienia. */
  zewnatrz: { kanal: boolean; baselinker: boolean }
}

export interface KrokPodgladu {
  krok: RodzajKroku
  na: OrderStatus
  /** Zdanie dla człowieka: co ten krok zrobi. */
  opis: string
}

/** Przycisk „Co dalej” w nagłówku karty, który rozwiązuje pewną odmowę (zamiast formularza z „Wykonaj”). */
export interface AkcjaOdmowy {
  etykieta: string
}

export interface PodgladSciezki {
  z: OrderStatus
  cel: CelDoPrzodu
  kroki: KrokPodgladu[]
  /** Powód, dla którego ścieżki nie da się wykonać (pewna odmowa); null = można potwierdzić. */
  odmowa: string | null
  /** Przy pewnej odmowie: przycisk, od którego zacząć. */
  akcja: AkcjaOdmowy | null
  /** Ostrzeżenia, które mogą zatrzymać ścieżkę w połowie (stanowisko, faktura poza tą zmianą). */
  uwagi: string[]
}

const odmiana = (n: number, jeden: string, kilka: string, wiele: string) => (n === 1 ? jeden : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? kilka : wiele)
const pozycji = (n: number) => `${n} ${odmiana(n, 'pozycja', 'pozycje', 'pozycji')}`

/** Fakty zamówienia potrzebne do opisu kroku. `pozycje` = pozycje zamówienia (zestaw = jedna), nie rezerwacje. */
export type FaktyOpisu = Pick<FaktyPrzejscia, 'aktywne' | 'uslugi' | 'fakturaWystawiona'> & { pozycje: number }

function zdanieFaktury(f: FaktyOpisu, z: ZasadyPodgladu): string {
  if (f.fakturaWystawiona) return 'Faktura już jest, druga nie powstanie.'
  if (z.bezFaktury) return `Kompletor nie wystawi tu faktury: ${z.bezFaktury}`
  if (!z.faktura) return 'Kompletor nie wystawia tu faktury (ustawienia dokumentów).'
  return `Wystawi fakturę (${z.faktura.program})${z.faktura.tylkoNaZadanie ? ', tylko gdy klient prosił o fakturę' : ''}.`
}

/**
 * Opis jednego kroku (czysta funkcja, testy). `f` = fakty zamówienia przed ścieżką; `fakturaTu` = w tym kroku
 * powstaje faktura (wyznacza `krokFaktury`), więc tu stoi zdanie o niej.
 */
export function opisKroku(krok: RodzajKroku, na: OrderStatus, f: FaktyOpisu, z: ZasadyPodgladu, fakturaTu = false): string {
  const czesci: string[] = []
  if (krok === 'SPAKOWANIE') czesci.push(`Spakuje zamówienie tak jak przycisk „Spakuj” (${pozycji(f.pozycje)} zamówienia${f.uslugi ? ', usługi bez stanu' : ''}).`)
  else czesci.push(`Status „${STATUS_LABEL[na]}”.`)
  if (fakturaTu) czesci.push(zdanieFaktury(f, z))
  if (krok === 'SPAKOWANIE' && !z.wydanieWlasne && f.aktywne) czesci.push('Towar zejdzie ze stanu razem z fakturą.')
  if (krok === 'WYDANIE') {
    if (z.wydanieWlasne && f.aktywne) czesci.push('Zdejmie ze stanu magazynu cały zarezerwowany towar.')
    if (z.bezFaktury && !f.fakturaWystawiona) czesci.push('Status przejdzie dalej bez faktury z Kompletora.')
    else if (z.dokumentWymagany && !f.fakturaWystawiona) czesci.push('Gdy faktury jeszcze nie ma, status przejdzie dalej sam po jej wystawieniu (automat czeka najwyżej dobę).')
  }
  if (krok === 'WYSLANE' || krok === 'ODEBRANE') {
    if (z.zewnatrz.kanal) czesci.push('Status trafi też do kanału sprzedaży (konto zapisuje statusy w kanale).')
    if (z.zewnatrz.baselinker) czesci.push('BaseLinker dostanie status ustawiony w firmie.')
    czesci.push('Zadziałają reguły planu akcji ustawione na ten status, tak jak przy zwykłej zmianie.')
  }
  return czesci.join(' ')
}

/**
 * Indeks kroku, w którym powstaje faktura (czysta funkcja): pierwszy krok, którego status dochodzi do momentu
 * wystawienia (`statusyMomentu`); bez wystawiania przez Kompletor albo przy fakturze już wystawionej: spakowanie
 * (tam zapada sprawa dokumentu). -1 = faktura powstanie dopiero po tej zmianie (albo brak kroku spakowania).
 */
export function krokFaktury(kroki: readonly { krok: RodzajKroku; na: OrderStatus }[], f: Pick<FaktyOpisu, 'fakturaWystawiona'>, z: Pick<ZasadyPodgladu, 'faktura' | 'bezFaktury'>): number {
  if (!z.faktura || z.bezFaktury || f.fakturaWystawiona) return kroki.findIndex((k) => k.krok === 'SPAKOWANIE')
  const m = statusyMomentu(z.faktura.moment) as readonly OrderStatus[]
  return kroki.findIndex((k) => m.includes(k.na))
}

type ZamowieniePodgladu = Pick<Order, 'id' | 'status' | 'carrier' | 'packageNo' | 'pendingAction' | 'channel' | 'channelAccountId' | 'blOrderId' | 'parentOrderId' | 'externalId' | 'flags'>

/**
 * Kompletor sam nie wystawi faktury temu zamówieniu: powód albo null. Te same warunki co rdzeń przy wydaniu
 * (`fakturaNiePowstanieSama`): faktura w drodze albo już wystawiona = null, dalej faktura z BaseLinkera, potem obca
 * waluta (sam odczyt, bez oznaczania).
 */
async function fakturaPozaKompletorem(db: Db, o: ZamowieniePodgladu, f: FaktyPrzejscia): Promise<string | null> {
  if (f.wFakturze || f.fakturaWystawiona) return null
  if (await db.invoiceAttempt.count({ where: { orderId: o.id, packageNo: o.packageNo, state: { in: ['SENDING', 'UNKNOWN'] } } })) return null
  const bl = await fakturaZBl(db, o)
  if (bl !== null) return `zamówienie ma fakturę z BaseLinkera (${bl}), druga nie powstanie.`
  const waluta = await blokadaFakturyWaluta(db, o, { wfirma: true })
  return waluta ? waluta.powod : null
}

/** Zasady skutku; `fp` = fakty zamówienia (wydanie i „dokument przed wysyłką” z poprawką per zamówienie). */
async function zasadyPodgladu(db: Db, o: ZamowieniePodgladu, fp: FaktyPrzejscia): Promise<ZasadyPodgladu> {
  const r = await db.reservation.findFirst({ where: { orderId: o.id }, orderBy: { id: 'asc' }, select: { warehouseId: true } })
  const zrodlo = r ? await zrodloStanu(db, r.warehouseId) : await zrodloStanu(db)
  const [org, konto, bezFaktury] = await Promise.all([
    db.organization.findFirst({ select: { settings: true } }),
    db.channelConfig.findFirst({ where: { channel: o.channel, channelAccountId: o.channelAccountId }, select: { active: true, statusMode: true, config: true } }),
    fakturaPozaKompletorem(db, o, fp),
  ])
  const u = parseUstawieniaDokumentow(org?.settings ?? null, { maWfirme: zrodlo === 'WFIRMA' })
  const m = momentDlaZrodla(zrodlo === 'WFIRMA' ? 'WFIRMA' : 'KOMPLETOR', u)
  const program = ETYKIETA_PROGRAMU[u.program as ProgramWbudowany] ?? String(u.program)
  return {
    wydanieWlasne: !!fp.wydanieWlasne,
    dokumentWymagany: fp.dokumentWymagany !== false,
    faktura: u.fakturyWlaczone && u.program !== 'brak' ? { program, moment: m.wystawiajPrzy, tylkoNaZadanie: m.tylkoNaZadanie } : null,
    bezFaktury,
    zewnatrz: {
      kanal: !!konto?.active && konto.statusMode === 'PRACA' && obiekt(konto.config)['zapisWlaczony'] === true,
      baselinker: o.blOrderId !== null && parseStatusBl(org?.settings ?? null).wlaczony,
    },
  }
}

/** Przycisk karty, który rozwiązuje pewną odmowę planu (status zamówienia). */
function akcjaDlaStatusu(status: OrderStatus): AkcjaOdmowy | null {
  if (status === 'DO_WYJASNIENIA') return { etykieta: 'Wyjaśnione' }
  if (status === 'NOWE') return { etykieta: 'Oznacz jako opłacone' }
  return null
}

/** Podgląd skutku bez zapisu: kroki z `planSciezki`, każdy z opisem; pewna odmowa zamiast formularza. */
export async function podgladSciezki(db: Db, orderId: string, cel: CelDoPrzodu): Promise<PodgladSciezki | null> {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { id: true, status: true, carrier: true, packageNo: true, pendingAction: true, channel: true, channelAccountId: true, blOrderId: true, parentOrderId: true, externalId: true, flags: true } })
  if (!o) return null
  const fp = await faktyPrzejscia(db, o)
  const f: FaktyOpisu = { ...fp, pozycje: await db.orderLine.count({ where: { orderId: o.id, removed: false } }) }
  const plan = planSciezki(o.status, cel, o.carrier, bezPaczki(fp))
  const z = await zasadyPodgladu(db, o, fp)
  const uwagi: string[] = []
  const pakuje = plan.kroki.some((k) => k.krok === 'SPAKOWANIE')
  let odmowa = plan.odmowa
  let akcja = plan.odmowa ? akcjaDlaStatusu(o.status) : null
  if (!odmowa && o.pendingAction?.startsWith('CANCEL')) odmowa = 'Anulowanie czeka na rozstrzygnięcie (faktura w drodze): poczekaj na jego wynik, dopiero potem zmieniaj status.'
  if (!odmowa && pakuje && fp.otwarteBraki) {
    // spakowanie jest zawsze pierwszym krokiem, a automat nigdy nie zamyka braków: ścieżka nie ruszy
    odmowa = `Brakuje towaru (${pozycji(fp.otwarteBraki)}), więc ścieżka nie ruszy. Spakuj zamówienie przyciskiem „Spakuj” i tam zdecyduj o brakach albo poczekaj na dostawę; potem wróć do zmiany statusu.`
    akcja = { etykieta: 'Spakuj' }
  }
  if (!odmowa && pakuje) {
    // spakowanie zamówienia z fakturą BaseLinkera odrzuca `packOrder` (dopóki na karcie nie ma „Pakuj mimo…”)
    const bl = await blokadaPakowaniaFakturaBl(db, o)
    if (bl !== null) odmowa = odmowaPakowaniaFakturaBl(bl, o.parentOrderId !== null)
  }
  if (!odmowa && z.bezFaktury && plan.kroki.some((k) => k.krok === 'WYDANIE') && f.aktywne && (!z.wydanieWlasne || z.dokumentWymagany)) {
    // wydanie czeka na fakturę, której Kompletor nie wystawi: rdzeń skończy odmową FAKTURA_NIE_POWSTANIE
    odmowa = `Kompletor nie wystawi tu faktury: ${z.bezFaktury} Wydanie towaru czeka na fakturę, więc ścieżka nie dojdzie dalej niż „Spakowane”. Co zrobić: wystaw fakturę ręcznie, potem wróć do zmiany statusu.`
  }
  if (!odmowa && !plan.kroki.length) odmowa = 'Zamówienie już ma ten status albo jest dalej.'
  const iF = krokFaktury(plan.kroki, f, z)
  if (!odmowa && iF < 0 && z.faktura && !z.bezFaktury && !f.fakturaWystawiona) uwagi.push(`Faktura powstanie dopiero ${ETYKIETA_MOMENTU[z.faktura.moment]}, poza tą zmianą.`)
  return { z: o.status, cel, kroki: plan.kroki.map((k, i) => ({ ...k, opis: opisKroku(k.krok, k.na, f, z, i === iF) })), odmowa, akcja: odmowa ? akcja : null, uwagi }
}

// ——— opcje listy „Nowy status” ———

export interface OpcjaSciezki {
  wartosc: string
  etykieta: string
}

/**
 * Opcje „z całą ścieżką” do listy na karcie (czysta funkcja). Tylko cele dozwolone przez firmę, do których jest droga
 * z obecnego statusu przez co najmniej jeden krok pośredni (bez odmowy planu). Cel osiągalny jednym zwykłym
 * przejściem zostaje przy zwykłej opcji (`bezposrednie`). Statusy firmy z tym statusem bazowym zastępują nazwę rdzenia.
 */
export function opcjeSciezki(
  o: { status: OrderStatus; carrier: Carrier | null },
  bezPaczkiZam: boolean,
  dozwolone: readonly CelDoPrzodu[],
  bezposrednie: ReadonlySet<string>,
  defs: readonly StatusFirmyT[] = [],
): OpcjaSciezki[] {
  const c = o.carrier ?? 'BRAK'
  const aktywne = sortujStatusy(defs).filter((d) => d.active && (!d.carriers.length || d.carriers.includes(c)))
  const out: OpcjaSciezki[] = []
  for (const cel of dozwolone) {
    if (bezposrednie.has(cel)) continue
    const plan = planSciezki(o.status, cel, o.carrier, bezPaczkiZam)
    if (plan.odmowa || !plan.kroki.length) continue
    const w = aktywne.filter((d) => d.baseStatus === cel)
    if (!w.length) out.push({ wartosc: `${PREFIKS_SCIEZKI}${cel}`, etykieta: `${STATUS_LABEL[cel]} (z całą ścieżką)` })
    for (const d of w) out.push({ wartosc: `${PREFIKS_SCIEZKI}F:${d.key}`, etykieta: `${d.name} (z całą ścieżką)` })
  }
  return out
}

/** Konto zamówienia w trybie PRACA na tej instancji (ta sama bramka co `zmienStatus`); zła konfiguracja = nie. */
export async function kontoWPracy(db: Db, o: NonNullable<Awaited<ReturnType<typeof wczytajZamowienieEkranu>>>, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  try {
    return pracaDostepna(await kontoZamowienia(db, o, env), env)
  } catch {
    return false
  }
}

/** Opcje dla karty (z bramkami); [] = brak uprawnienia, funkcja wyłączona w firmie albo konto poza PRACA. */
export async function stanOpcjiSciezki(db: Db, orderId: string, uprawnienia: ReadonlySet<string>, bezposrednie: ReadonlySet<string>, env: Record<string, string | undefined> = process.env): Promise<OpcjaSciezki[]> {
  if (!uprawnienia.has(UPRAWNIENIE_SCIEZKI) || !uprawnienia.has('zamowienia.status_dowolny')) return []
  const dozwolone = await celeDoPrzodu(db)
  if (!dozwolone.length) return []
  const o = await wczytajZamowienieEkranu(db, orderId)
  if (!o || !(await kontoWPracy(db, o, env))) return []
  const [f, sf] = await Promise.all([faktyPrzejscia(db, o), statusyFirmy(db)])
  return opcjeSciezki(o, bezPaczki(f), dozwolone, bezposrednie, sf.statusy)
}

/** Cel z wartości opcji: `S:<cel>` albo `S:F:<klucz>`; null = to nie jest opcja ścieżki. */
export async function celZWartosci(db: Db, wartosc: string, carrier: Carrier | null): Promise<{ cel: CelDoPrzodu; firmy: StatusFirmyT | null } | { blad: string } | null> {
  if (!wartosc.startsWith(PREFIKS_SCIEZKI)) return null
  const v = wartosc.slice(PREFIKS_SCIEZKI.length)
  if (v.startsWith('F:')) {
    const firmy = (await statusyFirmy(db)).statusy.find((d) => d.key === v.slice(2) && d.active) ?? null
    if (!firmy) return { blad: 'Tego statusu firma już nie ma: odśwież kartę.' }
    if (firmy.carriers.length && !firmy.carriers.includes(carrier ?? 'BRAK')) return { blad: `Status „${firmy.name}” nie pasuje do przewoźnika tego zamówienia: odśwież kartę.` }
    if (!isCelDoPrzodu(firmy.baseStatus)) return { blad: `Status „${firmy.name}” nie jest statusem, na który da się przejść całą ścieżką.` }
    return { cel: firmy.baseStatus, firmy }
  }
  if (!isCelDoPrzodu(v)) return { blad: 'Nieznany status.' }
  return { cel: v, firmy: null }
}

// ——— wykonanie ———

export interface ZlecenieSciezkiRecznej {
  orderId: string
  status: string
  powod: string
  userId: string
  uprawnienia: ReadonlySet<string>
  /** Człowiek zobaczył listę kroków i ją potwierdził (pole formularza). */
  potwierdzone: boolean
}

export interface WynikSciezkiRecznej {
  blad: string | null
  zmiana: boolean
  /** Komunikat bez błędu (np. czeka na fakturę). */
  info: string | null
  wynik?: WynikSciezki
}

export const BEZ_UPRAWNIENIA_SCIEZKI = 'Zmiana statusu z całą ścieżką wymaga uprawnienia „Zmiana statusu do przodu z całą ścieżką” (Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia).'
export const BEZ_POTWIERDZENIA = 'Najpierw zobacz listę kroków i potwierdź ją: ta zmiana spakuje zamówienie, wystawi fakturę i zdejmie towar ze stanu według ustawień firmy.'

/**
 * Wykonanie po potwierdzeniu. Powód i bramki trybu pracy sprawdza wołający (`zmienStatus`), tu: uprawnienie, ustawienie
 * firmy, plan i potwierdzenie, potem `przeprowadzZamowienie` i ślad STATUS_SCIEZKA.
 */
export async function wykonajSciezkeReczna(db: Db, z: ZlecenieSciezkiRecznej): Promise<WynikSciezkiRecznej> {
  const nic = (blad: string): WynikSciezkiRecznej => ({ blad, zmiana: false, info: null })
  if (!z.uprawnienia.has(UPRAWNIENIE_SCIEZKI)) return nic(BEZ_UPRAWNIENIA_SCIEZKI)
  const o = await db.order.findUnique({ where: { id: z.orderId }, select: { id: true, status: true, carrier: true, packageNo: true, companyStatus: true } })
  if (!o) return nic('Nie ma takiego zamówienia.')
  const c = await celZWartosci(db, z.status, o.carrier)
  if (!c) return nic('Nieznany status.')
  if ('blad' in c) return nic(c.blad)
  if (!(await celeDoPrzodu(db)).includes(c.cel)) return nic(`Firma nie pozwala przechodzić całą ścieżką na „${STATUS_LABEL[c.cel]}” (Ustawienia → Wysyłka i druk → Przewoźnicy, „Zmiana statusu do przodu”).`)
  const f = await faktyPrzejscia(db, o)
  const plan = planSciezki(o.status, c.cel, o.carrier, bezPaczki(f))
  if (plan.odmowa) return nic(plan.odmowa)
  if (!plan.kroki.length) {
    // podwójne kliknięcie: status już jest; status firmy przypisany, gdy go brak
    // (ze śladem w historii, jak każda ręczna zmiana statusu firmy)
    if (c.firmy && o.status === c.cel && o.companyStatus !== c.firmy.key) {
      const d = c.firmy
      const zmienione = await runTx(db, async (tx) => {
        const n = await tx.order.updateMany({ where: { id: o.id, status: c.cel, OR: [{ companyStatus: null }, { companyStatus: { not: d.key } }] }, data: { companyStatus: d.key } })
        if (!n.count) return false
        await tx.orderEvent.create({ data: { orderId: o.id, kind: STATUS_SCIEZKA, actorId: `user:${z.userId}`, data: { z: o.status, na: o.status, cel: c.cel, powod: z.powod.slice(0, 300), kroki: [], statusFirmy: d.key, nazwa: d.name } } })
        return true
      })
      return { blad: null, zmiana: zmienione, info: null }
    }
    return { blad: null, zmiana: false, info: null }
  }
  if (!z.potwierdzone) return nic(BEZ_POTWIERDZENIA)
  const actorId = `user:${z.userId}`
  const firmy = c.firmy ? { statusFirmy: c.firmy.key, nazwa: c.firmy.name } : {}
  let w: WynikSciezki
  try {
    w = await przeprowadzZamowienie(db, { orderId: o.id, cel: c.cel, actorId, zrodlo: ZRODLO_RECZNE, powod: z.powod })
  } catch (e) {
    // błąd w połowie (baza): wykonane kroki mają własne wpisy, a ślad z powodem i celem zostaje mimo wyjątku
    await zapiszSladBledu(db, o.id, actorId, { z: o.status, cel: c.cel, powod: z.powod, blad: e, ...firmy }).catch(() => undefined)
    throw e
  }
  await zapiszSlad(db, o.id, actorId, { z: o.status, cel: c.cel, powod: z.powod, w, ...firmy })
  if (c.firmy && w.osiagniety) await db.order.updateMany({ where: { id: o.id, status: c.firmy.baseStatus }, data: { companyStatus: c.firmy.key } })
  // CZEKA: rdzeń zapamiętał cel, status firmy czeka obok; inaczej ewentualny stary wpis znika
  await zapiszStatusFirmySciezki(db, o.id, c.firmy && w.zatrzymanie?.rodzaj === 'CZEKA' ? { klucz: c.firmy.key, cel: c.cel } : null)
  const zmiana = w.kroki.some((k) => k.wynik === 'WYKONANY')
  if (w.celZdjety) return { blad: null, zmiana, info: 'Ścieżkę zatrzymała w międzyczasie inna zmiana tego zamówienia: odśwież kartę.', wynik: w }
  if (!w.zatrzymanie) return { blad: null, zmiana, info: null, wynik: w }
  const k = komunikatZatrzymania(w.zatrzymanie, w.status, c.firmy?.name ?? STATUS_LABEL[c.cel])
  if (w.zatrzymanie.rodzaj === 'ODMOWA') return { blad: k, zmiana, info: null, wynik: w }
  return { blad: null, zmiana, info: k, wynik: w }
}

/**
 * Komunikat zatrzymania dla człowieka (karta i akcja masowa) według kodu rdzenia: gdzie zamówienie stoi i co zrobić.
 * Czysta funkcja (testy). `cel` = nazwa wybranego statusu (status firmy albo rdzenia).
 */
export function komunikatZatrzymania(s: Pick<ZatrzymanieSciezki, 'kod' | 'powod'>, status: OrderStatus, cel: string): string {
  const gdzie = `Zamówienie stoi w statusie „${STATUS_LABEL[status]}”.`
  // po kroku ręcznym lista „Nowy status” pokaże cel jako zwykłą opcję albo „z całą ścieżką”, zależnie od stanu
  const jeszczeRaz = `potem wybierz „${cel}” na liście „Nowy status” jeszcze raz.`
  const doba = 'Jeśli nie stanie się to w ciągu doby, automat przestanie czekać i zobaczysz alert.'
  switch (s.kod) {
    case 'FAKTURA_W_DRODZE':
      return `${gdzie} Czeka na fakturę: gdy powstanie, status przejdzie sam na „${cel}”. ${doba}`
    case 'OKNO_STANOWISKA':
      return `${gdzie} Ktoś ma je otwarte na stanowisku pakowania. Gdy stanowisko je spakuje (a gdy nikt nie spakuje, automat po zamknięciu okna, najpóźniej po 30 minutach), status przejdzie sam na „${cel}”. „Nie spakowano” albo przerwane zbieranie wyłącza to dokończenie. ${doba}`
    case 'BRAKI':
      return `${gdzie} Brakuje towaru, więc nie zostało spakowane. Co zrobić: spakuj je przyciskiem „Spakuj” na karcie i tam zdecyduj o brakach (paczka bez nich = zwrot pieniędzy albo mniejsze pobranie) albo poczekaj na dostawę (lista „Braki towaru”). Po spakowaniu wybierz „${cel}” na liście „Nowy status” jeszcze raz.`
    case 'PRZEDSPRZEDAZ':
      return `${gdzie} Czeka na towar z przedsprzedaży, więc nie zostało spakowane. Co zrobić: poczekaj na dostawę (lista „Braki towaru”); gdy towar wejdzie na stan, ${jeszczeRaz}`
    case 'NIEOPLACONE':
      return `${gdzie} Nie jest opłacone. Co zrobić: sprawdź wpłatę i kliknij „Oznacz jako opłacone” na karcie, ${jeszczeRaz}`
    case 'DO_WYJASNIENIA':
      return `${gdzie} Najpierw trzeba je wyjaśnić (powód w ramce u góry karty). Co zrobić: rozwiąż sprawę i kliknij „Wyjaśnione”, ${jeszczeRaz}`
    case 'BLAD_FAKTURY':
      return `${gdzie} Faktura nie powstała. Co zrobić: popraw dane faktury na karcie i kliknij „Ponów fakturę”, ${jeszczeRaz}`
    case 'FAKTURA_NIE_POWSTANIE':
      return `${gdzie} Kompletor sam nie wystawi tu faktury: ${s.powod} Co zrobić: wystaw fakturę, ${jeszczeRaz}`
    case 'CEL_WYGASL':
      return `${gdzie} Automat czekał ponad dobę i przestał: ${s.powod} Co zrobić: sprawdź kartę, ${jeszczeRaz}`
    case 'ANULOWANIE_W_TOKU':
      return `${gdzie} Anulowanie czeka na rozstrzygnięcie (faktura w drodze). Co zrobić: poczekaj na wynik anulowania, dopiero potem zmieniaj status.`
    case 'ANULOWANE':
    case 'REKLAMACJA':
      return `${gdzie} Na tym statusie ścieżki nie da się przejść.`
    case 'SPRZECZNY_CEL':
      return `${gdzie} „${cel}” nie pasuje do tego zamówienia (${s.powod}). Co zrobić: wybierz inny status.`
    case 'ODMOWA_PAKOWANIA':
      return `${gdzie} Nie udało się spakować: ${s.powod} Co zrobić: otwórz pakowanie przyciskiem „Spakuj” na karcie i sprawdź komunikat.`
    case 'ODMOWA_PRZEJSCIA':
      return `${gdzie} Status nie przeszedł dalej: ${s.powod}`
  }
}

async function zapiszSlad(db: Db, orderId: string, actorId: string, d: { z: OrderStatus; cel: CelDoPrzodu; powod: string; w: WynikSciezki; statusFirmy?: string; nazwa?: string }): Promise<void> {
  await db.orderEvent.create({
    data: {
      orderId,
      kind: STATUS_SCIEZKA,
      actorId,
      data: {
        z: d.z,
        na: d.w.status,
        cel: d.cel,
        powod: d.powod.slice(0, 300),
        kroki: d.w.kroki.filter((k) => k.wynik === 'WYKONANY').map((k) => k.krok),
        ...(d.w.zatrzymanie ? { zatrzymanie: { rodzaj: d.w.zatrzymanie.rodzaj, kod: d.w.zatrzymanie.kod, powod: d.w.zatrzymanie.powod.slice(0, 300) } } : {}),
        ...(d.statusFirmy ? { statusFirmy: d.statusFirmy, nazwa: d.nazwa ?? null } : {}),
      },
    },
  })
}

async function zapiszSladBledu(db: Db, orderId: string, actorId: string, d: { z: OrderStatus; cel: CelDoPrzodu; powod: string; blad: unknown; statusFirmy?: string; nazwa?: string }): Promise<void> {
  const teraz = await db.order.findUnique({ where: { id: orderId }, select: { status: true } })
  const tekst = (d.blad instanceof Error ? d.blad.message : String(d.blad)).slice(0, 200)
  await db.orderEvent.create({
    data: {
      orderId,
      kind: STATUS_SCIEZKA,
      actorId,
      data: {
        z: d.z,
        na: teraz?.status ?? d.z,
        cel: d.cel,
        powod: d.powod.slice(0, 300),
        kroki: [],
        zatrzymanie: { rodzaj: 'BLAD', powod: `błąd w trakcie (wykonane kroki widać w osobnych wpisach): ${tekst}` },
        ...(d.statusFirmy ? { statusFirmy: d.statusFirmy, nazwa: d.nazwa ?? null } : {}),
      },
    },
  })
}

// ——— dokończenie (trwały cel rdzenia) i status firmy ———
// Ścieżka zatrzymana CZEKA (faktura w drodze, okno stanowiska) zostawia na zamówieniu trwały cel rdzenia
// (`flags.celSciezki`), który dokańcza przebieg workera `kontynuujSciezki` (lib/wysylka/po-etykiecie.ts), także bez
// przesyłki. Rdzeń nie zna statusów własnych firmy, więc wybrany status firmy czeka obok w `flags.statusFirmySciezki`
// i przypisuje go `dokonczStatusyFirmySciezki` (ten sam przebieg workera, zaraz po dokończeniu ścieżek). Oba wpisy
// zdejmuje rdzeń (`zdejmijCelSciezkiTx` w lib/rdzen/sciezka-cel.ts) w tej samej transakcji co anulowanie, „Do
// wyjaśnienia”, cofnięcie, przerwane zbieranie, „Nie spakowano” i każdą ręczną zmianę statusu; cel osiągnięty dowolną
// drogą schodzi w `moveOrderInTx`, a status firmy zostaje do przypisania tutaj.

/** Zapis albo zdjęcie statusu firmy, który ma dostać zamówienie po dokończeniu ścieżki (pod blokadą zamówienia). */
async function zapiszStatusFirmySciezki(db: Db, orderId: string, w: { klucz: string; cel: CelDoPrzodu } | null): Promise<void> {
  await runTx(db, async (tx) => {
    const o = await lockOrder(tx, orderId)
    const byl = flagsOf(o).statusFirmySciezki ?? null
    // cel zdjęty w międzyczasie (anulowanie, cofnięcie, inna zmiana): bez celu i przed nim status firmy nie ma na co czekać
    if (w && celSciezkiZFlag(o.flags)?.cel !== w.cel && o.status !== w.cel) w = null
    if (!w && !byl) return
    if (w && byl?.aktywny && byl.klucz === w.klucz && byl.cel === w.cel) return
    await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(o, { statusFirmySciezki: w ? { aktywny: true, klucz: w.klucz, cel: w.cel } : null }) } })
  })
}

/**
 * Przypisanie statusu firmy po dokończeniu ścieżki. Kandydaci: `flags.statusFirmySciezki.aktywny` i status z
 * `CELE_SCIEZKI` (wszystkie statusy, do których prowadzi cel, także „Odebrane” ze śledzenia albo z przycisku). Pod
 * blokadą zamówienia: aktywny trwały cel = dalej czeka; bez celu i status równy celowi = status firmy przypisany i ślad
 * STATUS_SCIEZKA (`dokonczenie`); status inny (zamówienie poszło dalej albo w bok) albo status firmy usunięty = wpis
 * zdjęty bez przypisania. Każde zamówienie osobno.
 */
export async function dokonczStatusyFirmySciezki(db: Db, opts: { limit?: number } = {}): Promise<{ przypisane: number; zdjete: number; bledy: number }> {
  const wynik = { przypisane: 0, zdjete: 0, bledy: 0 }
  const limit = opts.limit ?? 100
  const rows = await db.order.findMany({
    // „Do realizacji”: cofnięte zamówienie, z którego automat zdjął cel; wpis schodzi, zamiast czekać na dojście po dniach
    where: { status: { in: [...CELE_SCIEZKI, 'DO_REALIZACJI'] as OrderStatus[] }, flags: { path: ['statusFirmySciezki', 'aktywny'], equals: true } },
    select: { id: true, flags: true },
    orderBy: { updatedAt: 'asc' },
    take: limit * 5,
  })
  // czekające obok aktywnego celu nie zasłaniają gotowych (odsiane przed limitem; pod blokadą sprawdzone jeszcze raz)
  const gotowe = rows.filter((r) => !celSciezkiZFlag(r.flags)).slice(0, limit)
  if (!gotowe.length) return wynik
  const defs = (await statusyFirmy(db)).statusy
  for (const r of gotowe) {
    try {
      const przypisany = await runTx(db, async (tx) => {
        const o = await lockOrder(tx, r.id)
        const s = flagsOf(o).statusFirmySciezki
        if (!s?.aktywny) return null
        if (celSciezkiZFlag(o.flags)) return null // trwały cel dalej aktywny: czeka
        const def = defs.find((d) => d.key === s.klucz && d.active && d.baseStatus === s.cel && (!d.carriers.length || d.carriers.includes(o.carrier ?? 'BRAK')))
        const przypisz = !!def && o.status === s.cel && o.companyStatus !== def.key
        await tx.order.update({ where: { id: o.id }, data: { flags: mergeFlags(o, { statusFirmySciezki: null }), ...(przypisz ? { companyStatus: def!.key } : {}) } })
        if (przypisz) await tx.orderEvent.create({ data: { orderId: o.id, kind: STATUS_SCIEZKA, actorId: 'system:kontynuacja', data: { z: o.status, na: o.status, cel: s.cel, kroki: [], statusFirmy: def!.key, nazwa: def!.name, dokonczenie: true } } })
        return przypisz
      })
      if (przypisany) wynik.przypisane++
      else if (przypisany === false) wynik.zdjete++
    } catch (e) {
      wynik.bledy++
      console.error(`[sciezka-status-firmy] ${r.id}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return wynik
}
