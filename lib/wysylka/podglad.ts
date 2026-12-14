// Podgląd przesyłki zamówienia (także Wysyłam z Allegro): liczy parametry i zapisuje je w PreparedShipment.
// Bez sieci i bez klucza (działa, zanim dojdzie autoryzacja przesyłek Allegro), bez instancji adaptera, bez
// zmian w zamówieniu, rezerwacjach i stanie. Nic nie zostaje nadane. Klient bazy firmy z sesji (RLS). Danych odbiorcy tu
// nie ma: Order ich nie trzyma, a wiersz zawiera tylko parametry przesyłki. Wyjątek: gdy moduł wymaga punktu
// odbioru, kod punktu przychodzi z zapisanych danych klienta (`punktOdbioruZBazy`) i żyje tylko w pamięci liczenia.
import { Prisma, type Carrier, type OrderStatus, type PrismaClient } from '@prisma/client'
import { ALLEGRO_WYSYLAM_KEY, DEFAULT_SHIPPING_ADAPTER } from '@/lib/adaptery'
import type { PowodNiepewnejKwoty, PreparedParcel, RecipientAddress, ShipmentProblem } from '@/lib/adaptery/kontrakt'
import { organizationIdOf } from '@/lib/db'
import { dlugosciOdbiorcyZBazy, krajDostawyZBazy, punktOdbioruZBazy } from '@/lib/klienci/wejscia'
import { CARRIER_LABEL } from '@/lib/panel/format'
import { dlugosciOdbiorcy, limityDlaMetody, ostrzezeniaLimitowPol, parsujLimityPol } from './allegro-pola'
import { GABARYTY, gabarytyDla, isGabaryt, ocenaGabarytu, type Gabaryt } from '@/lib/stanowisko/gabaryty'
import { wczytajZamowienia, type ZamowienieStanowiska } from '@/lib/stanowisko/zamowienia'
import { POWOD_BRAK_REGULY, regulaDlaZamowienia } from '@/lib/rdzen/przewoznicy'
import { LICZENIE_PRZESYLKI, maLiczeniePrzesylki, type KluczPrzesylki } from './moduly'
import { kwotyPobraniaRodziny } from './pobranie-paczek'
import { POWOD_KWOTY, wagaZeSkladu } from './przesylka'
import { konfiguracjaZKontem } from './ustawienia-konta'
import { KOD_PROBLEMU_TELEFONU, problemTelefonu } from './telefon'
import { DPD_PICKUP } from './dpd'
import { czyPunktShipx } from './inpost'
import { problemKraju } from './kraj'
import { problemUbezpieczeniaPobrania } from './zlecenie'
import { obiekt } from '../pomocniki/json'
import { profilePaczki } from './profile-paczki-baza'
import { darmoweUbezpieczenie } from './ubezpieczenie'
import { gabarytProfilu, poprawnaRecznaPaczka, profilDlaModulu, recznaDlaModulu, type ProfilPaczki, type RecznaPaczka } from './profil-paczki'
import { tekstWagiPonownej } from '../zamowienia/ponowna-wysylka-widok'

type Db = PrismaClient

/** Błąd akcji z komunikatem dla użytkownika panelu. */
export class BladPrzesylki extends Error {}

/** podgląd bez danych klienta w bazie nie wie, czy punkt jest; nadanie czyta go z danych klienta. */
export const PUNKT_PRZY_NADANIU = 'Punkt odbioru zostanie sprawdzony przy tworzeniu przesyłki (dane klienta nie są jeszcze zapisane w Kompletorze).'
/** dane klienta są, ale podgląd ich nie przeczyta; tekst mówi prawdę, bez żadnych danych klienta. */
export const PUNKT_DANE_USUNIETE = 'Punkt odbioru zostanie sprawdzony przy tworzeniu przesyłki (dane klienta usunięto po okresie przechowywania).'
export const PUNKT_DANE_NIEODCZYTANE = 'Punkt odbioru zostanie sprawdzony przy tworzeniu przesyłki (danych klienta nie udało się teraz odczytać).'
const TEKST_PUNKTU = { BRAK: PUNKT_PRZY_NADANIU, USUNIETE: PUNKT_DANE_USUNIETE, NIEODCZYTANE: PUNKT_DANE_NIEODCZYTANE } as const
const jestBrakPunktu = (p: ShipmentProblem) => p.kod === 'punkt' && p.poziom === 'BLAD'

