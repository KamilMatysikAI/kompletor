// Wejścia przesyłki i faktury z danych klienta w bazie (punkt 7). Kolejność:
//  1. `daneKlienta(..., cel: PRZESYLKA | FAKTURA)` jako automat `system:<moduł>` (ślad KLIENT_PODGLAD);
//  2. brak wiersza: zapis instancji włączony → odczyt z kanału z zapisem (`zapiszZKanalu`, powód ZAPIS) i ponownie 1;
//     wyłączony albo brak klucza szyfru → dotychczasowy odczyt na żądanie (`pobierzOdbiorce`), tylko w pamięci;
//  3. dane usunięte (retencja, RODO art. 17) → brak, bez ponownego czytania kanału.
// Minimalizacja (`przytnijDoPowodu`): przesyłka bez danych do faktury, faktura bez punktu odbioru, telefonu
// i e-maila. Wynik żyje w pamięci wywołującego: nie zapisuj go w innej tabeli, Job.payload, logu ani alercie.
import type { PrismaClient } from '@prisma/client'
import type { OrderRecipient } from '../adaptery/kontrakt'
import type { AdapterRegistry } from '../adaptery/rejestr'
import type { NabywcaFa3 } from '../ksef/fa3/typy'
import { BladOdczytuOdbiorcy, BrakZamowieniaOdbiorcy, OdmowaOdczytuOdbiorcy, pobierzOdbiorce, przytnijDoPowodu } from '../odbiorca/pobierz'
import { naKontrahenta, naOdbiorcePrzesylki, type KontrahentFaktury, type Przejscie } from '../odbiorca/przejscia'
import type { SecretSource } from '../sekrety'
import { dlugosciOdbiorcy, type PoleLimitu } from '../wysylka/allegro-pola'
import type { OdbiorcaPrzesylki } from '../wysylka/zlecenie'
import type { FetchLike } from '../zrodla/http'
import { zapisKlientaWlaczony } from './kolejka'
import { daneKlienta } from './odczyt'
import { odbiorcaZRekordu } from './rekord'
import { zapiszZKanalu } from './zapis'

export type ZrodloWejscia = 'BAZA' | 'KANAL' | 'BRAK'

export interface WejscieDeps {
  emailFakturowni?: boolean
  /** Moduł automatu: do `actorId` = `system:<moduł>` (np. wysylka, faktury, ksef). */
  modul: string
  /**
   * Osoba z sesji (User.id), gdy dane czyta człowiek, a nie automat (np. pobranie szkicu korekty KSeF): odczyt wg jej
   * uprawnień (`klienci.dane`) i ślad KLIENT_PODGLAD na nią. Puste = automat `system:<moduł>`.
   */
  actorId?: string
  /** Bez rejestru i sekretów = tylko baza (bez fallbacku na kanał). */
  registry?: AdapterRegistry
  secrets?: SecretSource
  fetch?: FetchLike
  now?: () => Date
  env?: Record<string, string | undefined>
}

type Cel = 'PRZESYLKA' | 'FAKTURA'

