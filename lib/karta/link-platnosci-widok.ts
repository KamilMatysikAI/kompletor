// „Link do płatności” na karcie (A-572 cz. 2a): część bez bazy, wspólna dla serwera (lib/karta/link-platnosci.ts,
// dane karty) i okna w przeglądarce (app/(panel)/zamowienia/[id]/link-platnosci.tsx). Bez importów serwerowych.
import type { Channel, OrderStatus, PaymentState } from '@prisma/client'
import type { LinkNaKarcie } from '@/lib/platnosci-online/link'
import type { PowiazanieWysylki } from '@/lib/zamowienia/ponowna-wysylka-widok'
import type { Rozliczenie } from './platnosci'

export type WyborLinku = 'DOPLATA' | 'CALOSC' | 'WYSYLKA'
export const WYBORY_LINKU: readonly WyborLinku[] = ['DOPLATA', 'CALOSC', 'WYSYLKA']

/** Waluta, w której karta pokazuje przycisk (punkt płatności PayU firmy rozlicza złotówki). */
export const WALUTA_LINKU = 'PLN'

/**
 * Czy zamówienie w ogóle może dostać link z karty (bez trybu konta i uprawnień osoby, te są przy przycisku).
 * null = może; tekst = powód ukrycia (do testów i do odmowy akcji serwera, gdyby ktoś wysłał formularz ręcznie).
 */
export function powodBezLinku(o: { channel: Channel; status: OrderStatus; paymentState: PaymentState }, waluta: string): string | null {
  if (o.channel === 'ALLEGRO') return 'Link do płatności nie jest dostępny dla zamówień z Allegro.'
  if (o.status === 'ANULOWANE') return 'Zamówienie anulowane: link do płatności nie ma sensu.'
  // pobranie (A-572 cz. 2c): przycisk zostaje, bo zwróconą paczkę pobraniową też da się nadać ponownie za dopłatą
  // (osobne zamówienie, opłacone linkiem); „Do dopłaty” i „Cała kwota” są wtedy nieaktywne (`powodTylkoWysylka`)
  if (waluta !== WALUTA_LINKU) return 'Link do płatności działa tylko dla zamówień w złotówkach.'
  return null
}

/** Pobranie: klient płaci kurierowi, więc link tylko na ponowną wysyłkę. null = „Do dopłaty” i „Cała kwota” możliwe. */
export function powodTylkoWysylka(o: { paymentState: PaymentState }): string | null {
  return o.paymentState === 'COD' ? 'Zamówienie za pobraniem: klient płaci kurierowi.' : null
}

/** Statusy, w których paczka już wyszła do klienta (ponowna wysyłka ma sens). */
const PO_WYSYLCE: readonly OrderStatus[] = ['WYSLANE', 'ODEBRANE', 'REKLAMACJA']

/**
 * „Ponowna wysyłka” (osobne zamówienie na koszt nadania zwróconej paczki): tylko paczka, która już wyszła (wysłane,
 * odebrane, reklamacja; „Do wyjaśnienia” według statusu sprzed wyjaśnienia), z przewoźnikiem paczki (nie odbiór osobisty
 * ani sama usługa). null = wybór możliwy.
 */
export function powodBezPonownejWysylki(o: { status: OrderStatus; statusBeforeClarify: OrderStatus | null; carrier: string | null }): string | null {
  const status = o.status === 'DO_WYJASNIENIA' ? o.statusBeforeClarify : o.status
  if (!o.carrier || o.carrier === 'OSOBISTY' || o.carrier === 'BEZ_WYSYLKI' || o.carrier === 'BRAK') return 'Zamówienie bez paczki do nadania (odbiór osobisty albo sama usługa).'
  if (!status || !PO_WYSYLCE.includes(status)) return 'Ponowna wysyłka jest dla paczki, która już wyszła i wróciła (zamówienie wysłane albo odebrane).'
  return null
}

