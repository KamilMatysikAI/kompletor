// (R6 przeglądu TwojOMS): wyszukiwanie na liście zamówień z adresu strony → filtry listy. Jedno miejsce dla
// ekranu, eksportu CSV i akcji „na wszystkich stronach”, żeby wszystkie trzy liczyły ten sam zbiór zamówień.
//  - `qz` (jedno pole szukania): fraza zaszyfrowana dla tej osoby (lib/klienci/fraza-token.ts, 2 h). Szukamy po
//    zamówieniach (`q`: numer, numer przesyłki, SKU, EAN, nazwa produktu) i, z uprawnieniem `klienci.dane`, po klientach
//    (lib/klienci/szukaj-klienta.ts): e-mail, telefon, NIP przez skróty HMAC, imię, nazwisko i firma fragmentem po
//    jawnym polu z indeksem, bez odszyfrowania i bez zaznaczania czegokolwiek (jak w BaseLinkerze). Wynik = suma.
//    Flaga `k` w starszych tokenach („także w danych klientów”) nie ma już znaczenia.
//  - 9 cyfr najpierw jako numer zamówienia: gdy trafia w numer, nie szukamy telefonu klienta (bez
//    wpisu w dzienniku przy każdym odświeżeniu).
//  - `q` jawnie (osoba bez `klienci.dane` albo stary link): tylko zamówienia.
//  - `kh`/`kr` i `kf` (linki, pole „Klient”): jak dotąd, sam klient. `kf` z flagą konta (link „Pokaż zamówienia tego
//    klienta” z karty): wyłącznie zamówienia tego kupującego po skrócie loginu w kanale.
import type { PrismaClient } from '@prisma/client'
import { otworzTokenFrazy, zapieczetujFraze } from '../klienci/fraza-token'
import { szukajPoSkrocie } from '../klienci/odczyt'
import { ZAMOWIEN_KLIENTA_MAX, zamowieniaKlienta, zamowieniaKontaKupujacego } from '../klienci/szukaj-klienta'
import type { Env } from '../sekrety'
import { filtryZ, warunkiNumeru, type FiltryListy } from './zamowienia-lista'

type Parametry = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

export interface StanSzukania {
  /** fraza z pola szukania (odszyfrowana) albo `q`; wraca do pola, nigdy do adresu */
  fraza: string | null
  /** zamówień klientów pasujących do frazy (null = po klientach nie szukano) */
  klientow: number | null
  /** zamówień klientów było więcej niż ZAMOWIEN_KLIENTA_MAX: lista ma najnowsze */
  obciete: boolean
  /** komunikat dla osoby (wygasłe wyszukiwanie, brak klucza, brak uprawnienia, za krótka fraza) */
  komunikat: string | null
  /** link `kh`/`kf`: opis wyniku (`konto`: lista zawężona do jednego kupującego, `login` do baneru nad listą) */
  stary: { rodzaj: 'email' | 'telefon' | 'fragment' | 'konto'; ile: number; login?: string } | null
}

export interface KontekstSzukania {
  db: PrismaClient
  actorId: string
  organizationId: string
  canKlient: boolean
  env?: Env
}

const KOMUNIKATY: Record<string, string> = {
  krotka: 'Wpisz co najmniej 3 litery nazwiska albo firmy, e-mail albo telefon.',
  klucz: 'Szukanie po kliencie jest wyłączone: brak klucza danych klientów na tej instalacji (administrator).',
  uprawnienia: 'Szukanie po e-mailu albo telefonie klienta wymaga dostępu do danych klientów (Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia).',
}
const WYGASLO = 'Wyszukiwanie wygasło (ważne 2 godziny) albo należy do innej osoby: wpisz frazę jeszcze raz.'
const CUDZE = 'To wyszukiwanie wymaga dostępu do danych klientów albo należy do innej osoby: wpisz frazę jeszcze raz.'

/** Komunikat z `kb` tylko z własnych kluczy (`?kb=__proto__` nie może dać obiektu do widoku). */
export function komunikatZ(kb: string | undefined): string | null {
  return kb && Object.hasOwn(KOMUNIKATY, kb) ? KOMUNIKATY[kb]! : null
}

/** Adres listy z zamówieniami tylko jednego kupującego (login w tokenie tej osoby, nie jawnie). Rzuca bez klucza danych. */
export function adresZamowienKupujacego(env: Env, organizationId: string, userId: string, login: string): string {
  return `/zamowienia?widok=wszystkie&kf=${encodeURIComponent(zapieczetujFraze(env, organizationId, userId, login, new Date(), { konto: true }))}`
}

