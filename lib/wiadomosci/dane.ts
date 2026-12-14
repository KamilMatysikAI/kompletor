// Dane zamówienia do wiadomości do klienta: wartości zmiennych (lib/wiadomosci/zmienne.ts) i marka nadawcy (nazwa sklepu,
// adres do odpowiedzi). Dane klienta (imię, telefon) przychodzą od wywołującego z jego odczytu (karta czyta je raz,
// wg uprawnień osoby, i przekłada je przez `klientDoWiadomosci`), tu nie ma drugiego odczytu. Pełny numer telefonu
// trafia do `{{telefon}}` tylko wtedy, gdy wywołujący wprost to potwierdzi (`pelnyTelefon`: osoba widzi pełne dane
// klienta); domyślnie numer z ukrytymi cyframi.
// Pozycje i braki bez cen; kwota do zwrotu regułą dokumentu (lib/zwroty/kwota-braku.ts), a gdy choć jednej brakującej
// pozycji nie da się policzyć (składnik zestawu), kwoty nie ma.
// Braki wg decyzji: `brakujacePozycje` = tylko braki do zwrotu pieniędzy (znaczenie bez zmian, szablony firm działają
// jak dotąd); `pozycjeBezKtorychWysylamy` = wszystko, co nie jedzie w tej paczce (braki do zwrotu i braki jeszcze bez
// decyzji); „dośle później” osobną listą; braki bez decyzji także osobno (`brakiBezDecyzji`, do zdania bez kwoty).
// Kwota tylko z braków do zwrotu i tylko, gdy każdy brak ma decyzję; przy brakach bez decyzji kwota zwrotu jest luką
// (szablon użyty wprost nie obieca kwoty ani zwrotu przed decyzją).
import type { PrismaClient } from '@prisma/client'
import type { DaneKlienta } from '../klienci/odczyt'
import { parseProfilFirmy } from '../firma/profil'
import { formatujKwote, formatujRachunek } from '../maile/formaty'
import { aktywnyLink, type LinkNaKarcie } from '../platnosci-online/link'
import { kontekstKontaKanalu, ustawieniaMarki } from '../poczta/marka'
import { numerKlienta, zamowienieDoMaila } from '../poczta/wysylka'
import { kwotyZwrotuBrakow } from '../zwroty/kwota-braku'
import { maskujTelefon, type WartosciWiadomosci } from './zmienne'

type Db = PrismaClient

/** Braki czytane do wiadomości: otwarte (bez decyzji), „dośle później” i „do zwrotu pieniędzy” (po decyzji „Wyślij resztę”). */
export const STANY_BRAKOW = ['OPEN', 'SHIP_LATER', 'REFUND_PENDING'] as const
/** Brak z decyzją, że pozycja nie dojedzie, a klient dostanie zwrot: `brakujacePozycje`, lista „wysyłamy bez” i kwota. */
const NIE_DOJEDZIE = 'REFUND_PENDING'
/** Brak jeszcze bez decyzji: nie jedzie w tej paczce (lista „wysyłamy bez”), ale bez kwoty i bez obietnicy zwrotu. */
const BEZ_DECYZJI = 'OPEN'

/** Opis luki kwoty, gdy część braków nie ma jeszcze decyzji. */
export function lukaBezDecyzji(n: number): string {
  return `kwota do zwrotu: dla ${n} pozycji nie ma jeszcze decyzji o braku, wybierz ją na karcie albo popraw treść`
}

export interface DaneWiadomosci {
  wartosci: WartosciWiadomosci
  /** nazwa sklepu i adres, na który klient odpowie (skrzynka firmy, nie Kompletor). */
  sklep: { nazwa: string; odpowiedzDo: string }
}

const linia = (nazwa: string, ilosc: number) => `• ${nazwa}: ${ilosc} szt.`

export interface KlientWiadomosci {
  imie: string | null
  telefon: string | null
  /** true tylko dla osoby, która widzi pełne dane klienta (`klienci.dane`): wtedy `{{telefon}}` = pełny numer. */
  pelnyTelefon?: boolean
}