export type WynikPrzygotowania = { wynik: 'przygotowane'; orderId: string; packageNo: number; parcel: PreparedParcel; wartoscZamowienia?: number; wagaRzeczywistaKg?: number } | { wynik: 'nie_dotyczy'; powod: string }

// Przy pakowaniu braki zmniejszają pobranie (lib/rdzen/rozchod.ts), więc przy nich totalGross nie jest kwotą do pobrania.
const BRAKI_ZMIENIAJACE_KWOTE = ['OPEN', 'SHIP_LATER', 'REFUND_PENDING', 'COD_REDUCED'] as const

interface DaneOceny {
  status: OrderStatus
  carrier: Carrier | null
  tylkoBezStanu: boolean
  liczbaPozycji: number
  /** Ponowna wysyłka zwróconej paczki (zamówienie bez pozycji, `ZamowienieStanowiska.ponownaWysylka`): przesyłka powstaje. */
  ponownaWysylka?: string | null
}

/** Dlaczego zamówienie nie ma przesyłki; null = dotyczy. */
export function powodNieDotyczy(z: DaneOceny): string | null {
  if (z.status === 'ANULOWANE') return 'Zamówienie anulowane.'
  if (z.carrier === 'BEZ_WYSYLKI' || z.tylkoBezStanu) return 'Zamówienie bez wysyłki (sama usługa, np. e-book).'
  if (z.carrier === 'OSOBISTY') return 'Odbiór osobisty: przesyłka nie powstaje.'
  if (!z.carrier || z.carrier === 'BRAK') return 'Przewoźnik nieustalony: najpierw wyjaśnij metodę dostawy.'
  if (z.liczbaPozycji === 0 && !z.ponownaWysylka) return 'Zamówienie nie ma pozycji do wysłania.'
  return null
}

/**
 * „Dośle później” i odrzucenie przy akceptacji nie zmieniają totalGross (lib/rdzen/brakuje.ts), a brak idzie w CANCELLED.
 * zamówienie w kilku paczkach z kwotą paczki wyliczoną z pozycji (`kwotyPobraniaRodziny`) nie jest już
 * niepewne z powodu podziału; przeniesione sztuki są wtedy rozliczone w paczkach, więc nie liczą się jako odrzucone.
 */
function powodKwoty(podzielone: boolean, kwotaPaczki: boolean, odrzucone: boolean, braki: string[]): PowodNiepewnejKwoty | null {
  if (podzielone && !kwotaPaczki) return 'PODZIAL'
  if (odrzucone && !kwotaPaczki) return 'ODRZUCONE'
  if (braki.some((s) => s === 'OPEN' || s === 'SHIP_LATER')) return 'BRAKI'
  return braki.length > 0 ? 'BRAKI_SPAKOWANE' : null
}

const daneOceny = (z: ZamowienieStanowiska): DaneOceny => ({ status: z.status, carrier: z.carrier, tylkoBezStanu: z.tylkoBezStanu, liczbaPozycji: z.pozycje.length, ponownaWysylka: z.ponownaWysylka })


/**
 * Powód „nie dotyczy”, gdy reguła nie ma modułu liczącego przesyłkę: moduł spoza listy liczenia jest
 * nazwany kluczem, a brak modułu nie podsuwa Base Courier firmie, która go nie ma i nie chce.
 */
function powodBezModulu(carrier: Carrier | null, adapterKey: string | null): string {
  if (adapterKey) return `Moduł wysyłki „${adapterKey}” nie liczy jeszcze przesyłek dla tego przewoźnika.`
  if (carrier === 'ALLEGRO') return 'Firma nie ma modułu Wysyłam z Allegro dla tego przewoźnika.'
  return 'Firma nie ma modułu wysyłki dla tego przewoźnika: ustaw moduł w regule przewoźnika.'
}

export type RegulaPrzesylki = { adapterKey: KluczPrzesylki; config: Record<string, unknown>; powod: null } | { powod: string }

/**
 * Reguła, która pasuje do metody dostawy zamówienia (to samo dopasowanie co przy przyjęciu); adapter z reguły albo
 * domyślny dla modułu. Inny przewoźnik w regule niż w zamówieniu = reguły zmieniły się od przyjęcia: bez zgadywania.
 * Adapter bez wpisu w LICZENIE_PRZESYLKI (lib/wysylka/moduly.ts) = podgląd nie dotyczy.
 */
