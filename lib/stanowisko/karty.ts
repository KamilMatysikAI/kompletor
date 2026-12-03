// Druk kart zamówień z rejestrem wydruków. Każda karta dostaje kolejny numer wydruku zamówienia
// (N+1 unieważnia kod N na stanowisku) i wiersz w OrderCardPrint z migawką pozycji. `naSucho` = konto kanału
// w cieniu (`statusMode = CIEN`). Woła to POST /api/wydruki/karty (formularz z kolejki pakowania).
// Konto w PRACY: wydruk zamówienia DO_REALIZACJI to T7 (ZBIERANIE), nowy wydruk zdejmuje „karta
// nieaktualna”. W cieniu wydruk nie zmienia statusu zamówienia; jedyny zapis to numer karty Kompletora (`cardNo`),
// nadawany przy pierwszym wydruku zamówieniu bez numeru liczbowego (także z listy zamówień i w cieniu).
// z listy zamówień (`informacyjne`) każde zaznaczone zamówienie dostaje stronę; bez karty do zbierania
// (wysłane, anulowane, bez towaru, bez numeru do kodu) — wydruk informacyjny: bez rejestru, kodu i zmiany statusu.
// Każdy wydruk ma wszystkie pozycje zamówienia: brakująca część stoi w tej samej tabeli z oznaczeniem „BRAK”, żeby
// magazyn mógł ją jeszcze poszukać na półce. Zamówienie z samymi brakami nie dostaje karty do zbierania (nie ma czego
// zebrać i nie zaczyna zbierania), tylko wydruk informacyjny z całą zawartością, także z kolejki pakowania.
import type { OrderStatus, PrismaClient } from '@prisma/client'
import { miniaturyDoWydruku } from '../produkty/zdjecia'
import { plikLogo } from '../firma/logo'
import { organizationIdOf } from '@/lib/db'
import { lockOrder, startPickingOnPrint } from '@/lib/rdzen/przejscia'
import { flagsOf, mergeFlags } from '@/lib/rdzen/rezerwacja'
import { advisoryLock, runTx, type Tx } from '@/lib/rdzen/stan'
import { kartyZamowien, sortujPoLokalizacji, type KartaInformacyjnaDane, type KartaZamowieniaDane, type PozycjaInformacyjna, type StronaKart } from '@/lib/wydruki'
import { STATUS_LABEL } from '@/lib/panel/format'
import { nazwyOsobFirmy } from '@/lib/panel/ustawienia-rezerwacji'
import { daneKlientaDoWydruku, type KlientNaWydruku } from '@/lib/klienci/wydruk'
import { nadajNumeryKart } from './numer-karty'
import { opcjeTekst, type OpcjaPozycjiWidok } from '@/lib/zamowienia/opcje-pozycji'
import { MAX_ZAMOWIEN, migawkaPozycji, takaSamaMigawka, wczytajZamowienia, zKomentarzemKlienta, type ZamowienieStanowiska } from './zamowienia'

type Db = PrismaClient

/** Błąd żądania kart z komunikatem dla człowieka i kodem HTTP. */
export class BladKart extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 422,
  ) {
    super(message)
  }
}

/** Karty nie dostaje zamówienie już wysłane, odebrane albo anulowane (sprawdza serwer, nie tylko lista). */
const BEZ_KARTY = new Set<OrderStatus>(['WYSLANE', 'ODEBRANE', 'ANULOWANE'])

/** Zamówienie pominięte w wydruku: same produkty bez stanu (np. e-book) albo po wysyłce/anulowane — nie ma czego zbierać. */
export interface PominietaKarta {
  orderId: string
  numer: string
}

export interface WydrukKarty {
  orderId: string
  kod: string
  printNo: number
  naSucho: boolean
  /** Ten wydruk rozpoczął zbieranie (T7, tylko konto w PRACY). */
  zbieranie: boolean
}

/** zamówienie wydrukowane informacyjnie (bez karty do zbierania) i powód po ludzku. */
export interface KartaInformacyjna extends PominietaKarta {
  powod: string
}

/**
 * Co zrobić z zamówieniami, które mają już wydrukowaną kartę (nie „na sucho”). Ponowny wydruk unieważnia kod karty,
 * która może już leżeć przy zebranym towarze, więc trasy HTTP przekazują decyzję z panelu, a bez niej „pytaj”:
 * odmowa z listą (PonownyWydrukKart) zamiast cichego drugiego numeru. „nowe” = tylko zamówienia bez karty,
 * „wszystkie” = kolejny numer także dla tych z kartą.
 */