/** Kwoty wyborów okna z rozliczenia karty (grosze); 0 = wybór nieaktywny. */
export interface KwotyLinku {
  /** „Do dopłaty”: różnica przy zamówieniu opłaconym (np. domówiony towar, doliczony koszt). */
  doplataGr: number
  /** „Cała kwota”: do zapłaty po odjęciu wpłat przy zamówieniu nieopłaconym. */
  caloscGr: number
  /** Wybór zaznaczony na starcie: dopłata przy opłaconym z różnicą, cała kwota przy nieopłaconym, inaczej ponowna wysyłka. */
  domyslny: WyborLinku
}

export function kwotyLinku(paymentState: PaymentState, r: Pick<Rozliczenie, 'roznicaGr'>): KwotyLinku {
  const oplacone = paymentState === 'PAID' || paymentState === 'COD' // jak isPaid w rdzeniu (bez importu serwerowego)
  // pobranie: kwotę pobiera kurier, link tylko na ponowną wysyłkę
  const doplataGr = paymentState !== 'COD' && oplacone && r.roznicaGr > 0 ? r.roznicaGr : 0
  const caloscGr = !oplacone && r.roznicaGr > 0 ? r.roznicaGr : 0
  return { doplataGr, caloscGr, domyslny: doplataGr > 0 ? 'DOPLATA' : caloscGr > 0 ? 'CALOSC' : 'WYSYLKA' }
}

/** Tytuł płatności podpowiadany w oknie (osoba może go zmienić); numer = numer zamówienia widziany przez klienta. */
export function tytulDomyslny(wybor: WyborLinku, numer: string | null): string {
  const nr = numer ? ` ${numer}` : ''
  if (wybor === 'DOPLATA') return `Dopłata do zamówienia${nr}`
  if (wybor === 'WYSYLKA') return `Ponowna wysyłka zamówienia${nr}`
  return `Płatność za zamówienie${nr}`
}

/** Dane sekcji „Płatność” dla linku (w DaneKarty). `gotowy` = moduł PayU firmy włączony i kompletny. */
export interface LinkPlatnosciKarty {
  gotowy: boolean
  /** null = zamówienie może dostać link; tekst = przycisk ukryty (Allegro, anulowane, pobranie, waluta). */
  powodUkrycia: string | null
  kwoty: KwotyLinku
  numer: string | null
  aktywny: LinkNaKarcie | null
  /** Wcześniejsze linki zamówienia (bez aktywnego), najnowsze pierwsze. */
  historia: LinkNaKarcie[]
  /** null = „Do dopłaty” i „Cała kwota” możliwe; tekst = nieaktywne (pobranie). */
  powodTylkoWysylka: string | null
  /** null = „Ponowna wysyłka” możliwa; tekst = nieaktywna (paczka jeszcze nie wyszła, odbiór osobisty). */
  powodBezWysylki: string | null
  /** Zamówienia ponownej wysyłki założone do tego zamówienia (najnowsze pierwsze) z ich linkiem do płatności. */
  ponowne: PonownaWysylkaNaKarcie[]
  /** To zamówienie jest ponowną wysyłką innego: id i numer źródła. */
  zrodlo: PowiazanieWysylki | null
}

/** Zamówienie ponownej wysyłki w sekcji „Płatność” zamówienia źródłowego. */
export interface PonownaWysylkaNaKarcie {
  id: string
  numer: string
  status: OrderStatus
  paymentState: PaymentState
  /** Aktywny link, a bez niego ostatni (opłacony, anulowany, po terminie); null = link jeszcze nie powstał. */
  link: LinkNaKarcie | null
}

/** Nowe zamówienie ponownej wysyłki (sukces i odmowa linku po założeniu zamówienia). */
export interface ZamowieniePonownej {
  orderId: string
  numer: string
}

export type WynikLinkuKarty = { ok: true; adres: string | null; kwotaGr: number; ponowna?: ZamowieniePonownej } | { ok: false; blad: string; ponowna?: ZamowieniePonownej }