export async function regulaPrzesylki(db: Db, z: Pick<ZamowienieStanowiska, 'channel' | 'carrier' | 'metodaDostawy' | 'shippingModule' | 'przewoznikRecznie'>): Promise<RegulaPrzesylki> {
  const rules = await db.carrierRule.findMany({ orderBy: { priority: 'asc' }, select: { priority: true, channel: true, pattern: true, carrier: true, shippingModule: true, adapterKey: true, config: true } })
  // ten sam wybór reguły co nadanie (przewoźnik wybrany wprost, np. zamówienie ręczne, też dostaje regułę)
  const w = regulaDlaZamowienia(rules, z)
  if (w.powod && w.powod !== POWOD_BRAK_REGULY) return { powod: w.powod }
  const r = w.regula
  const adapterKey = r ? (r.adapterKey ?? DEFAULT_SHIPPING_ADAPTER[r.shippingModule]) : null
  if (!r || !maLiczeniePrzesylki(adapterKey)) return { powod: powodBezModulu(z.carrier, r ? adapterKey : null) }
  // Wysyłam z Allegro nada tylko zamówienie z Allegro (przesyłka idzie do formularza zakupu)
  if (adapterKey === ALLEGRO_WYSYLAM_KEY && z.channel !== 'ALLEGRO') return { powod: 'Wysyłam z Allegro działa tylko dla zamówień z Allegro: popraw regułę przewoźnika.' }
  // wymiary, waga i kod kuriera z ustawień konta przewoźnika (ekran Konta przewoźników), inaczej z reguły
  const org = await db.organization.findUnique({ where: { id: organizationIdOf(db) }, select: { settings: true } })
  return { adapterKey, config: konfiguracjaZKontem(org?.settings, adapterKey, obiekt(r.config)), powod: null }
}

/**
 * Gabaryt z argumentu, inaczej z ostatniego ćwiczenia pakowania, inaczej podpowiedź (wymiary albo liczba rzeczy).
 * sztuka większa niż największa skrytka = brak podpowiedzi; liczymy na największym gabarycie
 * przewoźnika, ale z ostrzeżeniem w `zaDuze` (problem BLAD w podglądzie), nie po cichu „C”.
 */
async function wybierzGabaryt(db: Db, z: ZamowienieStanowiska, gabaryt: string | null | undefined): Promise<{ gabaryt: Gabaryt; zPodpowiedzi: boolean; zaDuze?: string }> {
  const dozwolone = gabarytyDla(z.carrier)
  if (gabaryt) {
    if (!isGabaryt(gabaryt) || !dozwolone.includes(gabaryt)) throw new BladPrzesylki(`Ten gabaryt nie pasuje do przewoźnika: ${z.przewoznik}.`)
    return { gabaryt, zPodpowiedzi: false }
  }
  const drill = await db.packDrill.findFirst({ where: { orderId: z.id, parcelSize: { not: null } }, orderBy: { startedAt: 'desc' }, select: { parcelSize: true } })
  if (isGabaryt(drill?.parcelSize) && dozwolone.includes(drill.parcelSize)) return { gabaryt: drill.parcelSize, zPodpowiedzi: false }
  const ocena = ocenaGabarytu(z.carrier, z.pozycje)
  if (ocena.gabaryt) return { gabaryt: ocena.gabaryt, zPodpowiedzi: true }
  return { gabaryt: dozwolone[dozwolone.length - 1]!, zPodpowiedzi: true, zaDuze: ocena.ostrzezenie ?? 'Produkt nie mieści się w największej skrytce.' }
}

/**
 * Przygotowuje przesyłkę zamówienia: nadpisuje wiersz PreparedShipment tego zamówienia i paczki (idempotentne).
 * „Nie dotyczy” usuwa wcześniejszy podgląd: zamówienie mogło zmienić przewoźnika, a stary wynik by kłamał.
 */