export type DecyzjaPonownego = 'pytaj' | 'nowe' | 'wszystkie'

export const DECYZJE_PONOWNEGO: readonly Exclude<DecyzjaPonownego, 'pytaj'>[] = ['nowe', 'wszystkie']

/** Ostatni prawdziwy wydruk karty zamówienia (do pytania przed ponownym wydrukiem). */
export interface KartaJuzWydrukowana extends PominietaKarta {
  printNo: number
  printedAt: Date
  printedBy: string
}

const czas = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const LISTA_W_KOMUNIKACIE = 10

/** Odmowa wydruku bez decyzji: część zamówień ma już kartę. `juz` = ich ostatnie wydruki (w kolejności zaznaczenia). */
export class PonownyWydrukKart extends BladKart {
  constructor(
    readonly juz: KartaJuzWydrukowana[],
    readonly wszystkich: number,
  ) {
    const opis = juz.slice(0, LISTA_W_KOMUNIKACIE).map((k) => `${k.numer} (${czas.format(k.printedAt)})`).join(', ')
    const reszta = juz.length > LISTA_W_KOMUNIKACIE ? ` i ${juz.length - LISTA_W_KOMUNIKACIE} więcej` : ''
    super(
      `${juz.length === 1 ? '1 zaznaczone zamówienie ma' : `${juz.length} z ${wszystkich} zaznaczonych zamówień ma`} już wydrukowaną kartę: ${opis}${reszta}. Ponowny wydruk unieważni poprzednią kartę (jej kod przestanie działać na stanowisku), więc nic nie wydrukowano. Wróć do panelu, odśwież stronę (klawisz F5) i wydrukuj jeszcze raz: system zapyta, czy drukować tylko nowe, czy wszystkie.`,
      409,
    )
  }
}

/** Decyzja z pola formularza albo JSON-a; brak lub inna wartość = „pytaj”. */
export function decyzjaPonownego(v: unknown): DecyzjaPonownego {
  return v === 'nowe' || v === 'wszystkie' ? v : 'pytaj'
}

export interface OpcjeDrukuKart {
  /**
   * Zamówienia z wydrukowaną kartą: domyślnie „wszystkie” (wywołania w kodzie i testach). Trasy HTTP przekazują
   * decyzję z żądania, a bez niej „pytaj” (lib/druk/panel.ts, app/api/wydruki/karty/route.ts).
   */
  ponowne?: DecyzjaPonownego
  /**
   * true (lista zamówień, karta zamówienia) = każde zaznaczone zamówienie dostaje stronę: karta do zbierania
   * albo wydruk informacyjny (wysłane, anulowane, bez towaru do zebrania, bez numeru do kodu karty). false (kolejka
   * pakowania, domyślnie) = wysłane, anulowane, same produkty bez stanu i puste pominięte (same takie = 422), a
   * zamówienie z samymi brakami dostaje wydruk informacyjny „brakuje całego towaru”.
   */
  informacyjne?: boolean
}

const lista = (z: readonly { numer: string }[]) => z.map((x) => x.numer).join(', ')
const POWOD_SAME_BRAKI = 'brakuje całego towaru'

/** Wiersz wydruku: pozycja do zebrania albo jej brakująca część (`brak`), z półką, na której trzeba szukać. */
export interface PozycjaWydruku {
  klucz: string
  productId: string | null
  nazwa: string
  dopisek: string | null
  /** wybory klienta przy produkcie w sklepie (mielenie kawy, pojemność); brak = pole pominięte. */
  opcje?: OpcjaPozycjiWidok[]
  sku: string | null
  lokalizacja: string | null
  ilosc: number
  jednostka: 'szt' | 'g'
  brak: boolean
}

type ZrodloWiersza = Pick<PozycjaWydruku, 'klucz' | 'nazwa' | 'dopisek' | 'opcje' | 'sku' | 'ilosc' | 'jednostka'> & { productId?: string | null; lokalizacja?: string | null }

/** linia „Wariant” na wydruku: dopisek (np. „z zestawu …”) i wybory klienta („Mielenie kawy: drobno”). */
export function wariantWydruku(p: Pick<PozycjaWydruku, 'dopisek' | 'opcje'>): string | null {
  return [p.dopisek, opcjeTekst(p.opcje)].filter(Boolean).join(' · ') || null
}