export async function daneDoWiadomosci(db: Db, orderId: string, klient: KlientWiadomosci | null, opts: { env?: Record<string, string | undefined>; now?: Date } = {}): Promise<DaneWiadomosci | null> {
  const o = await zamowienieDoMaila(db, orderId)
  if (!o) return null
  const [konto, marka, braki, link, org] = await Promise.all([
    db.channelConfig.findFirst({ where: { channel: o.channel, channelAccountId: o.channelAccountId }, select: { name: true, config: true } }),
    ustawieniaMarki(db),
    db.shortage.findMany({ where: { orderId, state: { in: [...STANY_BRAKOW] } }, orderBy: { createdAt: 'asc' }, select: { id: true, orderId: true, orderLineId: true, productId: true, qtyBase: true, state: true } }),
    // link zamówienia anulowanego albo za pobraniem = brak linku (jak strona /zaplac): szablon zatrzyma wysyłkę z powodem
    aktywnyLink(db, orderId, opts.env ?? process.env, opts.now ?? new Date()),
    db.organization.findFirst({ select: { settings: true } }),
  ])
  const { kontekst } = await kontekstKontaKanalu(db, marka, o.channel, o.channelAccountId)
  const numer = numerKlienta(o, konto)

  let brakujace: string | null = null
  let bezKtorychWysylamy: string | null = null
  let doslane: string | null = null
  let bezDecyzjiLista: string | null = null
  let kwota: string | { luka: string } | null = null
  if (braki.length) {
    const doZwrotu = braki.filter((b) => b.state === NIE_DOJEDZIE)
    const [linie, produkty, kwoty] = await Promise.all([
      db.orderLine.findMany({ where: { id: { in: [...new Set(braki.map((b) => b.orderLineId))] } }, select: { id: true, productId: true, channelName: true, qty: true, qtyChannel: true } }),
      db.product.findMany({ where: { id: { in: [...new Set(braki.map((b) => b.productId))] } }, select: { id: true, nameAccounting: true } }),
      kwotyZwrotuBrakow(db, doZwrotu),
    ])
    const poLinii = new Map(linie.map((l) => [l.id, l]))
    const nazwy = new Map(produkty.map((p) => [p.id, p.nameAccounting]))
    const lista = (zbior: typeof braki): string | null => {
      const suma = new Map<string, number>()
      for (const b of zbior) {
        const l = poLinii.get(b.orderLineId)
        // nazwa ze sklepu tylko, gdy brak dotyczy produktu pozycji 1:1 (sztuka oferty = jednostka bazowa)
        const zKanalu = l && l.productId === b.productId && l.channelName?.trim() && (l.qtyChannel == null || l.qtyChannel === l.qty) ? l.channelName.trim() : null
        const n = (zKanalu ?? nazwy.get(b.productId) ?? '').trim()
        if (n) suma.set(n, (suma.get(n) ?? 0) + b.qtyBase)
      }
      return suma.size ? [...suma].map(([n, q]) => linia(n, q)).join('\n') : null
    }
    const otwarte = braki.filter((b) => b.state === BEZ_DECYZJI)
    brakujace = lista(doZwrotu)
    bezKtorychWysylamy = lista(braki.filter((b) => b.state === NIE_DOJEDZIE || b.state === BEZ_DECYZJI))
    doslane = lista(braki.filter((b) => b.state === 'SHIP_LATER'))
    bezDecyzjiLista = lista(otwarte)
    if (otwarte.length) kwota = { luka: lukaBezDecyzji(otwarte.length) }
    else if (doZwrotu.length) {
      const gr = doZwrotu.map((b) => kwoty.get(b.id) ?? null)
      if (gr.every((x): x is number => typeof x === 'number')) {
        const razem = gr.reduce((a, b) => a + b, 0)
        if (razem > 0) kwota = formatujKwote(razem, o.waluta)
      }
    }
  }
  return {
    wartosci: {
      numerZamowienia: numer,
      nazwaSklepu: kontekst.sklep.nazwa,
      nazwaFirmy: kontekst.firma.nazwa,
      imieKlienta: klient?.imie?.trim() || null,
      telefon: wartoscTelefonu(klient),
      telefonZamaskowany: maskujTelefon(klient?.telefon),
      // ponowna wysyłka zwróconej paczki (zamówienie bez towaru): jedna linia zamiast pustej listy i luki w treści
      pozycje: o.pozycje.length ? o.pozycje.map((p) => linia(p.nazwa, p.ilosc)).join('\n') : o.ponownaWysylkaZ ? `• Ponowna wysyłka zamówienia ${o.ponownaWysylkaZ} (koszt przesyłki)` : null,
      brakujacePozycje: brakujace,
      pozycjeBezKtorychWysylamy: bezKtorychWysylamy,
      brakiBezDecyzji: bezDecyzjiLista,
      kwotaDoZwrotu: kwota,
      pozycjeDoslane: doslane,
      zwrotPrzezKanal: zwrotPrzezKanal(o),
      ...zmienneLinku(link),
      rachunekFirmy: rachunekDoWiadomosci(parseProfilFirmy(org?.settings).rachunek),
    },
    sklep: { nazwa: kontekst.sklep.nazwa, odpowiedzDo: kontekst.sklep.odpowiedzDo },
  }
}

/** Adres aktywnego linku, którego nie da się już odtworzyć (bez klucza głównego): luka z drogą naprawy. */
export const LUKA_ADRESU_LINKU = 'adres aktywnego linku do płatności nie jest już dostępny: anuluj link i utwórz nowy na karcie zamówienia'