export async function prepareForOrder(
  db: Db,
  orderId: string,
  gabaryt?: string | null,
  /** `odbiorca`: odbiorca nadania, tylko w pamięci, do ostrzeżeń o długości pól; brak = podgląd czyta bazę. */
  opcje: { punktOdbioru?: string | null; odbiorca?: RecipientAddress | null; recznaPaczka?: RecznaPaczka } = {},
): Promise<WynikPrzygotowania> {
  const organizationId = organizationIdOf(db)
  const [z] = await wczytajZamowienia(db, [orderId])
  if (!z) throw new BladPrzesylki('Nie ma takiego zamówienia.')
  const o = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      paymentState: true,
      paymentMethod: true,
      totalGross: true,
      currency: true,
      packageNo: true,
      parentOrderId: true,
      shortages: { where: { state: { in: [...BRAKI_ZMIENIAJACE_KWOTE] } }, select: { state: true } },
      lines: { where: { removed: false, qtyRejected: { gt: 0 } }, select: { id: true }, take: 1 },
    },
  })
  const klucz = { organizationId_orderId_packageNo: { organizationId, orderId, packageNo: o.packageNo } }
  const nieDotyczy = async (powod: string): Promise<WynikPrzygotowania> => {
    await db.preparedShipment.deleteMany({ where: { orderId, packageNo: o.packageNo } })
    return { wynik: 'nie_dotyczy', powod }
  }
  const powod = powodNieDotyczy(daneOceny(z))
  if (powod) return nieDotyczy(powod)
  const regula = await regulaPrzesylki(db, z)
  if (regula.powod !== null) return nieDotyczy(regula.powod)

  const reczna = opcje.recznaPaczka
  if (reczna !== undefined && (!poprawnaRecznaPaczka(reczna) || gabaryt || !recznaDlaModulu(regula.adapterKey, z.carrier))) throw new BladPrzesylki('Podaj poprawne wymiary i wagę jednej paczki dla obsługiwanego modułu, bez wybierania gabarytu.')
  const recznaDpd = reczna && regula.adapterKey.startsWith('dpd.')
  const profilId = gabaryt?.startsWith('profil_') ? gabaryt.slice('profil_'.length) : null
  const profil: ProfilPaczki | null | undefined = reczna && !recznaDpd
    ? { id: 'reczna', nazwa: 'Paczka ręczna', lengthCm: reczna.lengthCm, widthCm: reczna.widthCm, heightCm: reczna.heightCm, weightG: reczna.weightG }
    : profilId ? (await profilePaczki(db)).find((p) => p.id === profilId) : null
  if (profilId && !profil) throw new BladPrzesylki('Profil paczki nie istnieje albo jest niepoprawny.')
  if (profil && !profilDlaModulu(profil, regula.adapterKey)) throw new BladPrzesylki('Przycisk paczki jest ukryty lub niedostępny dla modułu wysyłki tego zamówienia.')
  const shipx = regula.adapterKey.startsWith('inpost.shipx')
  if (profil && shipx && z.channel !== 'ALLEGRO') {
    const metoda = (z.metodaDostawy ?? '').toLocaleLowerCase('pl-PL')
    const paczkomat = /paczkomat|automat|locker/.test(metoda)
    const kurier = metoda.includes('kurier')
    if (!metoda.includes('inpost') || paczkomat === kurier || (z.carrier === 'PACZKOMATY' ? !paczkomat : z.carrier === 'INPOST_KURIER' ? !kurier : true)) throw new BladPrzesylki('Metoda dostawy zamówienia nie potwierdza jednoznacznie usługi InPost.')
  }
  const gabarytZProfilu = profil ? gabarytProfilu(profil, regula.adapterKey, z.carrier) : null
  if (profil && !gabarytZProfilu) throw new BladPrzesylki('Paczka nie mieści się w dostępnych gabarytach lub moduł nie obsługuje tego przewoźnika.')
  const wybrany = gabarytZProfilu ? { gabaryt: gabarytZProfilu, zPodpowiedzi: false } : recznaDpd ? { gabaryt: gabarytyDla(z.carrier)[0]!, zPodpowiedzi: false } : await wybierzGabaryt(db, z, gabaryt)
  const waga = reczna ? { gramy: reczna.weightG, pelna: true } : profil ? { gramy: profil.weightG, pelna: true } : wagaZeSkladu(z.pozycje)
  const wysylamZAllegro = regula.adapterKey.startsWith('allegro.wysylam')
  const wagaRzeczywista = wysylamZAllegro ? (profil?.wagaGabarytowa ? wagaZeSkladu(z.pozycje) : waga) : undefined
  const wagaRzeczywistaKg = wagaRzeczywista?.pelna && Number.isFinite(wagaRzeczywista.gramy) && wagaRzeczywista.gramy > 0 ? wagaRzeczywista.gramy / 1000 : undefined
  const podzielone = o.parentOrderId !== null || (await db.order.count({ where: { parentOrderId: orderId } })) > 0
  // runda 2 (wariant 2): pieniądze rodziny są na zamówieniu głównym (kwota paczki dodatkowej 0,
  // stan płatności skopiowany przy utworzeniu). Gdy stan głównego się zmieni (np. przywrócenie po anulowaniu z „opłacone”),
  // paczka dodatkowa ze starym „za pobraniem” pobrałaby za opłacony towar: liczy się stan zamówienia głównego.
  const platnosc = o.parentOrderId ? await db.order.findUniqueOrThrow({ where: { id: o.parentOrderId }, select: { paymentState: true, paymentMethod: true } }) : o
  // kwota pobrania paczki z jej pozycji; tylko przy pobraniu (inne zamówienia jej nie potrzebują)
  const paczki = podzielone && platnosc.paymentState !== 'PAID' ? await kwotyPobraniaRodziny(db, orderId) : null
  const kwotaPaczkiGr = paczki?.kwotyGr?.get(orderId) ?? null
  const licz = (pickupPoint: string | null) => LICZENIE_PRZESYLKI[regula.adapterKey](
    {
      carrier: z.carrier!,
      channel: z.channel,
      metodaDostawy: z.metodaDostawy,
      ...(shipx && profil && { rzeczywisteWymiaryCm: [profil.heightCm, profil.widthCm, profil.lengthCm] }),
      courierCode: regula.config['courierCode'],
      gabaryt: wybrany.gabaryt,
      weightG: waga.gramy > 0 ? waga.gramy : null,
      weightComplete: waga.pelna,
      paymentState: platnosc.paymentState,
      paymentMethod: platnosc.paymentMethod,
      totalGross: kwotaPaczkiGr !== null ? kwotaPaczkiGr / 100 : Number(o.totalGross),
      codAmountUncertain: powodKwoty(podzielone, kwotaPaczkiGr !== null, o.lines.length > 0, o.shortages.map((s) => s.state)),
      wielePaczek: podzielone,
      pickupPoint,
      // waluta zamówienia (paczka dodatkowa ma walutę zamówienia głównego): pobranie w walucie obcej = BLAD u każdego przewoźnika
      currency: o.currency,
    },
    recznaDpd ? { ...regula.config, defaultSideXCm: reczna.lengthCm, defaultSideYCm: reczna.widthCm, defaultSideZCm: reczna.heightCm } : regula.config,
  )
  // Nadanie podaje punkt z danych klienta (`null` = punktu naprawdę nie ma). Podgląd bez punktu
  // dawał fałszywy BLAD „brak punktu”, choć rekord klienta miał kod (salon, paczkomat). Teraz, gdy moduł chce punktu,
  // podgląd bierze kod z zapisanych danych klienta (tylko baza, bez kanału); bez danych w bazie zamiast błędu jest
  // informacja, że punkt sprawdzi nadanie.
  let parcel = licz(opcje.punktOdbioru ?? null)
  if (opcje.punktOdbioru === undefined && parcel.problems.some(jestBrakPunktu)) {
    const punkt = await punktOdbioruZBazy(db, z.id)
    if (punkt.stan === 'JEST') parcel = licz(punkt.kod)
    else if (punkt.stan === 'NIEZNANY') parcel.problems = parcel.problems.map((p): ShipmentProblem => (jestBrakPunktu(p) ? { kod: 'punkt_przy_nadaniu', poziom: 'INFO', tekst: TEKST_PUNKTU[punkt.powod] } : p))
  }
  const wartoscZamowienia = (profil || wysylamZAllegro) && !podzielone && !o.lines.length && !o.shortages.length ? Number(o.totalGross) : undefined
  const bezplatne = o.currency === 'PLN' ? darmoweUbezpieczenie({ wartoscZamowienia, waluta: o.currency }, regula.config['bezplatneUbezpieczenie'], parcel.courierCode) : null
  if (profil) {
    parcel.profilPaczkiId = profil.id
    parcel.sideXCm = profil.heightCm
    parcel.sideYCm = profil.widthCm
    parcel.sideZCm = profil.lengthCm
    parcel.problems = parcel.problems.filter((p) => p.kod !== 'wymiary_domyslne').map((p) => {
      if (p.kod === 'pobranie_punkt' && shipx && czyPunktShipx(parcel.courierCode)) return { ...p, poziom: 'INFO' as const, tekst: 'Przed nadaniem sprawdzimy w InPost, czy punkt przyjmuje pobrania.' }
      if (p.kod === 'pobranie_konto' && regula.adapterKey.startsWith('allegro.wysylam')) return { ...p, poziom: 'INFO' as const, tekst: 'Kwotę i walutę pobrania sprawdzimy w Allegro przed nadaniem.' }
      if (p.kod === 'pobranie_ubezpieczenie' && bezplatne !== null && bezplatne === parcel.codAmount) return { ...p, poziom: 'INFO' as const, tekst: 'Ubezpieczenie na kwotę pobrania mieści się w bezpłatnym limicie umowy.' }
      return ['nieoplacone', 'pobranie_z_metody', 'pobranie_limit_nieznany', 'pobranie_kilka_paczek'].includes(p.kod) ? { ...p, poziom: 'BLAD' as const } : p
    })
  }
  // ponowna wysyłka zwróconej paczki: bez towaru waga nie wynika z produktów, więc tekst prosi o sprawdzenie paczki
  if (z.ponownaWysylka) for (const p of parcel.problems) if (p.kod === 'waga_domyslna') p.tekst = tekstWagiPonownej(p.tekst)
  // powód, dla którego kwoty paczki nie da się wyliczyć, dopisany do problemu „Nieznana kwota pobrania” adaptera
  if (paczki?.powod) for (const p of parcel.problems) if (p.kod === 'pobranie' && p.tekst.includes(POWOD_KWOTY.PODZIAL)) p.tekst = `${p.tekst.replace(/\.$/, '')} (${paczki.powod}).`
  // limity długości pól odbiorcy z karty „Wysyłam z Allegro” (ustawienie firmy, bez limitów w kodzie);
  // długości z odbiorcy nadania albo z zapisanych danych klienta, w problemach tylko liczby, bez wartości pól
  if (wysylamZAllegro) {
    const limity = limityDlaMetody(parsujLimityPol(regula.config['limityPolOdbiorcy']), z.metodaDostawy)
    if (Object.keys(limity).length) {
      const dlugosci = opcje.odbiorca !== undefined ? (opcje.odbiorca ? dlugosciOdbiorcy(opcje.odbiorca) : null) : await dlugosciOdbiorcyZBazy(db, z.id)
      if (dlugosci) parcel.problems.push(...ostrzezeniaLimitowPol(dlugosci, limity))
    }
  }
  // telefon odbiorcy, gdy moduł go wymaga (`WYMOG_TELEFONU` w lib/wysylka/telefon.ts): pusty albo sam „+48” = BLAD, więc
  // nadanie odmawia bez wywołania przewoźnika. Tylko z odbiorcą nadania: podgląd nie czyta danych klienta dla telefonu
  // (karta pokazuje komunikat z własnego odczytu rekordu), w tekście nigdy numer
  if (opcje.odbiorca) {
    const telefon = problemTelefonu(regula.adapterKey, CARRIER_LABEL[z.carrier!], opcje.odbiorca)
    if (telefon) parcel.problems.push(telefon)
  }
  // odbiorca za granicą: moduł krajowy (albo punkt, pobranie, kraj spoza Unii w DPD) = BLAD z podpowiedzią, co zrobić,
  // widoczny na karcie i na stanowisku przed „Utwórz przesyłkę”. Kraj z odbiorcy nadania albo z jawnej kolumny kraju.
  const kraj = opcje.odbiorca !== undefined ? (opcje.odbiorca?.kraj ?? null) : await krajDostawyZBazy(db, z.id)
  const punkt = shipx ? czyPunktShipx(parcel.courierCode) : !!parcel.pickupPoint || parcel.courierCode === DPD_PICKUP || z.carrier === 'PACZKOMATY'
  const kr = problemKraju(regula.adapterKey, kraj, { punkt, pobranie: parcel.codAmount !== null, kodPocztowy: opcje.odbiorca?.kodPocztowy ?? null })
  if (kr) parcel.problems.push(kr)
  const ubezp = problemUbezpieczeniaPobrania(regula.adapterKey, parcel.codAmount, profil ? bezplatne : regula.config['ubezpieczenie'])
  if (ubezp) parcel.problems.push(ubezp)
  if (wybrany.zaDuze) parcel.problems.push({ kod: 'gabaryt_za_duzy', poziom: 'BLAD', tekst: wybrany.zaDuze })
  else if (wybrany.zPodpowiedzi) parcel.problems.push({ kod: 'gabaryt_podpowiedz', poziom: 'OSTRZEZENIE', tekst: `Gabaryt ${GABARYTY[wybrany.gabaryt]} to podpowiedź: paczka nie przeszła ćwiczenia pakowania.` })

  const dane = {
    adapterKey: regula.adapterKey,
    carrier: z.carrier!,
    courierCode: parcel.courierCode,
    parcelSize: parcel.gabaryt,
    sideXCm: parcel.sideXCm,
    sideYCm: parcel.sideYCm,
    sideZCm: parcel.sideZCm,
    weightKg: parcel.weightKg,
    codAmount: parcel.codAmount,
    problems: parcel.problems as unknown as Prisma.InputJsonValue,
    createdAt: new Date(),
  }
  // Bez `include` relacji: tylko wtedy Prisma robi natywne INSERT … ON CONFLICT i równoległe wywołania nie dają P2002.
  await db.preparedShipment.upsert({ where: klucz, create: { organizationId, orderId, packageNo: o.packageNo, ...dane }, update: dane })
  return { wynik: 'przygotowane', orderId, packageNo: o.packageNo, parcel, ...(wartoscZamowienia !== undefined ? { wartoscZamowienia } : {}), ...(wagaRzeczywistaKg !== undefined ? { wagaRzeczywistaKg } : {}) }
}