const wierszWydruku = (p: ZrodloWiersza, brak: boolean): PozycjaWydruku => ({
  klucz: p.klucz,
  productId: p.productId ?? null,
  nazwa: p.nazwa,
  dopisek: p.dopisek,
  ...(p.opcje?.length ? { opcje: p.opcje } : {}),
  sku: p.sku,
  lokalizacja: p.lokalizacja ?? null,
  ilosc: p.ilosc,
  jednostka: p.jednostka,
  brak,
})

/**
 * Wszystkie pozycje zamówienia do wydruku: do zebrania i brakujące w jednej liście, po lokalizacji jak reszta karty.
 * Brakująca część pozycji stoi tuż pod zbieraną częścią tej samej pozycji (ta sama półka, sortowanie stabilne).
 */
export function pozycjeWydruku(z: Pick<ZamowienieStanowiska, 'pozycje' | 'brakujace'>): PozycjaWydruku[] {
  const braki = z.brakujace.map((b) => wierszWydruku(b, true))
  const uzyte = new Set<PozycjaWydruku>()
  const out: PozycjaWydruku[] = []
  for (const p of z.pozycje) {
    out.push(wierszWydruku(p, false))
    for (const b of braki) {
      if (b.klucz !== p.klucz || uzyte.has(b)) continue
      uzyte.add(b)
      out.push({ ...b, lokalizacja: b.lokalizacja ?? p.lokalizacja })
    }
  }
  for (const b of braki) if (!uzyte.has(b)) out.push(b)
  return sortujPoLokalizacji(out)
}

/** Powód wydruku informacyjnego po ludzku; null = zamówienie dostaje kartę do zbierania. */
export function powodInformacyjny(z: ZamowienieStanowiska): string | null {
  if (z.status === 'WYSLANE') return 'zamówienie wysłane'
  if (z.status === 'ODEBRANE') return 'zamówienie odebrane'
  if (z.status === 'ANULOWANE') return 'zamówienie anulowane'
  if (z.tylkoBezStanu) return 'same produkty bez wysyłki (np. e-book)'
  if (z.pozycje.length === 0) return z.brakujace.length ? POWOD_SAME_BRAKI : 'zamówienie bez pozycji do zebrania'
  if (!z.numerKarty || !z.kodZamowienia) return 'zamówienie nie ma jeszcze numeru do kodu karty'
  return null
}

/**
 * PDF z kartami zamówień `ids` (kolejność jak w `ids`). Zapis rejestru i PDF są spójne: najpierw rejestr
 * w transakcji, potem PDF z tymi numerami; błąd rysowania PDF = żądanie ponownie (kolejny numer), stara karta
 * staje się nieaktualna — po bezpiecznej stronie. Zamówienia z samymi produktami bez stanu (e-book) oraz wysłane,
 * odebrane i anulowane są pomijane (`pominiete`), a gdy w żądaniu są tylko takie — 422.
 * z `opcje.informacyjne` nic nie jest pomijane — takie zamówienia (i bez numeru do kodu karty) dostają
 * wydruk informacyjny (`informacyjne`): bez wiersza w rejestrze, bez kodu i bez zmiany statusu (zamówienie z towarem
 * do zebrania bez numeru liczbowego dostaje wcześniej numer karty Kompletora, także przy wydruku z listy).
 */
