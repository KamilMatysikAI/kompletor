// kafle sprzedaży na Pulpicie (Zamówienia, Przychód brutto, Sprzedane sztuki, Aktywne oferty) ze zmianą
// w procentach wobec okresu odniesienia: poprzedni okres albo ten sam okres rok wcześniej (ustawienie firmy).
//
// Liczby kafli liczy `porownanieSprzedazy` (lib/api/raporty-sprzedaz.ts), ta sama funkcja co ekran „Raporty”, API
// i MCP, więc Pulpit i Raporty nigdy nie pokazują różnych kwot za ten sam zakres (archiwum, waluty
// anulowane poza sprzedażą). Ten plik nie czyta zamówień ani archiwum sam (strażnik
// tests/archiwum-straznik.test.ts). Okres odniesienia wyznacza `zakresPorownania` (lib/api/raporty-porownanie.ts).
// Porównanie sprzed początku danych (archiwum albo pierwszy odczyt konta) nie pokazuje procentu: kafel mówi
// „brak danych sprzed …” albo „dane niepełne”, żeby nie pokazać fałszywego wzrostu.
//
// Zakres kafli to pełne dni do wczoraj włącznie: dzisiejszy niepełny dzień wobec pełnych dni okresu
// odniesienia dawałby rano fałszywy spadek. „Dziś” ma na Pulpicie własny blok. Bieżący miesiąc = od 1. dnia do
// wczoraj; 1. dnia miesiąca kafle pokazują dzisiejsze liczby bez procentu („miesiąc dopiero się zaczął”).
//
// Koszt: wynik kafli trzymamy w pamięci procesu na firmę (klucz: firma + ustawienie + dzień polski, TTL 90 s),
// kasowanej przy zapisie ustawienia; klient bez firmy omija pamięć.
//
// Ustawienie: `Organization.settings.kafleSprzedazy` = { zakres: '7' | '30' | '90' | 'miesiac', odniesienie:
// 'poprzedni' | 'rok' }; brak albo zły wpis = domyślnie 30 dni, poprzedni okres.
import type { Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '@/lib/db'
import { type Miary, porownanieSprzedazy, type RaportSprzedazy, zmianaProcent } from '@/lib/api/raporty-sprzedaz'
import { liczbyZmiany, opisBezKont, opisZakresu, porownanieCzesciowe, porownanieNiepelne, type TrybPorownania, uwagaPorownania, zakresPorownania } from '@/lib/api/raporty-porownanie'
import { addDays, toWarsaw, type IsoDay } from '@/lib/rdzen/kalendarz'
import type { WalutaApi } from './sumy-walut'
import { isObj } from '../pomocniki/json'

export const KAFLE_KLUCZ = 'kafleSprzedazy'

export type ZakresKafli = '7' | '30' | '90' | 'miesiac'
export type OdniesienieKafli = 'poprzedni' | 'rok'
export const ZAKRESY_KAFLI: readonly ZakresKafli[] = ['7', '30', '90', 'miesiac']
export const ODNIESIENIA_KAFLI: readonly OdniesienieKafli[] = ['poprzedni', 'rok']

export interface UstawieniaKafli {
  zakres: ZakresKafli
  odniesienie: OdniesienieKafli
}

export const DOMYSLNE_KAFLE: UstawieniaKafli = { zakres: '30', odniesienie: 'poprzedni' }

export const OPIS_ZAKRESU_KAFLI: Record<ZakresKafli, string> = { '7': 'ostatnie 7 dni do wczoraj', '30': 'ostatnie 30 dni do wczoraj', '90': 'ostatnie 90 dni do wczoraj', miesiac: 'bieżący miesiąc do wczoraj' }
export const OPIS_ODNIESIENIA_KAFLI: Record<OdniesienieKafli, string> = { poprzedni: 'poprzedni okres', rok: 'ten sam okres rok wcześniej' }


/** Ustawienie kafli z `Organization.settings` (biała lista; zły albo brakujący wpis = wartość domyślna pola). */
export function czytajUstawieniaKafli(settings: Prisma.JsonValue | null | undefined): UstawieniaKafli {
  const k = isObj(settings) ? settings[KAFLE_KLUCZ] : undefined
  const o = isObj(k) ? k : {}
  const zakres = (ZAKRESY_KAFLI as readonly unknown[]).includes(o['zakres']) ? (o['zakres'] as ZakresKafli) : DOMYSLNE_KAFLE.zakres
  const odniesienie = (ODNIESIENIA_KAFLI as readonly unknown[]).includes(o['odniesienie']) ? (o['odniesienie'] as OdniesienieKafli) : DOMYSLNE_KAFLE.odniesienie
  return { zakres, odniesienie }
}

/** Walidacja wartości z formularza; null = wartość spoza listy (formularz podmieniony). */
export function ustawieniaKafliZFormularza(v: { zakres: unknown; odniesienie: unknown }): UstawieniaKafli | null {
  if (!(ZAKRESY_KAFLI as readonly unknown[]).includes(v.zakres)) return null
  if (!(ODNIESIENIA_KAFLI as readonly unknown[]).includes(v.odniesienie)) return null
  return { zakres: v.zakres as ZakresKafli, odniesienie: v.odniesienie as OdniesienieKafli }
}

/**
 * Zakres kafli w czasie polskim, same pełne dni: ostatnie N dni do wczoraj włącznie albo od 1. dnia bieżącego miesiąca
 * do wczoraj. 1. dnia miesiąca pełnych dni jeszcze nie ma: zakres = dziś, `poczatekMiesiaca` (kafle bez procentu).
 */
export function zakresKafli(zakres: ZakresKafli, now: Date): { od: IsoDay; do: IsoDay; poczatekMiesiaca: boolean } {
  const dzis = toWarsaw(now).day
  const wczoraj = addDays(dzis, -1)
  if (zakres === 'miesiac') {
    const pierwszy: IsoDay = `${dzis.slice(0, 8)}01`
    return pierwszy === dzis ? { od: dzis, do: dzis, poczatekMiesiaca: true } : { od: pierwszy, do: wczoraj, poczatekMiesiaca: false }
  }
  return { od: addDays(wczoraj, -(Number(zakres) - 1)), do: wczoraj, poczatekMiesiaca: false }
}

/**
 * Tryb porównania raportu dla ustawienia kafli. „Poprzedni okres” bieżącego miesiąca to te same dni miesiąc wcześniej
 * (1–25.11 → 1–25.10), jak „Miesiąc wcześniej” w Raportach; dla 7, 30 i 90 dni tyle samo dni tuż przed.
 */
export function trybKafli(u: UstawieniaKafli): TrybPorownania {
  if (u.odniesienie === 'rok') return 'rok'
  return u.zakres === 'miesiac' ? 'miesiac' : 'poprzedni'
}

/** Odnośnik do Raportów z tym samym zakresem i porównaniem (domyślny tryb Raportów `poprzedni` bez parametru). */
export function adresRaportuKafli(od: IsoDay, doDnia: IsoDay, tryb: TrybPorownania): string {
  const p = new URLSearchParams({ od, do: doDnia })
  if (tryb !== 'poprzedni') p.set('porownaj', tryb)
  return `/raporty?${p.toString()}`
}

function dataPl(d: IsoDay): string {
  return `${Number(d.slice(8, 10))}.${d.slice(5, 7)}.${d.slice(0, 4)}`
}

/**
 * Stan porównania kafla: `zmiana` (procent obok liczby), `bez-bazy` (pełne dane, w okresie odniesienia 0, procentu nie
 * ma), `niepelne` (część kont ma dane dopiero od daty po początku okresu odniesienia), `brak-danych` (cały okres
 * odniesienia przed początkiem danych), `bez-porownania` (kafel bez porównania: Aktywne oferty).
 */
export type StanKafla = 'zmiana' | 'bez-bazy' | 'niepelne' | 'brak-danych' | 'bez-porownania'

export interface KafelSprzedazy {
  klucz: 'zamowienia' | 'przychod' | 'sztuki' | 'oferty'
  tytul: string
  /** liczba (sztuki, zamówienia, oferty) albo kwota w złotych (przychód) */
  wartosc: number
  /** przychód: zamówienia w innych walutach (przeliczone kursem NBP albo bez kursu) do formatowania kwoty */
  inneWaluty: WalutaApi[]
  /** sprzedane sztuki: produkty na wagę w kg (osobno, nie dodają się do sztuk) */
  kg: number
  /** wartość okresu odniesienia (null = bez porównania albo brak danych) */
  wczesniej: number | null
  /** zmiana w procentach z jednym miejscem; null = nie pokazujemy (stan inny niż `zmiana`) */
  zmiana: number | null
  stan: StanKafla
  /** podpis pod liczbą: z czym porównujemy albo dlaczego bez procentu */
  podpis: string
  /** pełne zdanie objaśnienia przy danych niepełnych albo ich braku (podpowiedź), null = bez */
  objasnienie: string | null
}

export interface KafleSprzedazy {
  ustawienia: UstawieniaKafli
  od: IsoDay
  do: IsoDay
  tryb: TrybPorownania
  /** zakres odniesienia */
  porownanieOd: IsoDay
  porownanieDo: IsoDay
  /** odnośnik do Raportów z tym samym zakresem i porównaniem */
  adresRaportu: string
  /** 1. dzień miesiąca przy zakresie „bieżący miesiąc”: dzisiejsze liczby bez procentu */
  poczatekMiesiaca: boolean
  /** podpis sekcji: jaki zakres dat widać i z czym porównujemy */
  naglowek: string
  /** objaśnienie danych niepełnych albo ich braku, raz pod rzędem kafli (widoczne też na telefonie); null = bez */
  objasnienie: string | null
  kafle: KafelSprzedazy[]
}

export const PODPIS_POCZATKU_MIESIACA = 'miesiąc dopiero się zaczął, porównanie od jutra'

/**
 * Model kafli z wyniku raportu (funkcja czysta). `r.poprzedni` musi być ustawiony (kafle zawsze z porównaniem).
 * `oferty` = aktywne oferty na aktywnych kontach kanałów.
 */
export function modelKafli(r: RaportSprzedazy, oferty: number, u: UstawieniaKafli, tryb: TrybPorownania, poczatekMiesiaca = false): KafleSprzedazy {
  const P = r.poprzedni
  if (!P) throw new Error('Kafle sprzedaży wymagają okresu porównania')
  const rok = r.do.slice(0, 4)
  const vs = `vs. ${opisZakresu(P.od, P.do, rok)}`
  const opis = OPIS_ZAKRESU_KAFLI[u.zakres]
  const naglowek = poczatekMiesiaca
    ? `Dziś (${opisZakresu(r.od, r.do, rok)}): ${PODPIS_POCZATKU_MIESIACA}`
    : `${opis.charAt(0).toUpperCase()}${opis.slice(1)} (${opisZakresu(r.od, r.do, rok)}) vs. ${u.odniesienie === 'rok' ? 'ten sam okres rok wcześniej' : 'poprzedni okres'} (${opisZakresu(P.od, P.do, rok)})`
  const uwaga = uwagaPorownania(P)
  const niepelne = porownanieNiepelne(P)
  // najpóźniejszy początek danych wśród kont z niepełnym porównaniem: od tej daty porównanie jest pełne
  const pozniejszyStart = P.kontaBezDanych.reduce<IsoDay | null>((x, k) => (x === null || k.daneOd > x ? k.daneOd : x), null)
  // część kont bez danych za okres porównania (nowe źródło zamówień): zmiana z kont porównywalnych, liczby z sum
  const czesciowe = porownanieCzesciowe(P)
  const porownaj = (f: (m: Miary) => number): Pick<KafelSprzedazy, 'wczesniej' | 'zmiana' | 'stan' | 'podpis' | 'objasnienie'> => {
    const wczesniej = f(P.razem)
    const doZmiany = liczbyZmiany(r.razem, P.razem, P.baza, f)
    if (poczatekMiesiaca) return { wczesniej: null, zmiana: null, stan: 'bez-porownania', podpis: PODPIS_POCZATKU_MIESIACA, objasnienie: null }
    if (P.bezDanych)
      return {
        wczesniej: null,
        zmiana: null,
        stan: 'brak-danych',
        podpis: P.poczatekDanych ? `brak danych sprzed ${dataPl(P.poczatekDanych)}` : 'brak danych do porównania',
        objasnienie: uwaga,
      }
    // „dane części kont dopiero od …” (pełne od tej daty), nie „niepełne od …”
    if (niepelne) return { wczesniej, zmiana: null, stan: 'niepelne', podpis: `${vs}: ${pozniejszyStart ? `dane części kont dopiero od ${dataPl(pozniejszyStart)}` : 'dane niepełne'}`, objasnienie: uwaga }
    const z = zmianaProcent(doZmiany.teraz, doZmiany.wczesniej)
    if (z === null) return { wczesniej, zmiana: null, stan: 'bez-bazy', podpis: `${vs}: wtedy 0`, objasnienie: czesciowe ? uwaga : null }
    return { wczesniej, zmiana: z, stan: 'zmiana', podpis: czesciowe ? `${vs}, ${opisBezKont(P.kontaBezDanych)}` : vs, objasnienie: czesciowe ? uwaga : null }
  }
  const a = r.razem
  const b = P.razem
  return {
    ustawienia: u,
    od: r.od,
    do: r.do,
    tryb,
    porownanieOd: P.od,
    porownanieDo: P.do,
    adresRaportu: adresRaportuKafli(r.od, r.do, tryb),
    poczatekMiesiaca,
    naglowek,
    objasnienie: !poczatekMiesiaca && (niepelne || czesciowe) ? uwaga : null,
    kafle: [
      { klucz: 'zamowienia', tytul: 'Zamówienia', wartosc: a.zamowien, inneWaluty: [], kg: 0, ...porownaj((m) => m.zamowien) },
      { klucz: 'przychod', tytul: 'Przychód brutto', wartosc: a.wartoscBrutto, inneWaluty: a.inneWaluty, kg: 0, ...porownaj((m) => m.wartoscBrutto) },
      { klucz: 'sztuki', tytul: 'Sprzedane sztuki', wartosc: a.sztuk, inneWaluty: [], kg: a.kg, ...porownaj((m) => m.sztuk) },
      { klucz: 'oferty', tytul: 'Aktywne oferty', wartosc: oferty, inneWaluty: [], kg: 0, wczesniej: null, zmiana: null, stan: 'bez-porownania', podpis: 'na aktywnych kontach kanałów', objasnienie: null },
    ],
  }
}

/**
 * Aktywne oferty (powiązane z produktem, zatwierdzone) na aktywnych kontach kanałów sprzedaży firmy. Bez ofert
 * zakończonych przez Kompletora przy stanie 0 (`endedByZeroStockAt`): zakończenie w kanale zostawia
 * `active = true` (powiązanie czeka na wznowienie, lib/kanaly/stan-zerowy-host.ts), a w kanale oferty wtedy nie ma.
 */
export async function aktywneOferty(db: PrismaClient): Promise<number> {
  const [konta, grupy] = await Promise.all([
    db.channelConfig.findMany({ where: { active: true, channel: { not: 'AI' } }, select: { channel: true, channelAccountId: true } }),
    db.channelOffer.groupBy({ by: ['channel', 'channelAccountId'], where: { active: true, needsApproval: false, endedByZeroStockAt: null }, _count: { _all: true } }),
  ])
  const aktywne = new Set(konta.map((k) => `${k.channel}:${k.channelAccountId}`))
  return grupy.reduce((s, g) => s + (aktywne.has(`${g.channel}:${g.channelAccountId}`) ? g._count._all : 0), 0)
}

/** Kafle Pulpitu dla ustawienia firmy (jedno wywołanie `porownanieSprzedazy` + liczba ofert). */
export async function kafleSprzedazy(db: PrismaClient, u: UstawieniaKafli, now = new Date()): Promise<KafleSprzedazy> {
  const { od, do: doDnia, poczatekMiesiaca } = zakresKafli(u.zakres, now)
  const tryb = trybKafli(u)
  const prev = zakresPorownania({ od, do: doDnia, tryb })!
  // grupowanie bez znaczenia dla sum (kafle czytają `razem`); miesiące = najmniej wierszy okresów
  const [r, oferty] = await Promise.all([
    porownanieSprzedazy(db, { od, do: doDnia, grupuj: 'miesiac', konto: null, produktow: 1, porownanie: { ...prev, tryb } }, now),
    aktywneOferty(db),
  ])
  return modelKafli(r, oferty, u, tryb, poczatekMiesiaca)
}

// Pamięć kafli w procesie. Klucz zaczyna się od id firmy, więc firmy nie widzą swoich liczb; klient bez firmy
// (narzędzie systemowe) omija pamięć. Trzymamy obietnicę, więc dwa równoczesne wejścia liczą raz; błąd nie zostaje.
const PAMIEC_TTL_MS = 90_000
const PAMIEC_MAKS = 1000
const pamiecKafli = new Map<string, { at: number; wynik: Promise<KafleSprzedazy> }>()

function firmaKlienta(db: PrismaClient): string | null {
  try {
    return organizationIdOf(db)
  } catch {
    return null
  }
}

/** Kasuje pamięć kafli firmy (zapis ustawienia; testy). */
export function wyczyscPamiecKafli(firma: string): void {
  for (const k of [...pamiecKafli.keys()]) if (k.startsWith(`${firma}|`)) pamiecKafli.delete(k)
}

/** Kafle Pulpitu dla ustawienia firmy z pamięci procesu (TTL 90 s, klucz: firma + ustawienie + dzień polski). */
export async function kafleSprzedazyFirmy(db: PrismaClient, now = new Date(), licz: typeof kafleSprzedazy = kafleSprzedazy): Promise<KafleSprzedazy> {
  const u = await ustawieniaKafli(db)
  const firma = firmaKlienta(db)
  if (!firma) return licz(db, u, now)
  const klucz = `${firma}|${u.zakres}|${u.odniesienie}|${toWarsaw(now).day}`
  const teraz = Date.now()
  const zapis = pamiecKafli.get(klucz)
  if (zapis && teraz - zapis.at < PAMIEC_TTL_MS) return zapis.wynik
  const wynik = licz(db, u, now)
  if (pamiecKafli.size >= PAMIEC_MAKS) pamiecKafli.delete(pamiecKafli.keys().next().value!)
  pamiecKafli.set(klucz, { at: teraz, wynik })
  // błąd liczenia nie zostaje w pamięci (następne wejście liczy od nowa)
  wynik.catch(() => {
    if (pamiecKafli.get(klucz)?.wynik === wynik) pamiecKafli.delete(klucz)
  })
  return wynik
}

/**
 * Kafle dla Pulpitu: tylko z uprawnieniem „Raporty sprzedaży i marża” (bez niego zero zapytań), błąd liczenia = null
 * (kafle znikają, reszta Pulpitu działa, błąd w logu serwera). Obietnica nigdy nie jest odrzucona, więc Pulpit zakłada
 * ją przed resztą danych i czeka na nią na końcu (liczenie równolegle).
 */
export function kafleDlaPulpitu(
  ctx: { db: PrismaClient; permissions: { has(p: string): boolean } },
  now: Date,
  licz: (db: PrismaClient, now: Date) => Promise<KafleSprzedazy> = kafleSprzedazyFirmy,
): Promise<KafleSprzedazy | null> {
  if (!ctx.permissions.has('raporty.sprzedaz')) return Promise.resolve(null)
  return licz(ctx.db, now).catch((e: unknown) => {
    console.error(`[pulpit] kafle sprzedaży: ${(e as Error).message}`)
    return null
  })
}

/** Ustawienie kafli firmy (odczyt `Organization.settings` przez klienta firmy, RLS). */
export async function ustawieniaKafli(db: PrismaClient): Promise<UstawieniaKafli> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  return czytajUstawieniaKafli(org?.settings)
}