export interface PodgladPrzesylki {
  nieDotyczy: string | null
  gabaryty: { kod: Gabaryt; nazwa: string }[]
  zapisana: {
    przewoznik: Carrier
    courierCode: string | null
    gabaryt: string | null
    wymiary: string | null
    wagaKg: number | null
    /** Wartość robocza, a nie potwierdzona: ekran mówi to przy liczbie, nie tylko na liście problemów. */
    wymiaryRobocze: boolean
    wagaRobocza: boolean
    /** waga domyślna z ustawień przewoźnika firmy (produkty bez wagi), bez potwierdzania co paczkę. */
    wagaZUstawien: boolean
    pobranie: Prisma.Decimal | null
    problemy: ShipmentProblem[]
    przygotowano: Date
    /** Zamówienie albo jego pozycje zmieniły się po policzeniu: podgląd do odświeżenia. */
    nieaktualny: boolean
  } | null
}

function problemyZWiersza(v: Prisma.JsonValue): ShipmentProblem[] {
  return Array.isArray(v) ? (v as unknown as ShipmentProblem[]).filter((p) => p && typeof p.tekst === 'string') : []
}

/** Blok w ekranie zamówienia: zapisany podgląd i gabaryty do wyboru. Tylko odczyt; null = zamówienia nie ma. */
export async function podgladPrzesylki(db: Db, orderId: string): Promise<PodgladPrzesylki | null> {
  organizationIdOf(db)
  const [z] = await wczytajZamowienia(db, [orderId])
  if (!z) return null
  // Najwyżej jeden wiersz: klucz to (firma, zamówienie, paczka), a numer paczki należy do zamówienia.
  const r = await db.preparedShipment.findFirst({ where: { orderId } })
  const problemy = r ? problemyZWiersza(r.problems) : []
  const nieaktualny = r ? await zmienioneOd(db, orderId, r.createdAt) : false
  return {
    nieDotyczy: powodNieDotyczy(daneOceny(z)) ?? (await regulaPrzesylki(db, z)).powod,
    gabaryty: gabarytyDla(z.carrier).map((kod) => ({ kod, nazwa: GABARYTY[kod] })),
    zapisana: r
      ? {
          przewoznik: r.carrier,
          courierCode: r.courierCode,
          gabaryt: isGabaryt(r.parcelSize) ? GABARYTY[r.parcelSize] : r.parcelSize,
          wymiary: r.sideXCm && r.sideYCm && r.sideZCm ? `${r.sideXCm} × ${r.sideYCm} × ${r.sideZCm} cm` : null,
          wagaKg: r.weightKg === null ? null : Number(r.weightKg),
          wymiaryRobocze: problemy.some((p) => p.kod === 'wymiary_domyslne'),
          // waga z ustawień firmy (INFO) nie jest „robocza, do potwierdzenia”
          wagaRobocza: problemy.some((p) => p.kod === 'waga_domyslna' && p.poziom !== 'INFO'),
          wagaZUstawien: problemy.some((p) => p.kod === 'waga_domyslna' && p.poziom === 'INFO'),
          pobranie: r.codAmount,
          problemy,
          przygotowano: r.createdAt,
          nieaktualny,
        }
      : null,
  }
}

