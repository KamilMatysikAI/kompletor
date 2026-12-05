// Retencja danych klienta. Termin `OrderCustomer.retainUntil`:
//  - zamówienie z fakturą: koniec roku wystawienia faktury + `retencjaZFakturaLat` (domyślnie 5);
//  - bez faktury: dostarczenie albo anulowanie + `retencjaBezFakturyMiesiecy` (domyślnie 36; rękojmia, reklamacje);
//  - zamówienie otwarte, otwarty zwrot albo reklamacja: brak terminu (null) — dane zostają, dopóki sprawa trwa.
// Obie wartości domyślne do potwierdzenia przez księgową. Termin liczy zapis rekordu, a przebieg dobowy
// (zadanie workera `klienci-retencja`) przelicza go dla wszystkich wpisów: faktura, zwrot i anulowanie zmieniają termin
// najpóźniej w ciągu doby, bez wpinania się w kod faktur i zwrotów (inne zadania).
// Tryb `RAPORT` (domyślny) tylko liczy wpisy po terminie dla ekranu Ustawienia → Dane klientów. `USUWAJ` (włącza osoba
// z uprawnieniem `ustawienia`) nadpisuje szyfrogram pustym rekordem, zeruje skróty i ustawia `purgedAt`, w partiach,
// z błędem per rekord; jeden wiersz AuditLog `KLIENT_USUNIECIE` na przebieg (same liczby).
// Paczki dodatkowe (dosyłki, paczki z podziału) niosą kopię danych odbiorcy zamówienia głównego. Gdy główne ma dane
// usunięte, kopia paczki idzie za nim (tylko w trybie `USUWAJ`; `RAPORT` ją liczy), chyba że paczka sama ma powód,
// żeby dane zostały: własna faktura w okresie przechowywania, otwarty zwrot albo reklamacja (te same reguły co dla
// zamówienia) albo paczka w realizacji. Paczka niewysłana i nieanulowana zachowuje dane odbiorcy, bo bez nich nie da
// się jej nadać; kopia odchodzi w pierwszym przebiegu po wysyłce albo anulowaniu.
import { ETYKIETA_USUNIETA } from './etykieta'
import { Prisma, type OrderStatus, type PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import type { Env } from '../sekrety'
import { PUSTY_REKORD } from './rekord'
import { kluczeKlientowZEnv, zaszyfrujKlienta } from './szyfr'
import { BEZ_TRESCI } from './tresc-faktury'
import { rodzinaZamowienia, usunWiadomosciZamowienia } from './wiadomosc'
import { ustawieniaKlientow, type UstawieniaKlientow } from './ustawienia'

export const RETENCJA_JOB = 'klienci-retencja'
export const USUNIECIE_AUDIT = 'KLIENT_USUNIECIE'

const KONCOWE: ReadonlySet<OrderStatus> = new Set<OrderStatus>(['ODEBRANE', 'ANULOWANE'])
const ZWROT_OTWARTY = ['ZGLOSZONY', 'PRZYJETY', 'KOREKTA'] as const
/** Paczka wysłana albo anulowana: dopiero wtedy jej kopia danych odbiorcy może iść za zamówieniem głównym. */
const PACZKA_ZAMKNIETA: ReadonlySet<OrderStatus> = new Set<OrderStatus>(['WYSLANE', 'ODEBRANE', 'ANULOWANE'])

export interface FaktyRetencji {
  /** Data wystawienia pierwszej faktury zamówienia (wFirma przez Kompletor, BL w cieniu, KSeF z numerem); null = brak. */
  fakturaAt: Date | null
  status: OrderStatus
  /** Chwila dostarczenia albo anulowania (ostatnia zmiana zamówienia w stanie końcowym). */
  koniecAt: Date | null
  otwartySpor: boolean
}

/** Termin retencji z faktów; null = bez terminu (sprawa otwarta). Czysta funkcja. */
export function terminRetencji(f: FaktyRetencji, u: Pick<UstawieniaKlientow, 'retencjaZFakturaLat' | 'retencjaBezFakturyMiesiecy'>): Date | null {
  if (f.otwartySpor) return null
  if (f.fakturaAt) return new Date(Date.UTC(f.fakturaAt.getUTCFullYear() + u.retencjaZFakturaLat + 1, 0, 1)) // od końca roku faktury
  if (!KONCOWE.has(f.status) || !f.koniecAt) return null
  const d = new Date(f.koniecAt)
  d.setUTCMonth(d.getUTCMonth() + u.retencjaBezFakturyMiesiecy)
  return d
}

/** Koniec okresu przechowywania danych do faktury, bez względu na otwartą sprawę; null = zamówienie bez faktury. */
function terminFaktury(f: FaktyRetencji, u: Pick<UstawieniaKlientow, 'retencjaZFakturaLat' | 'retencjaBezFakturyMiesiecy'>): Date | null {
  return f.fakturaAt ? terminRetencji({ ...f, otwartySpor: false }, u) : null
}

/** Fakty retencji zamówień (jedno zapytanie na rodzaj, bez danych klientów). */
export async function faktyRetencji(db: PrismaClient, orderIds: readonly string[]): Promise<Map<string, FaktyRetencji>> {
  const ids = [...new Set(orderIds)]
  if (!ids.length) return new Map()
  const [orders, inv, ksef, ret] = await Promise.all([
    db.order.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, updatedAt: true, blOrderId: true } }),
    db.invoiceAttempt.findMany({ where: { orderId: { in: ids }, state: 'ISSUED' }, select: { orderId: true, updatedAt: true } }),
    db.ksefInvoiceDraft.findMany({ where: { orderId: { in: ids }, numer: { not: null } }, select: { orderId: true, updatedAt: true } }),
    db.return.findMany({ where: { orderId: { in: ids }, status: { in: [...ZWROT_OTWARTY] } }, select: { orderId: true } }),
  ])
  const bl = orders.flatMap((o) => (o.blOrderId ? [o.blOrderId] : []))
  const blInv = bl.length ? await db.blInvoiceSnapshot.findMany({ where: { blOrderId: { in: bl } }, select: { blOrderId: true, dateAdd: true } }) : []
  const pierwsza = new Map<string, Date>()
  const dodaj = (id: string, d: Date) => {
    const x = pierwsza.get(id)
    if (!x || d < x) pierwsza.set(id, d)
  }
  for (const i of inv) dodaj(i.orderId, i.updatedAt)
  for (const k of ksef) dodaj(k.orderId, k.updatedAt)
  const poBl = new Map(orders.filter((o) => o.blOrderId).map((o) => [o.blOrderId!, o.id]))
  for (const b of blInv) if (poBl.has(b.blOrderId)) dodaj(poBl.get(b.blOrderId)!, b.dateAdd)
  const spor = new Set(ret.map((r) => r.orderId))
  return new Map(
    orders.map((o) => [
      o.id,
      { fakturaAt: pierwsza.get(o.id) ?? null, status: o.status, koniecAt: KONCOWE.has(o.status) ? o.updatedAt : null, otwartySpor: spor.has(o.id) || o.status === 'REKLAMACJA' },
    ]),
  )
}

