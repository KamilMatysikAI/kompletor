// Kod karty zamówienia na stanowisku pakowania. Czyste funkcje — testy w kod.test.ts.
// Treść kodu buduje lib/wydruki (kodKarty: SD48213/1, dosyłka SD48213-2/1); tu: odczyt skanu z tolerancją na to,
// co dokleja czytnik, i zamiana zamówienia na kod karty (przedrostek konta + numer liczbowy).
import type { Channel } from '@prisma/client'
import { channelPrefix, shortExternalId } from '@/lib/panel/format'
import { kodKarty, odczytajKodKarty, type NumerZamowienia } from '@/lib/wydruki'

/** Kod karty po odczycie: kod zamówienia bez numeru wydruku (klucz rejestru wydruków) i numer wydruku. */
export interface SkanKarty {
  /** Np. „SD48213” albo „SD48213-2” (dosyłka) — `OrderCardPrint.orderCode`. */
  kodZamowienia: string
  numerWydruku: number
  zamowienie: NumerZamowienia
}

const MAX_SKANU = 64

/**
 * Odczyt tego, co przyszło z czytnika (albo wpisane ręcznie). Czytnik bywa ustawiony różnie: identyfikator AIM
 * („]C1”), znaki sterujące (Enter, Tab, GS), spacje nierozdzielające, ręcznie przepisany numer z karty
 * „SD 48213-2 / 1”. Wszystko poza tym wzorem = null (nieznany kod), bez zgadywania.
 */
export function odczytajSkan(tekst: string): SkanKarty | null {
  if (typeof tekst !== 'string' || tekst.length > MAX_SKANU * 4) return null
  const czysty = tekst
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f​-‍⁠﻿]/g, '')
    .trim()
    .replace(/^\]C\d/i, '')
    .replace(/\s+/g, '')
  if (!czysty || czysty.length > MAX_SKANU) return null
  const k = odczytajKodKarty(czysty)
  if (!k || !Number.isSafeInteger(k.numerWydruku) || k.numerWydruku > 1_000_000) return null
  // kod sklejany tak samo jak przy wydruku: „SD0048213” to inny numer niż „SD48213”, nic nie obcinamy;
  // numer wydruku 0 albo podzamówienie 0 = kod, którego system nie drukuje → null
  let pelny: string
  try {
    pelny = kodKarty(k.zamowienie, k.numerWydruku)
  } catch {
    return null
  }
  return { kodZamowienia: pelny.slice(0, pelny.lastIndexOf('/')), numerWydruku: k.numerWydruku, zamowienie: k.zamowienie }
}

/** Kod zamówienia do rejestru wydruków (kod karty bez „/<numer wydruku>”); rzuca wyjątek jak kodKarty. */
export function kodZamowieniaKarty(z: NumerZamowienia): string {
  const k = kodKarty(z, 1)
  return k.slice(0, k.lastIndexOf('/'))
}

/**
 * Przedrostek kanału do kodu kreskowego: ten sam co w panelu (channelPrefix), ale wyłącznie litery A–Z, bo kod
 * karty nie przyjmuje innych znaków („RĘ” → „RE”). Pusty wynik → „X”.
 */
export function przedrostekKodu(channel: Channel, accountName: string | null | undefined): string {
  const p = channelPrefix(channel, accountName)
    .normalize('NFKD')
    .replace(/Ł/g, 'L')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
  return p || 'X'
}

/** Źródło numeru do kodu karty; `cardNo` i `blOrderId` to dodatkowe numery zamówienia, nie numery z kanału. */
export interface NumerZrodlowyKarty {
  externalId: string
  channelNumber?: string | null
  /** Numer karty nadany przez Kompletor (Order.cardNo), gdy zamówienie nie ma numeru liczbowego z kanału ani BL. */
  cardNo?: number | null
  blOrderId?: number | null
}

const liczbaZKanalu = (v: string | null | undefined) => (v && /^\d{1,18}$/.test(v.trim()) ? v.trim() : null)

/** Czy zamówienie ma numer liczbowy z kanału (id albo numer w kanale) — wtedy numer karty Kompletora nie jest potrzebny. */
export function maNumerLiczbowyZKanalu(z: Pick<NumerZrodlowyKarty, 'externalId' | 'channelNumber'>): boolean {
  return !!(liczbaZKanalu(z.externalId) ?? liczbaZKanalu(z.channelNumber))
}

/**
 * Numer liczbowy do kodu kreskowego karty (sam kod, nie numer na wydruku: ten jest numerem z kanału). Kod karty
 * przyjmuje same cyfry (lib/wydruki), a nie każdy kanał ma liczbowy identyfikator (Allegro: UUID, Empik „…-A”).
 * Kolejność: id z kanału, gdy liczbowy (sklep Woo) → numer zamówienia w kanale z cienia (numeracja wtyczki Woo) →
 * numer karty nadany przez Kompletor (Order.cardNo) → numer zamówienia w BaseLinkerze (zamówienia sprzed 30.11).
 * `cardNo` powstaje tylko dla zamówienia bez numeru z kanału i bez BL (numer-karty.ts), więc zamówienie wydrukowane
 * raz z numerem BL zostaje przy nim, a raz z numerem Kompletora — przy nim (kod się nie zmienia, gdy BL dopisze numer
 * później). Brak każdego = null: numer nada pierwszy wydruk karty.
 */
export function numerDoKarty(z: NumerZrodlowyKarty): string | null {
  return (
    liczbaZKanalu(z.externalId) ??
    liczbaZKanalu(z.channelNumber) ??
    (z.cardNo && z.cardNo > 0 ? String(z.cardNo) : null) ??
    (z.blOrderId && z.blOrderId > 0 ? String(z.blOrderId) : null)
  )
}

/**
 * Numer zamówienia do karty i listy wysyłkowej — jedna reguła dla stanowiska i kolejki pakowania.
 * `numerZrodlowy` = zamówienie nadrzędne dosyłki albo samo zamówienie; `podzamowienie` tylko dla dosyłki.
 * Null = bez numeru liczbowego (wtedy karty nie ma; ekran pokazuje id z kanału).
 */
export function numerKartyZamowienia(z: {
  channel: Channel
  nazwaKonta: string | null | undefined
  numerZrodlowy: NumerZrodlowyKarty
  podzamowienie: number | null
}): NumerZamowienia | null {
  const numer = numerDoKarty(z.numerZrodlowy)
  return numer ? { przedrostek: przedrostekKodu(z.channel, z.nazwaKonta), numer, podzamowienie: z.podzamowienie } : null
}

/** Id z kanału bez numeru liczbowego (Empik z sufiksem): w całości, skrócony tylko UUID Allegro (uwaga właściciela 28.10). */
const numerEkranowy = (id: string) => (id.length > 24 ? shortExternalId(id) : id)

/**
 * Numer zamówienia na ekranie stanowiska, karcie i liście wysyłkowej: numer widoczny w kanale (Woo z numeracją wtyczki),
 * inaczej id z kanału (Empik „40102452771670-A” w całości, UUID Allegro skrócony). Jak tytuł karty w panelu
 * (lib/karta/opis.ts numerKarty); numer BL i numer karty Kompletora są tylko w kodzie kreskowym.
 */
export function numerZKanalu(channelNumber: string | null | undefined, externalId: string): string {
  return channelNumber?.trim() || numerEkranowy(externalId)
}