/**
 * ostrzeżenia z zapisanego podglądu, które człowiek potwierdza przed nadaniem (pola wyboru przy „Utwórz
 * przesyłkę” widoczne przed pierwszym kliknięciem). Tylko podpowiedź: nadanie liczy przesyłkę od nowa i odda nowe
 * ostrzeżenia w `doPotwierdzenia`, gdy podgląd się zestarzał.
 */
export async function ostrzezeniaDoPotwierdzenia(db: Db, orderId: string): Promise<{ kod: string; tekst: string }[]> {
  const r = await db.preparedShipment.findFirst({ where: { orderId }, select: { problems: true, createdAt: true } })
  if (!r) return []
  // podgląd nieaktualny (zamówienie zmieniło się po policzeniu) = bez pól do zaznaczenia; teksty z liczbami
  // (waga, wymiary, kwota pobrania) mogłyby już nie odpowiadać temu, co pójdzie do przewoźnika. Pierwsze kliknięcie
  // „Utwórz przesyłkę” liczy od nowa i oddaje świeże teksty w odmowie „do potwierdzenia”.
  if (await zmienioneOd(db, orderId, r.createdAt)) return []
  // podpowiedź gabarytu znika, gdy przycisk nadania niesie gabaryt; jeśli nadanie jej wymaga, odda ją w `doPotwierdzenia`
  const lista = problemyZWiersza(r.problems).filter((p) => p.poziom === 'OSTRZEZENIE' && p.kod !== 'gabaryt_podpowiedz')
  return [...new Map(lista.map((p) => [p.kod, { kod: p.kod, tekst: p.tekst }])).values()]
}