export async function drukujKarty(
  db: Db,
  ids: string[],
  kto: { userId: string; nazwa: string },
  now = new Date(),
  opcje: OpcjeDrukuKart = {},
): Promise<{ pdf: Buffer; wydruki: WydrukKarty[]; pominiete: PominietaKarta[]; informacyjne: KartaInformacyjna[]; juzWydrukowane: KartaJuzWydrukowana[] }> {
  const org = organizationIdOf(db)
  const ponowne = opcje.ponowne ?? 'wszystkie'
  if (!ids.length) throw new BladKart('Nie zaznaczono żadnego zamówienia. Wróć do listy, zaznacz zamówienia i wydrukuj ponownie.', 400)
  if (ids.length > MAX_ZAMOWIEN) throw new BladKart(`Jednym wydrukiem można objąć najwyżej ${MAX_ZAMOWIEN} zamówień. Zaznacz mniej i wydrukuj w kilku częściach.`, 400)
  let wszystkie = await wczytajZamowienia(db, ids)
  // zamówienie z towarem do zebrania bez numeru liczbowego z kanału i bez BL (Empik „…-A”, UUID Allegro po
  // rezygnacji z BL) dostaje numer karty Kompletora przed wydrukiem; nadany raz, potem kod karty się nie zmienia
  const doNumeru = wszystkie.filter((z) => !z.numerKarty && !z.tylkoBezStanu && z.pozycje.length > 0 && !BEZ_KARTY.has(z.status))
  // ponowny odczyt zawsze po próbie nadania: równoległy wydruk mógł nadać numer pierwszy (to wywołanie nada wtedy 0)
  if (doNumeru.length) {
    await nadajNumeryKart(db, doNumeru.map((z) => z.id))
    wszystkie = await wczytajZamowienia(db, ids)
  }
  if (wszystkie.length !== ids.length) {
    throw new BladKart('Części zaznaczonych zamówień nie ma już na liście (np. zostały połączone albo usunięte). Odśwież listę i wydrukuj ponownie.', 404)
  }
  const podzial = podzielZamowienia(wszystkie, !!opcje.informacyjne)
  let zam = podzial.zam
  const { pominiete, informacyjne } = podzial
  if (!opcje.informacyjne) {
    if (!zam.length && !informacyjne.length) {
      throw new BladKart(
        `Żadne z zaznaczonych zamówień nie ma towaru do zebrania (są wysłane, odebrane, anulowane albo mają same produkty bez wysyłki), więc nie ma czego drukować jako karty: ${lista(pominiete)}. Takie zamówienia wydrukujesz z listy zamówień: dostaną wydruk informacyjny.`,
        422,
      )
    }
    const bezNumeru = zam.filter((z) => !z.numerKarty || !z.kodZamowienia)
    if (bezNumeru.length) {
      throw new BladKart(
        `Zamówienia ${lista(bezNumeru)} nie mają jeszcze numeru, z którego powstaje kod karty. Numer zwykle pojawia się po kolejnym pobraniu zamówień z kanału: spróbuj za kilka minut. Wydruk informacyjny (bez kodu) zrobisz od razu z listy zamówień.`,
        422,
      )
    }
  }
  const powtorzone = zam.filter((z, i) => zam.findIndex((x) => x.kodZamowienia === z.kodZamowienia) !== i)
  if (powtorzone.length) {
    throw new BladKart(
      `Dwa zaznaczone zamówienia dostałyby ten sam kod karty (${powtorzone.map((z) => z.kodZamowienia).join(', ')}). Wydrukuj je osobno albo zmień nazwę jednego z kont kanału w ustawieniach kanałów.`,
      409,
    )
  }

  let juzWydrukowane: KartaJuzWydrukowana[] = []
  const wydruki = !zam.length ? [] : await runTx(db, async (tx) => {
    const out: WydrukKarty[] = []
    // kolejność blokad stała (po kodzie) — dwa równoległe wydruki tych samych kart nie zakleszczą się
    const poKodzie = [...zam].sort((a, b) => (a.kodZamowienia! < b.kodZamowienia! ? -1 : 1))
    for (const z of poKodzie) await advisoryLock(tx, `karta:${org}:${z.kodZamowienia}`)
    // pod blokadą kart: równoległe „pytaj” tych samych zamówień nie wydrukuje drugiej karty bez decyzji
    if (ponowne !== 'wszystkie') {
      juzWydrukowane = await ostatnieWydruki(tx, zam)
      if (juzWydrukowane.length && ponowne === 'pytaj') throw new PonownyWydrukKart(juzWydrukowane, zam.length + informacyjne.length)
      const maKarte = new Set(juzWydrukowane.map((k) => k.orderId))
      zam = zam.filter((z) => !maKarte.has(z.id))
      if (!zam.length && !informacyjne.length) {
        throw new BladKart(
          `Wszystkie zaznaczone zamówienia mają już wydrukowaną kartę, więc nic nie wydrukowano: ${lista(juzWydrukowane)}. Jeśli karta zginęła, wydrukuj ją ponownie i wybierz „Drukuj wszystkie”.`,
          409,
        )
      }
    }
    for (const z of zam) {
      const kod = z.kodZamowienia!
      const cudza = await tx.orderCardPrint.findFirst({ where: { orderCode: kod, orderId: { not: z.id } }, select: { id: true } })
      if (cudza) {
        throw new BladKart(
          `Kod karty ${kod} ma już inne zamówienie (pewnie dwa konta kanału mają ten sam skrót nazwy). Zmień nazwę jednego z kont w ustawieniach kanałów i wydrukuj ponownie.`,
          409,
        )
      }
      const ostatni = await tx.orderCardPrint.findFirst({ where: { orderId: z.id }, orderBy: { printNo: 'desc' }, select: { printNo: true } })
      const printNo = (ostatni?.printNo ?? 0) + 1
      const naSucho = z.tryb === 'CIEN'
      await tx.orderCardPrint.create({
        data: { orderId: z.id, orderCode: kod, printNo, printedAt: now, printedBy: kto.userId, dryRun: naSucho, lines: z.migawka as unknown as object },
      })
      const zbieranie = naSucho ? false : await poWydrukuPraca(tx, z, printNo, kto.userId, now)
      out.push({ orderId: z.id, kod: `${kod}/${printNo}`, printNo, naSucho, zbieranie })
    }
    return out
  })

  const nr = new Map(wydruki.map((w) => [w.orderId, w]))
  const powody = new Map(informacyjne.map((i) => [i.orderId, i.powod]))
  // kolejność stron = kolejność zaznaczenia (karty do zbierania i wydruki informacyjne przemieszane)
  // komentarz klienta (sam tekst uwag) na kartę wg uprawnień drukującego; ślad PAKOWANIE z miejscem KARTA
  const drukowane = await zKomentarzemKlienta(db, wszystkie.filter((z) => nr.has(z.id) || powody.has(z.id)), { actorId: kto.userId, miejsce: 'KARTA' })
  // odbiorca wg uprawnień osoby zlecającej wydruk (pełny adres z `klienci.dane`, inaczej skrót); ślad WYDRUK
  const klienci = await daneKlientaDoWydruku(db, drukowane.map((z) => z.id), kto.userId)
  // miniatury zdjęć produktów (JPEG 96 px, przygotowane przy wgraniu); brak pliku = ramka „brak”
  const miniatury = zam.length
    ? await miniaturyDoWydruku(db, [...new Set(zam.flatMap((z) => pozycjeWydruku(z).map((x) => x.productId).filter((x): x is string => !!x)))]).catch(() => new Map<string, Buffer>())
    : new Map<string, Buffer>()
  // logo firmy (wersja do wydruku); brak albo błąd odczytu = karta bez logo
  const logo = (await plikLogo(db, 'druk').catch(() => null))?.bytes ?? null
  const pdf = await kartyZamowien(
    drukowane.map((z): StronaKart => {
      const powod = powody.get(z.id)
      return powod
        ? { ...daneInformacyjne(z, powod, kto.nazwa, now, klienci.get(z.id) ?? null), logo }
        : { ...daneKarty(z, nr.get(z.id)!, kto.nazwa, now, klienci.get(z.id) ?? null, miniatury), logo }
    }),
    { pominiete: pominiete.map((p) => p.numer) },
  )
  return { pdf, wydruki, pominiete, informacyjne, juzWydrukowane }
}