/** Odbiorca z bazy albo z kanału, przycięty do celu. */
export async function odbiorcaDoCelu(db: PrismaClient, orderId: string, cel: Cel, deps: WejscieDeps): Promise<{ zrodlo: ZrodloWejscia; odbiorca: OrderRecipient | null }> {
  const actorId = deps.actorId ?? `system:${deps.modul}`
  const env = deps.env ?? deps.secrets?.env ?? process.env
  // paczka dodatkowa (dosyłka, podział) bez własnego rekordu: odbiorca zamówienia głównego (z ręczną poprawką adresu),
  // a kanał pytany o numer głównego. Numer paczki to numer głównego z dopiskiem (`…#dosle-n`), którego kanał nie zna:
  // Allegro trafiało nim przypadkiem w formularz główny z pominięciem poprawki, inne kanały nie znajdowały zamówienia.
  // Dokument sprzedaży (FAKTURA: wFirma, szkic KSeF) paczka czyta zawsze z głównego: jej własna kopia ma tylko dane
  // odbiorcy, więc nabywca nie może zależeć od tego, czy ktoś wybrał paczce przewoźnika.
  const glowne = await glowneDlaPaczki(db, orderId)
  let zrodloId = cel === 'FAKTURA' && glowne ? glowne : orderId
  const zBazy = () => daneKlienta(db, zrodloId, { actorId, zakres: 'PELNY', cel, env })
  let d = await zBazy()
  if (d.stan === 'BRAK' && glowne && zrodloId !== glowne) {
    zrodloId = glowne
    d = await zBazy()
  }
  if (d.stan === 'PELNY') return { zrodlo: 'BAZA', odbiorca: przytnijDoPowodu(odbiorcaZRekordu(d.rekord), cel, deps.emailFakturowni) }
  if (d.stan === 'USUNIETE' || d.stan === 'BEZ_UPRAWNIEN' || d.stan === 'BLAD_SZYFRU' || !deps.registry || !deps.secrets) return { zrodlo: 'BRAK', odbiorca: null }
  if (d.stan === 'BRAK' && zapisKlientaWlaczony(env)) {
    const z = await zapiszZKanalu(db, zrodloId, { registry: deps.registry, secrets: deps.secrets, actorId, fetch: deps.fetch, now: deps.now })
    if (z.wynik === 'BRAK_ZRODLA') return { zrodlo: 'BRAK', odbiorca: null }
    d = await zBazy()
    if (d.stan === 'PELNY') return { zrodlo: 'KANAL', odbiorca: przytnijDoPowodu(odbiorcaZRekordu(d.rekord), cel, deps.emailFakturowni) }
    return { zrodlo: 'BRAK', odbiorca: null }
  }
  // brak klucza szyfru albo zapis wyłączony: odczyt na żądanie, tylko w pamięci (przycięty przez pobierzOdbiorce)
  const r = await pobierzOdbiorce(db, zrodloId, { registry: deps.registry, secrets: deps.secrets, actorId, powod: cel, emailFakturowni: deps.emailFakturowni, fetch: deps.fetch, now: deps.now })
  return r.zrodlo === 'KANAL' ? { zrodlo: 'KANAL', odbiorca: r.odbiorca } : { zrodlo: 'BRAK', odbiorca: null }
}

/** Zamówienie główne paczki dodatkowej (dosyłka, podział); null dla zamówienia głównego. */
async function glowneDlaPaczki(db: PrismaClient, orderId: string): Promise<string | null> {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { parentOrderId: true } })
  return o?.parentOrderId ?? null
}

/**
 * Dane klienta do PODGLĄDU przesyłki, tylko z bazy: rekord zamówienia, a paczka dodatkowa bez własnego rekordu czyta
 * rekord zamówienia głównego, tak jak nadanie (`odbiorcaDoCelu`). Ten sam automat i cel co nadanie.
 */
async function danePodgladuPrzesylki(db: PrismaClient, orderId: string, env: Record<string, string | undefined>) {
  const o = { actorId: 'system:wysylka', zakres: 'PELNY', cel: 'PRZESYLKA', env } as const
  const d = await daneKlienta(db, orderId, o)
  if (d.stan !== 'BRAK') return d
  const glowne = await glowneDlaPaczki(db, orderId)
  return glowne ? daneKlienta(db, glowne, o) : d
}

/** Wejście `shipment.create` (`ShipmentCreateRequest.recipient`) i przejście na zlecenie Base Courier. */
export async function odbiorcaPrzesylki(
  db: PrismaClient,
  orderId: string,
  deps: WejscieDeps,
): Promise<{ zrodlo: ZrodloWejscia; recipient: NonNullable<OrderRecipient['dostawa']> | null; punktOdbioru: OrderRecipient['punktOdbioru']; przejscie: Przejscie<OdbiorcaPrzesylki> }> {
  const r = await odbiorcaDoCelu(db, orderId, 'PRZESYLKA', deps)
  if (!r.odbiorca) return { zrodlo: r.zrodlo, recipient: null, punktOdbioru: null, przejscie: { ok: false, braki: ['dostawa'] } }
  // punkt odbioru (paczkomat, salon Empik, punkt DPD) z tego samego odczytu — trafia do `parcel.pickupPoint`
  return { zrodlo: r.zrodlo, recipient: r.odbiorca.dostawa, punktOdbioru: r.odbiorca.punktOdbioru, przejscie: naOdbiorcePrzesylki(r.odbiorca) }
}