/** Zapis ustawienia kafli (blokada wiersza firmy, AuditLog przy zmianie, reszta ustawień nietknięta). */
export async function zapiszUstawieniaKafli(db: PrismaClient, u: UstawieniaKafli, actorId: string): Promise<UstawieniaKafli> {
  const organizationId = organizationIdOf(db)
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`SELECT settings FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`
    if (!rows[0]) throw new Error('Brak firmy klienta (klient bez firmy?)')
    const settings = isObj(rows[0].settings) ? rows[0].settings : {}
    const before = czytajUstawieniaKafli(settings)
    if (isObj(settings[KAFLE_KLUCZ]) && before.zakres === u.zakres && before.odniesienie === u.odniesienie) return before
    const after: UstawieniaKafli = { zakres: u.zakres, odniesienie: u.odniesienie }
    await tx.organization.update({ where: { id: organizationId }, data: { settings: { ...settings, [KAFLE_KLUCZ]: after } as unknown as Prisma.InputJsonValue } })
    await tx.auditLog.create({
      data: { entity: 'Organization.kafleSprzedazy', entityId: organizationId, actorId, before: before as unknown as Prisma.InputJsonValue, after: after as unknown as Prisma.InputJsonValue },
    })
    return after
  }).finally(() => wyczyscPamiecKafli(organizationId))
}
