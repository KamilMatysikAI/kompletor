// Filtr „Nabywca” listy faktur: fragment imienia, nazwiska albo nazwy firmy (jawne pole z indeksem trygramów) oraz
// pełny NIP, e-mail, telefon, login albo numer konta Allegro (skróty HMAC) → zamówienia klienta, bez odszyfrowywania rekordów, od najnowszych.
// Uprawnienie `klienci.dane` i wpis w dzienniku podglądów (`cel: WYSZUKIWANIE`, liczba trafień, bez frazy) sprawdza
// i zapisuje `zamowieniaKlienta` (lib/klienci/szukaj-klienta.ts), wspólne z listą zamówień. Fraza przychodzi z tokenu
// w adresie (`nz`, lib/klienci/fraza-token.ts), nie jawnie.
import type { PrismaClient } from '@prisma/client'
import { otworzFraze } from '../klienci/fraza-token'
import { ZAMOWIEN_KLIENTA_MAX, zamowieniaKlienta } from '../klienci/szukaj-klienta'
import type { Env } from '../sekrety'

/** Najwięcej zamówień nabywcy w filtrze (najnowsze). */
export const NABYWCA_ZAMOWIEN_MAX = ZAMOWIEN_KLIENTA_MAX

export const NABYWCA_INNA_FRAZA = 'Wpisz co najmniej 3 litery imienia, nazwiska albo nazwy firmy, albo pełny NIP, e-mail, telefon lub login Allegro nabywcy.'
export const NABYWCA_BEZ_UPRAWNIEN = 'Filtr po nabywcy wymaga dostępu do danych klientów.'
export const NABYWCA_BRAK_KLUCZA = 'Dane klientów są niedostępne (brak klucza szyfrowania na serwerze).'
export const NABYWCA_WYGASLO = 'Filtr po nabywcy wygasł (ważny 2 godziny) albo należy do innej osoby: wpisz nabywcę jeszcze raz.'
export const NABYWCA_OBCIETE = `Nabywca ma ponad ${NABYWCA_ZAMOWIEN_MAX} zamówień: lista obejmuje faktury z najnowszych ${NABYWCA_ZAMOWIEN_MAX}. Starsze znajdziesz dłuższą frazą (np. imię i nazwisko) albo pełnym NIP-em.`

/** `zamowienia`: identyfikatory do filtra listy (pusta lista = nic nie pasuje); `komunikat` dla osoby albo null. */
export async function zamowieniaNabywcy(db: PrismaClient, fraza: string, o: { actorId: string; env?: Env }): Promise<{ zamowienia: string[]; komunikat: string | null }> {
  const w = await zamowieniaKlienta(db, fraza, { actorId: o.actorId, env: o.env, limit: NABYWCA_ZAMOWIEN_MAX })
  // fraza bez liter, która nie jest pełnym NIP-em, e-mailem ani telefonem (np. „12345”), mogła być tylko numerem konta:
  // bez trafień wraca podpowiedź, co wpisać, zamiast pustej listy bez słowa
  if (w.stan === 'OK' && !w.orderIds.length && !w.poNazwie && !w.rodzaje.length) return { zamowienia: [], komunikat: NABYWCA_INNA_FRAZA }
  if (w.stan === 'OK') return { zamowienia: w.orderIds, komunikat: w.obciete ? NABYWCA_OBCIETE : null }
  return { zamowienia: [], komunikat: w.stan === 'INNA_FRAZA' ? NABYWCA_INNA_FRAZA : w.stan === 'BEZ_UPRAWNIEN' ? NABYWCA_BEZ_UPRAWNIEN : NABYWCA_BRAK_KLUCZA }
}

/** Fraza nabywcy z tokenu `nz` (null = zły, cudzy, przeterminowany albo brak klucza). */
export function frazaNabywcy(env: Env, organizationId: string, actorId: string, token: string): string | null {
  return otworzFraze(env, organizationId, actorId, token)
}