/** wydruk informacyjny — wszystkie pozycje zamówienia; czego nie ma do zebrania, ma oznaczenie (brak z półką). */
export function daneInformacyjne(z: ZamowienieStanowiska, powod: string, drukujacy: string, now: Date, klient: KlientNaWydruku | null): KartaInformacyjnaDane {
  const pozycje: PozycjaInformacyjna[] = [
    ...pozycjeWydruku(z).map((p) => ({
      nazwa: p.nazwa,
      wariant: wariantWydruku(p),
      sku: p.sku,
      lokalizacja: p.lokalizacja,
      ilosc: p.ilosc,
      jednostka: p.jednostka,
      oznaczenie: p.brak ? ('brak' as const) : null,
    })),
    ...z.pozycjeBezStanu.map((p) => ({ nazwa: p.nazwa, wariant: wariantWydruku(p), sku: p.sku, ilosc: p.ilosc, jednostka: p.jednostka, oznaczenie: 'bez stanu' as const })),
  ]
  return {
    informacyjna: true,
    powod,
    // numer jak w panelu; bez numeru do kodu karty to przedrostek kanału i identyfikator z kanału
    numer: z.numer,
    kanal: z.kanal,
    status: STATUS_LABEL[z.status],
    dataZamowienia: z.dataZamowienia,
    przewoznik: z.przewoznik,
    metodaDostawy: z.metodaDostawy,
    wydrukowano: now,
    drukujacy,
    odbiorca: klient?.skrot ?? null,
    adresOdbiorcy: klient?.adres ?? null,
    uwagiKlienta: z.komentarzKlienta,
    pozycje,
  }
}