/** Termin dla jednego zamówienia (zapis rekordu). */
export async function terminDlaZamowienia(db: PrismaClient, orderId: string, u?: UstawieniaKlientow): Promise<Date | null> {
  const f = (await faktyRetencji(db, [orderId])).get(orderId)
  if (!f) return null
  return terminRetencji(f, u ?? (await ustawieniaKlientow(db)))
}

/**
 * Rodzina zamówienia dla usunięcia danych klienta: zamówienie główne i wszystkie jego paczki dodatkowe (dosyłki, paczki z
 * podziału), także gdy wywołanie przychodzi z karty paczki. To ten sam klient, a paczka niesie kopię jego danych odbiorcy.
 */
export async function rodzinaKlienta(db: PrismaClient, orderId: string): Promise<string[]> {
  return rodzinaZamowienia(db, await glowneZamowienie(db, orderId))
}

/** Zamówienie główne rodziny (to samo zamówienie, gdy nie jest paczką dodatkową). */
export async function glowneZamowienie(db: PrismaClient, orderId: string): Promise<string> {
  let glowne = orderId
  // w górę do zamówienia głównego; limit poziomów chroni przed cyklem w danych
  for (let i = 0; i < 10; i++) {
    const o = await db.order.findUnique({ where: { id: glowne }, select: { parentOrderId: true } })
    if (!o?.parentOrderId || o.parentOrderId === glowne) break
    glowne = o.parentOrderId
  }
  return glowne
}

