// Link do płatności online w automatycznych mailach o płatności (A-572 cz. 2b): „Brak płatności” i „Nieudana płatność
// online” dostają przycisk „Zapłać za zamówienie”, gdy moduł PayU firmy jest gotowy. Wysyłka maila nigdy nie stoi na
// linku: każdy powód (moduł wyłączony, pobranie, Allegro, inna waluta, błąd bazy) = mail bez przycisku, a błąd trafia
// do logu (bez danych klienta: tylko id zamówienia i powód). Dane do przelewu zostają w treści maila obok przycisku.
//
// Idempotencja: `linkDoMailaOPlatnosci` w jednej transakcji z blokadą zamówienia bierze aktywny link albo zakłada
// jeden nowy, więc ponowienie wysyłki (RETRY, CZEKA) i równoległy przebieg poczty nie mnożą linków.
import type { PrismaClient } from '@prisma/client'
import type { Env } from '../sekrety'
import { modulPayuGotowy } from './konfiguracja'
import { AKTOR_POCZTY, linkDoMailaOPlatnosci } from './link'

export interface LinkWMailu {
  /** Adres dla klienta (`/zaplac/<token>`). */
  adres: string
  /** Kwota linku w groszach: kwota do zapłaty po odjęciu wpłat (mail pokazuje tę samą kwotę). */
  kwotaGr: number
}

export interface OpcjeLinkuWMailu {
  env?: Env
  now?: Date
  /** Zapis powodu, gdy link nie powstał przez błąd (domyślnie console.error); zwykłe pominięcia są ciche. */
  log?: (wiadomosc: string) => void
}

/** Tytuł linku zakładanego przez automat (widać go na stronie płatności i w PayU). */
export function tytulLinkuMaila(numerZamowienia: string): string {
  return `Płatność za zamówienie ${numerZamowienia}`.slice(0, 200)
}

/**
 * Link do maila o płatności albo null (mail bez przycisku). Nigdy nie rzuca: błąd odczytu ustawień, bazy albo
 * szyfrowania to null i wpis w logu. Link bez adresu dla klienta (instancja bez APP_PUBLIC_URL i PANEL_URL) = null.
 */
export async function linkWMailuOPlatnosci(db: PrismaClient, o: { id: string; numer: string }, opcje: OpcjeLinkuWMailu = {}): Promise<LinkWMailu | null> {
  const log = opcje.log ?? ((m: string) => console.error(m))
  try {
    if (!(await modulPayuGotowy(db))) return null
    const r = await linkDoMailaOPlatnosci(db, { orderId: o.id, tytul: tytulLinkuMaila(o.numer), actorId: AKTOR_POCZTY }, opcje.env ?? process.env, opcje.now ?? new Date())
    if (!r.ok) {
      if (r.rodzaj === 'BLAD') log(`[platnosci-online] mail o płatności bez linku (zamówienie ${o.id}): ${r.powod}`)
      return null
    }
    if (!r.link.adres) {
      log(`[platnosci-online] mail o płatności bez linku (zamówienie ${o.id}): brak adresu publicznego albo klucza głównego`)
      return null
    }
    return { adres: r.link.adres, kwotaGr: r.link.kwotaGr }
  } catch (e) {
    const kod = (e as { code?: unknown } | null)?.code
    log(`[platnosci-online] mail o płatności bez linku (zamówienie ${o.id}): ${e instanceof Error ? e.name : 'błąd'}${typeof kod === 'string' && /^[A-Z0-9_]{1,20}$/.test(kod) ? ` ${kod}` : ''}`)
    return null
  }
}