/** 9 cyfr: numer zamówienia albo telefon; najpierw sprawdzamy numer. */
async function trafiaWNumer(db: PrismaClient, fraza: string): Promise<boolean> {
  const q = fraza.trim()
  if (!/^\d{9}$/.test(q)) return false
  // także numer zamówienia BL (pomocniczy, ze starych wydruków; numer główny to numer z kanału), żeby nie szukać go jako telefonu
  const o = await db.order.findFirst({ where: { OR: warunkiNumeru(q) }, select: { id: true } })
  return !!o
}

export async function filtryZSzukaniem(sp: Parametry, k: KontekstSzukania): Promise<{ f: FiltryListy; szukanie: StanSzukania }> {
  const f = filtryZ(sp)
  const env = k.env ?? process.env
  const s: StanSzukania = { fraza: f.q ?? null, klientow: null, obciete: false, komunikat: komunikatZ(one(sp.kb)), stary: null }
  const qz = one(sp.qz) ?? ''
  // token bez uprawnienia (link od kolegi, odebrany dostęp) nie znika bez słowa
  if (!k.canKlient) return { f, szukanie: (qz || one(sp.kf)) && !s.komunikat ? { ...s, komunikat: CUDZE } : s }

  if (qz) {
    const t = otworzTokenFrazy(env, k.organizationId, k.actorId, qz)
    if (!t) return { f, szukanie: { ...s, komunikat: WYGASLO } }
    const fraza = t.fraza
    f.q = fraza.slice(0, 100)
    s.fraza = fraza
    const r = (await trafiaWNumer(k.db, fraza)) ? ({ stan: 'INNA_FRAZA' } as const) : await zamowieniaKlienta(k.db, fraza, { actorId: k.actorId, env, limit: ZAMOWIEN_KLIENTA_MAX })
    if (r.stan === 'OK') {
      f.idsKlienta = r.orderIds
      // zero trafień po samej nazwie (fraza to numer albo produkt) nie dopisuje „w tym klientów: 0”
      s.klientow = r.orderIds.length || r.rodzaje.length ? r.orderIds.length : null
      s.obciete = r.obciete
    } else if (r.stan === 'BRAK_KLUCZA') s.komunikat = KOMUNIKATY.klucz!
    return { f, szukanie: s }
  }

  // linki: sam klient (skrót e-maila/telefonu albo zaszyfrowany fragment)
  const skrotKlienta = one(sp.kh) ?? ''
  if (skrotKlienta) {
    const kr = one(sp.kr) === 'email' ? 'email' : 'telefon'
    const w = await szukajPoSkrocie(k.db, kr, skrotKlienta, { actorId: k.actorId })
    f.ids = w.stan === 'OK' ? w.orderIds : []
    if (w.stan === 'OK') s.stary = { rodzaj: kr, ile: w.orderIds.length }
    return { f, szukanie: s }
  }
  const kf = one(sp.kf) ?? ''
  if (kf) {
    const t = otworzTokenFrazy(env, k.organizationId, k.actorId, kf)
    if (!t) return { f, szukanie: { ...s, komunikat: WYGASLO } }
    const fraza = t.fraza
    if (t.konto) {
      const w = await zamowieniaKontaKupujacego(k.db, fraza, { actorId: k.actorId, env, limit: ZAMOWIEN_KLIENTA_MAX })
      f.ids = w.stan === 'OK' ? w.orderIds : []
      if (w.stan === 'OK') return { f, szukanie: { ...s, stary: { rodzaj: 'konto', ile: w.orderIds.length, login: fraza }, obciete: w.obciete } }
      return { f, szukanie: { ...s, komunikat: w.stan === 'BRAK_KLUCZA' ? KOMUNIKATY.klucz! : CUDZE } }
    }
    const fr = await zamowieniaKlienta(k.db, fraza, { actorId: k.actorId, env, limit: ZAMOWIEN_KLIENTA_MAX })
    f.ids = fr.stan === 'OK' ? fr.orderIds : []
    s.fraza = fraza
    if (fr.stan === 'OK') {
      s.stary = { rodzaj: 'fragment', ile: fr.orderIds.length }
      s.obciete = fr.obciete
    }
  }
  return { f, szukanie: s }
}