/**
 * po poprawce odbiorcy (np. skrócona Firma) podgląd z ostrzeżeniem o długości pola liczy się od nowa, z tym
 * samym gabarytem, żeby krok „Sprawdź przed nadaniem” nie żądał potwierdzenia nieaktualnego ostrzeżenia. Poprawka
 * odbiorcy nie zmienia zamówienia, więc `zmienioneOd` tego nie wykryje. Błąd liczenia nie psuje zapisanej poprawki.
 */
export async function przeliczPodgladPoPoprawceOdbiorcy(db: Db, orderId: string): Promise<void> {
  try {
    const r = await db.preparedShipment.findFirst({ where: { orderId }, select: { problems: true, parcelSize: true } })
    // także problem telefonu: po poprawce numeru czerwony komunikat z policzonego podglądu byłby nieaktualny
    if (!r || !problemyZWiersza(r.problems).some((p) => typeof p.kod === 'string' && (p.kod.startsWith('pole_za_dlugie_') || p.kod === KOD_PROBLEMU_TELEFONU))) return
    await prepareForOrder(db, orderId, isGabaryt(r.parcelSize) ? r.parcelSize : undefined)
  } catch (e) {
    // bez treści błędu: mógłby nieść dane klienta; podgląd zostaje do „Policz przesyłkę”, nadanie i tak liczy od nowa
    console.warn(`[wysylka] podgląd po poprawce odbiorcy nieprzeliczony: zamówienie ${orderId}, ${e instanceof Error ? e.name : 'błąd'}`)
  }
}