/**
 * Zmienne linku do płatności (lib/platnosci-online): adres, kwota i tytuł aktywnego linku zamówienia. Bez linku wszystkie
 * puste (`{{linkPlatnosci}}` użyty wprost wstrzymuje wysyłkę powodem „Najpierw utwórz link…”). Link aktywny bez adresu
 * do odtworzenia (instancja bez klucza głównego sekretów): luka z opisem, bo „utwórz link” byłoby nieprawdą.
 */
export function zmienneLinku(link: Pick<LinkNaKarcie, 'adres' | 'kwotaGr' | 'waluta' | 'tytul'> | null): Pick<WartosciWiadomosci, 'linkPlatnosci' | 'kwotaLinku' | 'tytulLinku'> {
  if (!link) return { linkPlatnosci: null, kwotaLinku: null, tytulLinku: null }
  let kwota: string | null
  try {
    kwota = formatujKwote(link.kwotaGr, link.waluta)
  } catch {
    kwota = null
  }
  return { linkPlatnosci: link.adres ?? { luka: LUKA_ADRESU_LINKU }, kwotaLinku: kwota, tytulLinku: link.tytul.trim() || null }
}

/** Rachunek firmy w czytelnych grupach; brak albo zły kształt = null (wiadomość idzie bez danych do przelewu). */
export function rachunekDoWiadomosci(rachunek: string | null | undefined): string | null {
  if (!rachunek?.trim()) return null
  try {
    return formatujRachunek(rachunek)
  } catch {
    return null
  }
}

/**
 * Kanał, który sam zwraca pieniądze: zamówienie z Allegro, które nie jest za pobraniem (płatność przez Allegro; zwrot
 * tylko przez Allegro Finanse na ten sam instrument płatniczy, numer konta klienta jest wtedy zbędny). Także nieopłacone
 * jeszcze albo opłacone częściowo: prośba o numer konta przy płatności przez Allegro byłaby gorsza. Pobranie i pozostałe
 * kanały: null (zwrot na konto).
 */
export function zwrotPrzezKanal(o: { channel: string; paymentState: string }): string | null {
  return o.channel === 'ALLEGRO' && o.paymentState !== 'COD' ? 'Allegro' : null
}

/**
 * Dane klienta z odczytu karty do wiadomości: imię (z pełnego rekordu albo ze skrótu), telefon tylko z pełnego odczytu,
 * a pełny numer w `{{telefon}}` wyłącznie wtedy, gdy osoba ma `klienci.dane` (`pelne`) i karta zrobiła pełny odczyt.
 * Widok skrócony nie ma telefonu wcale: zmienna jest pusta, szablon idzie gałęzią bez numeru.
 */
export function klientDoWiadomosci(klient: DaneKlienta | null, pelne: boolean): KlientWiadomosci {
  const rekord = klient?.stan === 'PELNY' ? klient.rekord : null
  const imie = rekord ? (rekord.nabywca?.imieNazwisko?.trim().split(/\s+/)[0] ?? null) : klient?.stan === 'SKROT' ? (klient.skrot?.imie ?? null) : null
  return { imie, telefon: rekord?.telefon ?? null, pelnyTelefon: pelne && !!rekord }
}

/** `{{telefon}}`: pełny numer (jedna linia) tylko z wyraźnym `pelnyTelefon`, inaczej maska jak `{{telefonZamaskowany}}`. */
export function wartoscTelefonu(klient: KlientWiadomosci | null): string | null {
  const t = (klient?.telefon ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!t) return null
  return klient?.pelnyTelefon === true ? t : maskujTelefon(t)
}

/** Dane fikcyjne do podglądu szablonu w Ustawieniach (bez zamówienia i bez danych klientów). */
export const WARTOSCI_PRZYKLADOWE: WartosciWiadomosci = {
  numerZamowienia: 'SKL 10001',
  nazwaSklepu: 'Sklep Żółwik',
  nazwaFirmy: 'Przykładowa Firma sp. z o.o.',
  imieKlienta: 'Jan',
  telefon: '+48 500 600 789',
  telefonZamaskowany: '+48 ••• ••• 789',
  pozycje: [linia('Lampka biurkowa', 2), linia('Kubek ceramiczny', 1)].join('\n'),
  brakujacePozycje: linia('Kubek ceramiczny', 1),
  pozycjeBezKtorychWysylamy: linia('Kubek ceramiczny', 1),
  brakiBezDecyzji: null,
  kwotaDoZwrotu: formatujKwote(3990),
  pozycjeDoslane: linia('Notes w kratkę', 1),
  zwrotPrzezKanal: null,
  linkPlatnosci: 'https://kompletor.example.com/zaplac/PRZYKLADOWYtoken',
  kwotaLinku: formatujKwote(1590),
  tytulLinku: 'Dopłata za ponowną wysyłkę',
  rachunekFirmy: '12 3456 7890 1234 5678 9012 3456',
}