/**
 * Czy rodzina zamówienia (główne i paczki dodatkowe) ma fakturę, której okres przechowywania trwa (blokada ręcznego
 * usunięcia na żądanie z RODO art. 17; usunięcie obejmuje całą rodzinę, więc blokuje faktura każdego z jej zamówień).
 */
export async function fakturaWOkresie(db: PrismaClient, orderId: string, now = new Date()): Promise<{ blokada: boolean; do: Date | null }> {
  const u = await ustawieniaKlientow(db)
  const f = await faktyRetencji(db, await rodzinaKlienta(db, orderId))
  let najpozniej: Date | null = null
  for (const x of f.values()) {
    const t = terminFaktury(x, u)
    if (!t) continue
    if (!najpozniej || t > najpozniej) najpozniej = t
  }
  return najpozniej ? { blokada: najpozniej > now, do: najpozniej } : { blokada: false, do: null }
}

/**
 * „Usuń dane klienta” (RODO art. 17) z karty zamówienia albo paczki dodatkowej: dane całej rodziny (główne i wszystkie
 * paczki), bo to ten sam klient. Blokadę fakturą sprawdza wywołujący (`fakturaWOkresie`, też dla całej rodziny).
 */
export async function usunDaneRodziny(db: PrismaClient, env: Env, orderId: string, now: Date): Promise<{ usuniete: number; bledy: number; glowne: string }> {
  const glowne = await glowneZamowienie(db, orderId)
  const r = await usunDaneKlientow(db, env, { where: { purgedAt: null, orderId: { in: await rodzinaZamowienia(db, glowne) } }, now })
  return { ...r, glowne }
}

/**
 * Kopie danych odbiorcy na paczkach dodatkowych, których zamówienie główne ma już dane usunięte (retencja, RODO),
 * także kopie sprzed tej zasady. Zostaje paczka w realizacji, z własną fakturą w okresie przechowywania albo z otwartym
 * zwrotem lub reklamacją (nagłówek pliku). Paczka bez głównego rekordu (zamówienie główne bez danych klienta) zostaje
 * ze swoim terminem. `usuwaj: false` (tryb RAPORT) tylko liczy: `doUsuniecia` = kopie, które usunąłby tryb USUWAJ.
 */
export async function usunKopiePaczek(
  db: PrismaClient,
  env: Env,
  now: Date,
  o: { usuwaj: boolean; partia?: number; u?: UstawieniaKlientow },
): Promise<{ doUsuniecia: number; usuniete: number; bledy: number }> {
  const partia = o.partia ?? 200
  const u = o.u ?? (await ustawieniaKlientow(db))
  let doUsuniecia = 0
  let usuniete = 0
  let bledy = 0
  let po: string | undefined
  for (;;) {
    const paczki = await db.order.findMany({
      // kopia już po własnym terminie należy do zwykłego przebiegu (i jego licznika), nie do tego
      where: { parentOrderId: { not: null }, customer: { is: { purgedAt: null, OR: [{ retainUntil: null }, { retainUntil: { gte: now } }] } }, ...(po ? { id: { gt: po } } : {}) },
      orderBy: { id: 'asc' },
      take: partia,
      select: { id: true, parentOrderId: true },
    })
    if (!paczki.length) break
    po = paczki.at(-1)!.id
    const glowne = await db.orderCustomer.findMany({ where: { orderId: { in: [...new Set(paczki.map((p) => p.parentOrderId!))] }, purgedAt: { not: null } }, select: { orderId: true } })
    const usunieteGlowne = new Set(glowne.map((g) => g.orderId))
    const kandydaci = paczki.filter((p) => usunieteGlowne.has(p.parentOrderId!)).map((p) => p.id)
    if (!kandydaci.length) continue
    const f = await faktyRetencji(db, kandydaci)
    const ids = kandydaci.filter((id) => {
      const x = f.get(id)
      if (!x || !PACZKA_ZAMKNIETA.has(x.status) || x.otwartySpor) return false
      const t = terminFaktury(x, u)
      return !t || t <= now
    })
    doUsuniecia += ids.length
    if (!ids.length || !o.usuwaj) continue
    const r = await usunDaneKlientow(db, env, { where: { purgedAt: null, orderId: { in: ids } }, now, partia })
    usuniete += r.usuniete
    bledy += r.bledy
  }
  return { doUsuniecia, usuniete, bledy }
}