/** Ostatnia zmiana zamówienia albo którejkolwiek pozycji jest późniejsza niż chwila policzenia podglądu. */
async function zmienioneOd(db: Db, orderId: string, od: Date): Promise<boolean> {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { updatedAt: true } })
  if (o && o.updatedAt > od) return true
  return (await db.orderLine.count({ where: { orderId, updatedAt: { gt: od } } })) > 0
}

/**
 * Parametry przesyłki do nadania: zawsze liczone od nowa przez `prepareForOrder`, nigdy z
 * zapisanego wiersza PreparedShipment — ten jest tylko podglądem i mógł się zestarzeć. Host nadania (
 * lib/wysylka/nadanie.ts) bierze parametry stąd, z punktem odbioru z danych klienta. „Nie dotyczy” = przesyłki nie będzie.
 */
export async function przesylkaDoNadania(db: Db, orderId: string, gabaryt?: string | null, punktOdbioru?: string | null, odbiorca?: RecipientAddress | null, recznaPaczka?: RecznaPaczka): Promise<WynikPrzygotowania> {
  // odświeża też podgląd (wiersz znów odpowiada zamówieniu); punkt odbioru nie ma kolumny, znika tylko problem „punkt”.
  // `null` (nie `undefined`): punkt podał odczyt odbiorcy nadania, więc podgląd nie czyta go drugi raz;
  // tak samo odbiorca do limitów długości pól
  return prepareForOrder(db, orderId, gabaryt, { punktOdbioru: punktOdbioru ?? null, odbiorca: odbiorca ?? null, recznaPaczka })
}
