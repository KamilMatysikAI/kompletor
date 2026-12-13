// „Ponowna wysyłka” (A-572 cz. 2c): paczka wróciła do nadawcy, a klient chce ją dostać jeszcze raz za dopłatą. Zamówienie
// źródłowe jest wtedy zawsze wysłane i zwykle zafakturowane, więc kosztu nie da się do niego doliczyć (zmiana kosztu
// dostawy odmawia po zbieraniu, przy dokumencie sprzedaży i przy pobraniu, a korekty faktury w górę ani drugiej faktury
// do zamówienia nie ma). Dlatego ponowna wysyłka to OSOBNE zamówienie ręczne, powiązane ze źródłowym:
//  - dane klienta, adres dostawy, punkt odbioru, przewoźnik, sposób dostawy, prośba o fakturę i waluta ze źródła;
//  - bez pozycji towarowych (towar fizycznie należy do zamówienia źródłowego, więc nic się nie rezerwuje ani nie zdejmuje
//    ze stanu), kwota = koszt wysyłki wpisany w oknie, płatność nieopłacona (nigdy pobranie);
//  - powiązanie lekkie we flagach (`ponownaWysylkaZ`, `ponownaWysylkaNumer`), NIE `parentOrderId` (to paczka tego samego
//    zamówienia: blokuje edycję i bierze fakturę zamówienia głównego);
//  - numer `PW-<numer źródła>-<kod>`; kod wynika z id źródła i klucza z okna, więc podwójne kliknięcie daje to samo
//    zamówienie (najpierw odczyt po numerze, a przy wyścigu dwóch żądań ta sama treść daje DUPLIKAT w rdzeniu). Ponowienie
//    z inną kwotą niż w założonym zamówieniu = odmowa z numerem i kwotą tamtego zamówienia (nie po cichu stara kwota).
//    Flaga powiązania zapisuje się po przyjęciu w osobnej transakcji pod blokadą zamówienia; gdy przerwa między nimi
//    zostawiła zamówienie bez flagi, ponowienie tym samym kluczem przechodzi przyjęcie jeszcze raz (DUPLIKAT, dopisanie
//    danych klienta) i uzupełnia flagę.
// Przyjęcie idzie tą samą drogą co formularz „Dodaj zamówienie” i API (`przyjmijZamowienie` → `ingestOrder`). Formularz i
// publiczne API dalej wymagają co najmniej jednej pozycji: zamówienie bez pozycji powstaje wyłącznie tutaj.
import { createHash } from 'node:crypto'
import type { OrderStatus, PaymentState, PrismaClient } from '@prisma/client'
import { ApiInputError } from '@/lib/api/odpowiedzi'
import { daneKlientaPaczki } from '@/lib/klienci/odczyt'
import type { RekordKlienta } from '@/lib/klienci/rekord'
import { KOMUNIKAT_BRAK_KLUCZA } from '@/lib/klienci/szyfr'
import { numerZamowieniaKlienta } from '@/lib/poczta/wysylka'
import { money } from '@/lib/panel/format'
import { grosze } from '@/lib/rdzen/edycja'
import { lockOrder } from '@/lib/rdzen/przejscia'
import { mergeFlags } from '@/lib/rdzen/rezerwacja'
import { runTx } from '@/lib/rdzen/stan'
import { ValidationError } from '@/lib/rdzen/zamowienia'
import { powodBezPonownejWysylki } from '@/lib/karta/link-platnosci-widok'
import { METODA_DOMYSLNA, przyjmijZamowienie, type ZamowienieOgolne } from './ogolne'
import { zrodloPonownejWysylki } from './ponowna-wysylka-widok'

export * from './ponowna-wysylka-widok'

type Db = PrismaClient
type Env = Record<string, string | undefined>

/** Zdarzenie na zamówieniu źródłowym (dane: id i numer nowego zamówienia). */
export const ZDARZENIE_PONOWNA_WYSYLKA = 'PONOWNA_WYSYLKA_ZALOZONA'
/** Najwyższy koszt ponownej wysyłki w groszach (ta sama granica co kwota linku do płatności). */
export const KOSZT_MAX_GR = 99_999_999
export const KLUCZ_RE = /^[A-Za-z0-9_-]{8,64}$/
const PRZEDROSTEK = 'PW-'

export interface ZlecenieWysylki {
  zrodloId: string
  /** Koszt ponownej wysyłki brutto w groszach (kwota nowego zamówienia). */
  kosztGr: number
  /** Klucz okna (losowy przy otwarciu): to samo kliknięcie dwa razy = to samo zamówienie. */
  klucz: string
  userId: string
  uprawnienia: ReadonlySet<string>
  now?: Date
}

export type WynikPonownejWysylki = { ok: true; orderId: string; numer: string; nowe: boolean } | { ok: false; blad: string }