export interface WynikRetencji {
  tryb: 'RAPORT' | 'USUWAJ'
  przeliczone: number
  poTerminie: number
  usuniete: number
  bledy: number
  /** Kopie danych odbiorcy na paczkach za usuniętym głównym: RAPORT = do usunięcia, USUWAJ = usunięte. */
  kopiePaczek: number
}

/**
 * Przebieg dobowy dla firmy klienta `db`: przelicza terminy wszystkich nieusuniętych wpisów (partiami), liczy wpisy
 * po terminie i — tylko w trybie USUWAJ — usuwa ich dane. Błąd jednego rekordu nie zatrzymuje przebiegu.
 */
export async function przebiegRetencji(db: PrismaClient, env: Env, opts: { now?: Date; partia?: number; actorId?: string } = {}): Promise<WynikRetencji> {
  const now = opts.now ?? new Date()
  const partia = Math.max(1, Math.min(opts.partia ?? 200, 1000))
  const u = await ustawieniaKlientow(db)
  let przeliczone = 0
  let po: string | undefined
  for (;;) {
    const rows = await db.orderCustomer.findMany({ where: { purgedAt: null, ...(po ? { id: { gt: po } } : {}) }, orderBy: { id: 'asc' }, take: partia, select: { id: true, orderId: true, retainUntil: true } })
    if (!rows.length) break
    po = rows.at(-1)!.id
    const f = await faktyRetencji(db, rows.map((r) => r.orderId))
    for (const r of rows) {
      const fr = f.get(r.orderId)
      const t = fr ? terminRetencji(fr, u) : null
      if ((t?.getTime() ?? null) !== (r.retainUntil?.getTime() ?? null)) {
        await db.orderCustomer.update({ where: { id: r.id }, data: { retainUntil: t } })
        przeliczone++
      }
    }
  }
  const poTerminie = await db.orderCustomer.count({ where: { purgedAt: null, retainUntil: { lt: now } } })
  let usuniete = 0
  let bledy = 0
  if (u.trybRetencji === 'USUWAJ' && poTerminie > 0) {
    const r = await usunDaneKlientow(db, env, { where: { purgedAt: null, retainUntil: { lt: now } }, now, partia })
    usuniete = r.usuniete
    bledy = r.bledy
    if (usuniete || bledy)
      await db.auditLog.create({ data: { entity: USUNIECIE_AUDIT, entityId: 'retencja', actorId: opts.actorId ?? 'system:klienci-retencja', after: { powod: 'RETENCJA', liczba: usuniete, bledy } } })
  }
  // kopie odbiorcy na paczkach dodatkowych idą za zamówieniem głównym tylko w trybie USUWAJ; RAPORT je liczy
  const usuwaj = u.trybRetencji === 'USUWAJ'
  const kopie = await usunKopiePaczek(db, env, now, { usuwaj, partia, u })
  if (kopie.usuniete || kopie.bledy)
    await db.auditLog.create({ data: { entity: USUNIECIE_AUDIT, entityId: 'retencja', actorId: opts.actorId ?? 'system:klienci-retencja', after: { powod: 'PACZKI_ZA_GLOWNYM', liczba: kopie.usuniete, bledy: kopie.bledy } } })
  const kopiePaczek = usuwaj ? kopie.usuniete : kopie.doUsuniecia
  // statystyka ekranu: kopie czekające na usunięcie są „po terminie”, usunięte wliczają się do „usunięto”
  const zostalo = poTerminie - usuniete + (kopie.doUsuniecia - kopie.usuniete)
  const cur = await db.customerDataSettings.findFirst({ select: { organizationId: true } })
  const stat = { ostatniPrzebiegAt: now, ostatniPoTerminie: zostalo, ostatnioUsunieto: usuniete + kopie.usuniete }
  if (cur) await db.customerDataSettings.update({ where: { organizationId: cur.organizationId }, data: stat })
  else await db.customerDataSettings.create({ data: stat })
  return { tryb: u.trybRetencji, przeliczone, poTerminie, usuniete, bledy, kopiePaczek }
}