/**
 * punkt odbioru do PODGLĄDU przesyłki, tylko z bazy (bez odczytu kanału, bez zapisu). Ten sam automat
 * i cel co nadanie (`system:wysylka`, PRZESYLKA, ślad KLIENT_PODGLAD), ale z rekordu wychodzi wyłącznie kod punktu,
 * który podgląd przekazuje do liczenia w pamięci (PreparedShipment nie ma kolumny punktu, problemy nie niosą kodu).
 *  - JEST: rekord ma kod punktu;
 *  - BRAK_PUNKTU: rekord jest, ale bez punktu (nadanie też odmówi, więc podgląd słusznie pokazuje błąd);
 *  - NIEZNANY: punktu nie da się sprawdzić z bazy; `powod` mówi dlaczego, bez żadnych danych:
 *    BRAK = danych klienta jeszcze nie zapisano, USUNIETE = usunięte po okresie przechowywania, NIEODCZYTANE = brak
 *    klucza, błąd szyfru albo inny błąd odczytu (wyjątek nie wywraca „Policz przesyłkę”).
 */
export async function punktOdbioruZBazy(
  db: PrismaClient,
  orderId: string,
  env?: Record<string, string | undefined>,
): Promise<{ stan: 'JEST'; kod: string } | { stan: 'BRAK_PUNKTU' } | { stan: 'NIEZNANY'; powod: 'BRAK' | 'USUNIETE' | 'NIEODCZYTANE' }> {
  let d: Awaited<ReturnType<typeof daneKlienta>>
  try {
    d = await danePodgladuPrzesylki(db, orderId, env ?? process.env)
  } catch (e) {
    // bez treści błędu: mógłby nieść dane klienta
    console.warn(`[wysylka] punkt odbioru do podglądu nieodczytany: zamówienie ${orderId}, ${e instanceof Error ? e.name : 'błąd'}`)
    return { stan: 'NIEZNANY', powod: 'NIEODCZYTANE' }
  }
  if (d.stan === 'BRAK') return { stan: 'NIEZNANY', powod: 'BRAK' }
  if (d.stan === 'USUNIETE') return { stan: 'NIEZNANY', powod: 'USUNIETE' }
  if (d.stan !== 'PELNY') return { stan: 'NIEZNANY', powod: 'NIEODCZYTANE' }
  const kod = d.rekord.punktOdbioru?.kod?.trim()
  return kod ? { stan: 'JEST', kod } : { stan: 'BRAK_PUNKTU' }
}

/**
 * długości pól odbiorcy do PODGLĄDU przesyłki (ostrzeżenie o limicie długości), tylko z bazy, ten sam
 * automat i cel co `punktOdbioruZBazy`. Z rekordu wychodzą same liczby znaków (`dlugosciOdbiorcy`), nigdy wartości;
 * null = nie da się sprawdzić (brak danych, usunięte, błąd odczytu), wtedy podgląd nic nie ostrzega.
 */
export async function dlugosciOdbiorcyZBazy(db: PrismaClient, orderId: string, env?: Record<string, string | undefined>): Promise<Record<PoleLimitu, number> | null> {
  try {
    const d = await danePodgladuPrzesylki(db, orderId, env ?? process.env)
    if (d.stan !== 'PELNY') return null
    const dostawa = odbiorcaZRekordu(d.rekord).dostawa
    return dostawa ? dlugosciOdbiorcy(dostawa) : null
  } catch (e) {
    // bez treści błędu: mógłby nieść dane klienta
    console.warn(`[wysylka] długości pól odbiorcy do podglądu nieodczytane: zamówienie ${orderId}, ${e instanceof Error ? e.name : 'błąd'}`)
    return null
  }
}

/** Kontrahent faktury. */
export async function kontrahentFaktury(
  db: PrismaClient,
  orderId: string,
  deps: WejscieDeps,
): Promise<{ zrodlo: ZrodloWejscia; przejscie: Przejscie<KontrahentFaktury> }> {
  const r = await odbiorcaDoCelu(db, orderId, 'FAKTURA', deps)
  if (!r.odbiorca) return { zrodlo: r.zrodlo, przejscie: { ok: false, braki: ['faktura'] } }
  return { zrodlo: r.zrodlo, przejscie: naKontrahenta(r.odbiorca) }
}

/**
 * Nabywca FA(3) z danych do faktury w bazie (NIP, nazwa, adres); null = brak danych do faktury (szkic zostaje przy
 * nabywcy zastępczym). Tylko baza: szkic KSeF nie czyta kanału. `actorId` = osoba z sesji (odczyt wg jej uprawnień,
 * ślad na nią); bez niego automat `system:ksef` (wysyłka z workera, składanie szkicu).
 */