/** Numer nowego zamówienia: „PW-<numer źródła>-<6 znaków>”, kod z id źródła i klucza okna (deterministyczny). */
export function numerPonownejWysylki(numerZrodla: string, zrodloId: string, klucz: string): string {
  const nr = numerZrodla.replace(/[^A-Za-z0-9_/-]/g, '').slice(0, 40) || 'Z'
  const kod = createHash('sha256').update(`${zrodloId}\u0000${klucz}`, 'utf8').digest('hex').slice(0, 6).toUpperCase()
  return `${PRZEDROSTEK}${nr}-${kod}`
}

/** Rekord klienta dla nowego zamówienia: adres, kontakt, punkt i dane do faktury; bez uwag i problemów źródła. */
function rekordDoKopii(r: RekordKlienta): RekordKlienta {
  return { ...r, uwagiKlienta: null, problemy: [] }
}

/**
 * Zakłada zamówienie ponownej wysyłki do zamówienia `zrodloId` (albo zwraca już założone tym samym kluczem okna).
 * Uprawnienia: dodawanie zamówień i pełne dane klientów (adres przepisujemy ze źródła; odczyt zostaje w dzienniku
 * podglądów jak „Kopiuj dane”). Nie tworzy linku do płatności: to robi karta (lib/karta/link-platnosci.ts).
 */
export async function utworzPonownaWysylke(db: Db, z: ZlecenieWysylki, env: Env = process.env): Promise<WynikPonownejWysylki> {
  if (!z.uprawnienia.has('zamowienia.dodawanie')) return { ok: false, blad: 'Ponowna wysyłka zakłada nowe zamówienie: potrzebne jest uprawnienie do dodawania zamówień.' }
  if (!z.uprawnienia.has('klienci.dane')) return { ok: false, blad: 'Ponowna wysyłka przepisuje adres klienta do nowego zamówienia: potrzebne jest uprawnienie do pełnych danych klientów.' }
  if (!KLUCZ_RE.test(z.klucz)) return { ok: false, blad: 'Okno wygasło: otwórz „Link do płatności” jeszcze raz.' }
  if (!Number.isInteger(z.kosztGr) || z.kosztGr <= 0 || z.kosztGr > KOSZT_MAX_GR) return { ok: false, blad: 'Koszt ponownej wysyłki: kwota większa od zera, najwyżej 999 999,99.' }
  const src = await db.order.findUnique({
    where: { id: z.zrodloId },
    select: { id: true, channel: true, status: true, statusBeforeClarify: true, carrier: true, deliveryMethod: true, currency: true, wantInvoiceNip: true },
  })
  if (!src) return { ok: false, blad: 'Nie ma takiego zamówienia.' }
  if (src.channel === 'ALLEGRO') return { ok: false, blad: 'Ponowna wysyłka z linkiem do płatności nie jest dostępna dla zamówień z Allegro.' }
  if (src.status === 'ANULOWANE') return { ok: false, blad: 'Zamówienie anulowane: ponowna wysyłka nie ma sensu.' }
  if (!src.carrier || src.carrier === 'BEZ_WYSYLKI' || src.carrier === 'BRAK')
    return { ok: false, blad: 'Zamówienie nie ma przewoźnika paczki, więc nie ma czego wysłać ponownie. Gdy klient chce paczkę, załóż zamówienie przez „Dodaj zamówienie”.' }
  // te same warunki co okno karty (odbiór osobisty, paczka jeszcze nie wyszła), także przy wywołaniu z innej ścieżki
  const bezWysylki = powodBezPonownejWysylki(src)
  if (bezWysylki) return { ok: false, blad: bezWysylki }

  const numerZrodla = (await numerZamowieniaKlienta(db, src.id)) ?? src.id
  const numer = numerPonownejWysylki(numerZrodla, src.id, z.klucz)
  // to samo kliknięcie drugi raz: zamówienie już jest (po numerze i powiązaniu ze źródłem), bez drugiego odczytu danych klienta
  const bylo = await zalozone(db, numer)
  if (bylo) {
    const p = zrodloPonownejWysylki(bylo)
    if (p && p.orderId !== src.id) return { ok: false, blad: 'Okno wygasło: otwórz „Link do płatności” jeszcze raz.' }
    if (grosze(bylo.totalGross) !== z.kosztGr) return { ok: false, blad: innaKwota(numer, bylo.totalGross, bylo.currency) }
    if (p) return { ok: true, orderId: bylo.id, numer, nowe: false }
    // bez flagi: przerwa po przyjęciu, przed zapisem powiązania; dalej przyjęcie (DUPLIKAT) i uzupełnienie flagi
  }

  const d = await daneKlientaPaczki(db, src.id, { actorId: z.userId, zakres: 'PELNY', cel: 'KOPIA', env })
  if (d.stan === 'BRAK_KLUCZA') return { ok: false, blad: KOMUNIKAT_BRAK_KLUCZA }
  if (d.stan === 'BEZ_UPRAWNIEN') return { ok: false, blad: 'Ponowna wysyłka przepisuje adres klienta do nowego zamówienia: potrzebne jest uprawnienie do pełnych danych klientów.' }
  if (d.stan !== 'PELNY')
    return { ok: false, blad: 'Zamówienie nie ma danych odbiorcy (brak, usunięte albo nieczytelne), więc nie ma dokąd wysłać paczki. Załóż zamówienie przez „Dodaj zamówienie” i wpisz adres.' }

  const koszt = z.kosztGr / 100
  const wejscie: ZamowienieOgolne = {
    kanal: 'RECZNE',
    numer,
    zrodlo: `Ponowna wysyłka ${numerZrodla}`.slice(0, 80),
    ...(src.currency !== 'PLN' ? { waluta: src.currency } : {}),
    zlozono: null,
    platnosc: 'UNPAID',
    platnoscMetoda: METODA_DOMYSLNA.UNPAID,
    sumaBrutto: koszt,
    dostawa: { sposob: (src.deliveryMethod ?? '').trim().slice(0, 200) || src.carrier, przewoznik: src.carrier, koszt },
    chceFakture: src.wantInvoiceNip && !!d.rekord.faktura,
    klient: rekordDoKopii(d.rekord),
    pozycje: [],
  }
  let orderId: string
  let nowe: boolean
  try {
    const r = await przyjmijZamowienie(db, wejscie, { source: 'panel', actorId: `user:${z.userId}`, env, pierwszeKonto: true, ...(z.now ? { now: z.now } : {}) })
    orderId = r.body.id
    // DUPLIKAT = równoległe żądanie z tym samym kluczem założyło je przed chwilą (albo odzysk flagi wyżej)
    nowe = r.body.outcome === 'NOWE'
  } catch (e) {
    if (e instanceof ValidationError && e.message.startsWith('przewoźnik'))
      return {
        ok: false,
        blad: `Przewoźnik zamówienia nie ma reguły dla zamówień ręcznych, więc nowego zamówienia nie założono. Dodaj regułę tego przewoźnika dla zamówień ręcznych albo dla każdego kanału w Ustawienia → Wysyłka i druk → Przewoźnicy i spróbuj jeszcze raz.`,
      }
    if (e instanceof ApiInputError) {
      // wyścig dwóch żądań z tym samym kluczem i różną kwotą: rdzeń widzi ten sam numer z inną treścią
      const inne = await zalozone(db, numer)
      if (inne && grosze(inne.totalGross) !== z.kosztGr) return { ok: false, blad: innaKwota(numer, inne.totalGross, inne.currency) }
      return { ok: false, blad: `Nowego zamówienia nie założono: ${e.message.replace(/\.$/, '')}.` }
    }
    throw e
  }

  // powiązanie i ślad w historii źródła pod blokadą nowego zamówienia: równoległe żądanie (DUPLIKAT) i odzysk po przerwie
  // widzą flagę zapisaną przez pierwsze i nie dopisują drugiego zdarzenia
  const powiazanie = await runTx(db, async (tx) => {
    const o = await lockOrder(tx, orderId)
    const p = zrodloPonownejWysylki(o)
    if (p) return p.orderId
    await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(o, { ponownaWysylkaZ: src.id, ponownaWysylkaNumer: numerZrodla.slice(0, 100) }) } })
    await tx.orderEvent.create({ data: { orderId: src.id, kind: ZDARZENIE_PONOWNA_WYSYLKA, actorId: `user:${z.userId}`, data: { zamowienie: orderId, numer, kosztGr: z.kosztGr } } })
    return src.id
  })
  if (powiazanie !== src.id) return { ok: false, blad: 'Okno wygasło: otwórz „Link do płatności” jeszcze raz.' }
  return { ok: true, orderId, numer, nowe }
}