/**
 * Usunięcie danych wpisów pasujących do `where`: szyfrogram pustego rekordu (najnowszym kluczem), skróty null,
 * `purgedAt`. Wiersz zostaje (wiemy, że dane były i kiedy je usunięto). Partiami; błąd jednego wpisu = licznik błędów.
 */
export async function usunDaneKlientow(
  db: PrismaClient,
  env: Env,
  o: { where: { purgedAt: null; retainUntil?: { lt: Date }; orderId?: string | { in: string[] } }; now: Date; partia?: number },
): Promise<{ usuniete: number; bledy: number }> {
  const ring = kluczeKlientowZEnv(env)
  const organizationId = organizationIdOf(db)
  let usuniete = 0
  let bledy = 0
  const pominiete: string[] = []
  for (;;) {
    const rows = await db.orderCustomer.findMany({ where: { ...o.where, ...(pominiete.length ? { id: { notIn: pominiete } } : {}) }, orderBy: { id: 'asc' }, take: o.partia ?? 200, select: { id: true, orderId: true } })
    if (!rows.length) break
    for (const r of rows) {
      try {
        const s = zaszyfrujKlienta(ring, organizationId, r.orderId, PUSTY_REKORD)
        // opcje pozycji z kanału mogą nieść tekst klienta (pole wtyczki, np. dedykacja): znikają razem z danymi klienta.
        // Przed zapisem `purgedAt`: gdy ten krok padnie, zamówienie zostaje kandydatem i następny przebieg je powtórzy.
        await db.orderLine.updateMany({ where: { orderId: r.orderId, channelOptions: { not: Prisma.DbNull } }, data: { channelOptions: Prisma.DbNull } })
        await db.orderCustomer.update({ where: { id: r.id }, data: { ...s, emailHash: null, phoneHash: null, nipHash: null, buyerLoginHash: null, buyerIdHash: null, country: null, searchName: null, purgedAt: o.now } })
        // etykieta przewoźnika ma adres odbiorcy: znika razem z danymi klienta (numer nadania zostaje)
        await db.shipment.updateMany({ where: { orderId: r.orderId, labelCiphertext: { not: null } }, data: { labelCiphertext: null, labelIv: null, labelAuthTag: null, labelKeyVersion: null, labelError: ETYKIETA_USUNIETA } })
        // zamrożona treść faktur i korekt poza KSeF (nabywca z adresem) znika razem z danymi klienta; numer, data i sumy
        // wiersza zostają
        await db.ksefInvoiceDraft.updateMany({ where: { orderId: r.orderId, trescCiphertext: { not: null } }, data: BEZ_TRESCI })
        // wiadomości do klienta z karty (treść i temat) znikają razem z danymi klienta; autor, czas i maska adresu zostają
        await usunWiadomosciZamowienia(db, r.orderId, o.now)
        usuniete++
      } catch (e) {
        bledy++
        pominiete.push(r.id)
        console.warn(`[klienci] usunięcie danych nie powiodło się: zamówienie ${r.orderId}, ${e instanceof Error ? e.name : 'nieznany'}`)
      }
    }
  }
  return { usuniete, bledy }
}