/** Uwagi magazynu na karcie: lista braków „NIE PAKOWAĆ” (te same pozycje stoją też w tabeli z oznaczeniem BRAK). */
export function uwagiKarty(z: ZamowienieStanowiska): string | null {
  const braki = z.brakujace.map((b) => `${b.nazwa}${wariantWydruku(b) ? ` (${wariantWydruku(b)})` : ''}: ${b.ilosc}${b.jednostka === 'g' ? ' g' : ' szt.'}`)
  const tekst = braki.length ? `BRAK, NIE PAKOWAĆ: ${braki.join('; ')}` : null
  return [tekst, z.uwagiBiura].filter(Boolean).join('\n') || null
}

/**
 * Konto w PRACY, w transakcji wydruku: flaga „karta nieaktualna” wg stanu pozycji pod blokadą zamówienia (zdjęta, chyba
 * że edycja z kanału weszła między odczytem do PDF-u a blokadą) i T7. Zamówienia blokowane po kartach, więc kolejność stała.
 */
async function poWydrukuPraca(tx: Tx, z: ZamowienieStanowiska, printNo: number, actorId: string, now: Date): Promise<boolean> {
  const o = await lockOrder(tx, z.id)
  const lines = await tx.orderLine.findMany({ where: { orderId: z.id }, select: { id: true, productId: true, qty: true, qtyRejected: true, removed: true } })
  // tylko pozycje z kanału: brak (`b`) nie jest edycją i karta wydrukowana z brakiem jest aktualna
  const nieaktualna = !takaSamaMigawka(z.migawka.map(({ b: _b, ...m }) => m), migawkaPozycji(lines))
  if (!!flagsOf(o).kartaNieaktualna !== nieaktualna) await tx.order.update({ where: { id: o.id }, data: { flags: mergeFlags(o, { kartaNieaktualna: nieaktualna || undefined }) } })
  return o.status === 'DO_REALIZACJI' ? startPickingOnPrint(tx, o.id, { now, actorId, printNo }) : false
}

function daneKarty(z: ZamowienieStanowiska, w: WydrukKarty, drukujacy: string, now: Date, klient: KlientNaWydruku | null, miniatury: Map<string, Buffer> = new Map()): KartaZamowieniaDane {
  return {
    zamowienie: z.numerKarty!,
    // nagłówek karty: numer z kanału jak na ekranie i w panelu; kod kreskowy z `zamowienie`
    numerTekst: z.numer,
    kanal: z.kanal,
    dataZamowienia: z.dataZamowienia,
    przewoznik: z.przewoznik,
    metodaDostawy: z.metodaDostawy,
    naSucho: w.naSucho,
    numerWydruku: w.printNo,
    wydrukowano: now,
    drukujacy,
    odbiorca: klient?.skrot ?? null,
    adresOdbiorcy: klient?.adres ?? null,
    uwagiMagazynu: uwagiKarty(z),
    uwagiKlienta: z.komentarzKlienta,
    // wszystkie pozycje: do zebrania i brakujące (z oznaczeniem), po lokalizacji
    pozycje: pozycjeWydruku(z).map((p) => ({
      lokalizacja: p.lokalizacja,
      nazwa: p.nazwa,
      wariant: wariantWydruku(p),
      sku: p.sku,
      ilosc: p.ilosc,
      jednostka: p.jednostka,
      miniatura: p.productId ? (miniatury.get(p.productId) ?? null) : null,
      ...(p.brak ? { brak: true } : {}),
    })),
  }
}

/**
 * Podział zaznaczonych zamówień: karta do zbierania (`zam`), pominięte (kolejka pakowania: wysłane, anulowane, bez
 * towaru) i wydruk informacyjny. Bez rzucania błędów, żeby to samo liczyło pytanie przed wydrukiem.
 */