export async function nabywcaKsef(db: PrismaClient, orderId: string, env?: Record<string, string | undefined>, actorId?: string): Promise<NabywcaFa3 | null> {
  const r = await odbiorcaDoCelu(db, orderId, 'FAKTURA', { modul: 'ksef', env, actorId })
  const f = r.odbiorca?.faktura
  if (!f?.nazwa) return null
  const linia2 = [f.kodPocztowy, f.miasto].filter(Boolean).join(' ')
  return {
    nip: f.nip ? f.nip.replace(/\D/g, '') : null,
    nazwa: f.nazwa,
    adres: f.ulica || linia2 ? { kodKraju: (f.kraj ?? 'PL').toUpperCase(), linia1: f.ulica ?? linia2, ...(f.ulica && linia2 ? { linia2 } : {}) } : null,
  }
}

// ───: kontakt do maila z planu akcji ──────────────────────────────

export type KontaktDoMaila =
  | { stan: 'OK'; email: string; imie: string | null }
  /** Danych nie ma (jeszcze): zapis po przyjęciu zamówienia może przyjść później, więc wysyłka czeka. */
  | { stan: 'BRAK'; powod: string }
  /** Danych nie będzie: usunięte (retencja, RODO), brak e-maila w danych klienta albo odmowa. */
  | { stan: 'NIGDY'; powod: string }

/**
 * Login kupującego w kanale do wiadomości z karty (automat `system:wiadomosci`, cel kontaktu z klientem jak przy mailu,
 * ślad KLIENT_PODGLAD). Tylko w pamięci wywołującego. Kolejność jak w `odbiorcaDoCelu`: zapisane dane klienta; gdy
 * jeszcze ich nie ma, a zapis instancji jest włączony, odczyt z kanału z zapisem (`zapiszZKanalu` → `pobierzOdbiorce`,
 * powód ZAPIS: bramka trybu PRACA, wyłącznik, ślad ODBIORCA_ODCZYT) i ponowny odczyt z bazy. Adapter kanału niczego
 * nie doczytuje. `brak` = loginu nie ma skąd wziąć (wysyłka kanałem odmawia z tym powodem); `nigdy` = dane usunięte
 * albo nieczytelne: do tego klienta nie piszemy.
 */
export async function loginDoWiadomosci(
  db: PrismaClient,
  orderId: string,
  deps: { env?: Record<string, string | undefined>; registry?: AdapterRegistry; secrets?: SecretSource; fetch?: FetchLike; now?: () => Date } = {},
): Promise<{ login: string } | { brak: string } | { nigdy: string }> {
  const actorId = 'system:wiadomosci'
  const env = deps.env ?? deps.secrets?.env ?? process.env
  const o = await db.order.findUnique({ where: { id: orderId }, select: { parentOrderId: true } })
  const glowne = o?.parentOrderId ?? orderId
  const zBazy = () => daneKlienta(db, glowne, { actorId, zakres: 'PELNY', cel: 'MAIL', env })
  let d = await zBazy()
  if (d.stan === 'BRAK' && deps.registry && deps.secrets && zapisKlientaWlaczony(env)) {
    try {
      const z = await zapiszZKanalu(db, glowne, { registry: deps.registry, secrets: deps.secrets, actorId, fetch: deps.fetch, now: deps.now })
      if (z.wynik === 'BRAK_ZRODLA') return { brak: 'kanał tego zamówienia nie podaje danych kupującego' }
    } catch (e) {
      // komunikaty bramki i błędu odczytu są bez danych klienta; inne wyjątki tylko z klasą
      const jawny = e instanceof OdmowaOdczytuOdbiorcy || e instanceof BladOdczytuOdbiorcy || e instanceof BrakZamowieniaOdbiorcy
      return { brak: `nie udało się odczytać kupującego z kanału: ${jawny ? e.message : e instanceof Error ? e.name : 'błąd'}` }
    }
    d = await zBazy()
  }
  if (d.stan === 'PELNY') {
    const login = d.rekord.login?.trim()
    return login ? { login } : { brak: 'w danych klienta nie ma loginu kupującego (pobierzesz go przyciskiem „Odśwież z kanału” w sekcji „Wysyłka” na karcie)' }
  }
  if (d.stan === 'USUNIETE') return { nigdy: 'dane klienta usunięte (retencja)' }
  if (d.stan === 'BLAD_SZYFRU') return { nigdy: 'nie udało się odszyfrować danych klienta' }
  if (d.stan === 'BRAK') return { brak: 'dane klienta jeszcze niezapisane' }
  if (d.stan === 'BRAK_KLUCZA') return { brak: 'brak klucza szyfrowania danych klientów na tej instancji' }
  return { brak: 'brak dostępu do danych klienta' }
}