/** Zamówienie ponownej wysyłki o tym numerze (kanał ręczny), jeśli już jest. */
function zalozone(db: Db, numer: string) {
  return db.order.findFirst({ where: { channel: 'RECZNE', externalId: numer }, select: { id: true, flags: true, totalGross: true, currency: true } })
}

function innaKwota(numer: string, kwota: { toString(): string }, waluta: string): string {
  return `Zamówienie ponownej wysyłki ${numer} jest już założone na ${money(Number(kwota.toString()), waluta)}. Otwórz jego kartę, żeby utworzyć link, albo zamknij okno i otwórz „Link do płatności” jeszcze raz, żeby założyć nowe z inną kwotą.`
}

/** Zamówienia ponownej wysyłki założone do zamówienia `zrodloId` (najnowsze pierwsze, do 5), do sekcji „Płatność”. */
export async function ponowneWysylkiZamowienia(db: Db, zrodloId: string): Promise<{ id: string; numer: string; status: OrderStatus; paymentState: PaymentState; totalGross: string }[]> {
  const rows = await db.order.findMany({
    where: { channel: 'RECZNE', flags: { path: ['ponownaWysylkaZ'], equals: zrodloId } },
    orderBy: { createdAt: 'desc' },
    take: 5,
    select: { id: true, externalId: true, status: true, paymentState: true, totalGross: true },
  })
  return rows.map((r) => ({ id: r.id, numer: r.externalId, status: r.status, paymentState: r.paymentState, totalGross: r.totalGross.toString() }))
}