function podzielZamowienia(wszystkie: ZamowienieStanowiska[], informacyjneZListy: boolean) {
  const zam: ZamowienieStanowiska[] = []
  const pominiete: PominietaKarta[] = []
  const informacyjne: KartaInformacyjna[] = []
  if (informacyjneZListy) {
    for (const z of wszystkie) {
      const powod = powodInformacyjny(z)
      if (powod) informacyjne.push({ orderId: z.id, numer: z.numer, powod })
      else zam.push(z)
    }
    return { zam, pominiete, informacyjne }
  }
  // bez pozycji do zebrania (e-book, puste): karta byłaby pusta. Same braki: wydruk informacyjny z całą zawartością,
  // żeby magazyn mógł sprawdzić półkę (bez karty, bo zbierania nie ma od czego zacząć).
  const pomin = (z: ZamowienieStanowiska) => z.tylkoBezStanu || BEZ_KARTY.has(z.status) || (z.pozycje.length === 0 && z.brakujace.length === 0)
  for (const z of wszystkie) {
    if (pomin(z)) pominiete.push({ orderId: z.id, numer: z.numer })
    else if (z.pozycje.length === 0) informacyjne.push({ orderId: z.id, numer: z.numer, powod: POWOD_SAME_BRAKI })
    else zam.push(z)
  }
  return { zam, pominiete, informacyjne }
}

/** Ostatni prawdziwy wydruk (bez „na sucho”) każdego z zamówień `zam`, w kolejności `zam`; bez wydruku = brak w liście. */
async function ostatnieWydruki(q: Pick<Tx, 'orderCardPrint'>, zam: Pick<ZamowienieStanowiska, 'id' | 'numer'>[]): Promise<KartaJuzWydrukowana[]> {
  if (!zam.length) return []
  const rows = await q.orderCardPrint.findMany({
    where: { orderId: { in: zam.map((z) => z.id) }, dryRun: false },
    orderBy: [{ printNo: 'desc' }],
    select: { orderId: true, printNo: true, printedAt: true, printedBy: true },
  })
  const ostatni = new Map<string, (typeof rows)[number]>()
  for (const r of rows) if (!ostatni.has(r.orderId)) ostatni.set(r.orderId, r)
  return zam.flatMap((z) => {
    const r = ostatni.get(z.id)
    return r ? [{ orderId: z.id, numer: z.numer, printNo: r.printNo, printedAt: r.printedAt, printedBy: r.printedBy }] : []
  })
}

/** Dane do pytania w panelu przed wydrukiem kart. */
export interface StanKartDoWydruku {
  /** Zamówienia z wydrukowaną kartą (ostatni wydruk; `kto` = nazwa osoby z firmy, null = nieznana). */
  juz: (KartaJuzWydrukowana & { kto: string | null })[]
  /** Ile zamówień wydrukuje „Drukuj tylko nowe” (karty bez wcześniejszego wydruku + wydruki informacyjne). */
  nowe: number
  /** Ile zamówień wydrukuje „Drukuj wszystkie”. */
  wszystkie: number
}

/**
 * Które z zaznaczonych zamówień mają już wydrukowaną kartę (przed kliknięciem „Drukuj karty”). Najpierw jedno tanie
 * zapytanie o wydruki; dopiero gdy któreś je ma, pełny odczyt zamówień, żeby policzyć tak samo jak wydruk (np. wysłane
 * z listy zamówień dostaje wydruk informacyjny, a nie ponowną kartę). Nieznane id są pomijane (wydruk zgłosi błąd).
 */
export async function kartyJuzWydrukowane(db: Db, ids: string[], opcje: { informacyjne?: boolean } = {}): Promise<StanKartDoWydruku> {
  organizationIdOf(db)
  const unikalne = [...new Set(ids)].slice(0, MAX_ZAMOWIEN)
  const jakiekolwiek = unikalne.length ? await db.orderCardPrint.findFirst({ where: { orderId: { in: unikalne }, dryRun: false }, select: { id: true } }) : null
  // bez wydruków nie ma pytania (liczby nie są wtedy pokazywane), więc bez pełnego odczytu zamówień
  if (!jakiekolwiek) return { juz: [], nowe: unikalne.length, wszystkie: unikalne.length }
  const podzial = podzielZamowienia(await wczytajZamowienia(db, unikalne), !!opcje.informacyjne)
  const juz = await ostatnieWydruki(db, podzial.zam)
  const nazwy = juz.length ? await nazwyOsobFirmy(db, [...new Set(juz.map((k) => k.printedBy))]) : new Map<string, string>()
  const wszystkie = podzial.zam.length + podzial.informacyjne.length
  return { juz: juz.map((k) => ({ ...k, kto: nazwy.get(k.printedBy) ?? null })), nowe: wszystkie - juz.length, wszystkie }
}