/**
 * Adres e-mail i imię klienta do maila (automat `system:poczta`, cel MAIL, ślad KLIENT_PODGLAD). Tylko z bazy, bez
 * odczytu kanału: mail nie jest powodem, żeby pytać sklep o dane. Wynik żyje w pamięci wysyłki: adres nie trafia do
 * MailDelivery (tam tylko maska), logu ani alertu. Imię = pierwszy wyraz imienia i nazwiska, nigdy nazwa firmy.
 */
export async function kontaktDoMaila(db: PrismaClient, orderId: string, deps: { env?: Record<string, string | undefined> } = {}): Promise<KontaktDoMaila> {
  return kontaktZBazy(db, orderId, 'system:poczta', 'MAIL', deps.env ?? process.env)
}

/**
 * Adres e-mail kupującego do stopki PDF-a przy pobraniu pliku cyfrowego (automat `system:cyfrowe`, cel ZNAK_WODNY,
 * ślad KLIENT_PODGLAD). Ten sam odczyt co `kontaktDoMaila`, ale we własnym celu: dziennik podglądów nie może
 * pokazywać automatu poczty przy pobraniu, kiedy żaden mail nie wychodzi.
 */
export async function emailDoZnakuWodnego(db: PrismaClient, orderId: string, deps: { env?: Record<string, string | undefined> } = {}): Promise<KontaktDoMaila> {
  return kontaktZBazy(db, orderId, 'system:cyfrowe', 'ZNAK_WODNY', deps.env ?? process.env)
}

async function kontaktZBazy(db: PrismaClient, orderId: string, actorId: string, cel: 'MAIL' | 'ZNAK_WODNY', env: Record<string, string | undefined>): Promise<KontaktDoMaila> {
  // paczka dodatkowa (podzamówienie „dośle”) nie ma własnych danych klienta — adresat
  // z zamówienia głównego, jak nabywca faktury w adapterze zapisu wFirmy
  const o = await db.order.findUnique({ where: { id: orderId }, select: { parentOrderId: true } })
  const d = await daneKlienta(db, o?.parentOrderId ?? orderId, { actorId, zakres: 'PELNY', cel, env })
  switch (d.stan) {
    case 'PELNY': {
      const email = d.rekord.email?.trim() ?? ''
      if (!email) return { stan: 'NIGDY', powod: 'brak adresu e-mail w danych klienta' }
      const pierwszy = d.rekord.nabywca?.imieNazwisko?.trim().split(/\s+/)[0] ?? ''
      return { stan: 'OK', email, imie: pierwszy && pierwszy.length <= 40 ? pierwszy : null }
    }
    case 'BRAK':
      return { stan: 'BRAK', powod: 'dane klienta jeszcze niezapisane' }
    case 'BRAK_KLUCZA':
      return { stan: 'BRAK', powod: 'brak klucza szyfrowania danych klientów na tej instancji' }
    case 'USUNIETE':
      return { stan: 'NIGDY', powod: 'dane klienta usunięte (retencja)' }
    case 'BLAD_SZYFRU':
      return { stan: 'NIGDY', powod: 'nie udało się odszyfrować danych klienta' }
    default:
      return { stan: 'NIGDY', powod: 'brak dostępu do danych klienta' }
  }
}

/**
 * Kraj dostawy do PODGLĄDU przesyłki: jawna kolumna `country` (kod ISO bez innych danych, bez odszyfrowania), żeby
 * karta i stanowisko pokazały odmowę modułu krajowego przed „Utwórz przesyłkę”. null = brak rekordu, brak kraju
 * albo dane usunięte; wtedy podgląd nic nie mówi o kraju, a nadanie sprawdza kraj z pełnych danych.
 */
export async function krajDostawyZBazy(db: PrismaClient, orderId: string): Promise<string | null> {
  let r = await db.orderCustomer.findUnique({ where: { orderId }, select: { country: true, purgedAt: true } })
  if (!r) {
    // paczka dodatkowa bez własnego rekordu: kraj z rekordu zamówienia głównego, jak nadanie
    const glowne = await glowneDlaPaczki(db, orderId)
    if (glowne) r = await db.orderCustomer.findUnique({ where: { orderId: glowne }, select: { country: true, purgedAt: true } })
  }
  return r && !r.purgedAt ? (r.country?.trim().toUpperCase() || null) : null
}
