import type { Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { programFaktur } from '../dokumenty/ustawienia'
import { lockOrder } from '../rdzen/przejscia'
import { alert, runTx, type Tx } from '../rdzen/stan'
import { indeksTowarow } from './katalog'
import { kluczKontaFakturowni, type KlientFakturowni } from './klient'
import { czyZamowienieWObieguZk, dowodZk, flagiPotwierdzeniaZk, kanalObieguZk, mapujPozycjeZk, obiegZkWlaczony, pelnePozycjeZk } from './obieg-zk'
import { FAKTUROWNIA_KEY, identyfikatorFakturowni, normalizujSku, parseUstawieniaFakturowni, type UstawieniaFakturowni } from './ustawienia'

export const numerRezerwacji = (orderId: string) => `REZ/${orderId}`
export const opisRezerwacji = (orderId: string) => `Rezerwacja do zamówienia Kompletora ${orderId}`

export class BladRezerwacji extends Error {
  constructor(
    message: string,
    /** true = ponowienie nic nie zmieni (decyzja obsługi); false = spróbować w następnym przebiegu. */
    readonly trwaly: boolean,
  ) {
    super(message)
    this.name = 'BladRezerwacji'
  }
}

/** Pozycje rezerwacji: id towaru Fakturowni → ilość w jednostce Fakturowni. */
export type PozycjeRezerwacji = Record<string, number>

type Dok = Record<string, unknown>

export function pasujeDoRezerwacji(doc: Dok | null | undefined, orderId: string, magazynId: number): boolean {
  return !!doc && doc['kind'] === 'res' && doc['number'] === numerRezerwacji(orderId) && String(doc['warehouse_id']) === String(magazynId)
}

/** Dokument powiązany z wydaniem albo sprzedażą (jak produkcja `cancellation_reservation_linked`): nie usuwamy. */
export function rezerwacjaPowiazana(doc: Dok): boolean {
  const linki = ['invoice_id', 'invoice_ids', 'invoices', 'warehouse_document_id', 'warehouse_document_ids', 'related_document_id', 'related_document_ids', 'wz_id', 'wz_ids', 'converted_to_id']
  const pusty = (v: unknown) => v === null || v === undefined || v === '' || v === 0 || v === '0' || (Array.isArray(v) && !v.length)
  return linki.some((k) => !pusty(doc[k])) || ['closed', 'completed', 'converted', 'cancelled'].some((k) => doc[k] === true || doc[k] === 'true' || doc[k] === 1)
}

/** Suma ilości z akcji magazynowych dokumentu: id towaru → ilość. */
export function ilosciZAkcji(akcje: unknown): PozycjeRezerwacji | null {
  if (!Array.isArray(akcje)) return null
  const out: PozycjeRezerwacji = {}
  for (const a of akcje as Dok[]) {
    const id = identyfikatorFakturowni(a?.['product_id'])
    const ilosc = a?.['quantity']
    const q = typeof ilosc === 'number' || (typeof ilosc === 'string' && /^-?\d+(?:\.\d+)?$/.test(ilosc)) ? Math.abs(Number(ilosc)) : NaN
    if (!id || !Number.isFinite(q) || q === 0 || Math.abs(q * 1000 - Math.round(q * 1000)) >= 1e-8) return null
    out[id] = Math.round(((out[id] ?? 0) + q) * 1000) / 1000
  }
  return out
}

const takieSame = (a: PozycjeRezerwacji, b: PozycjeRezerwacji) => {
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && Math.abs(a[k]! - b[k]!) < 1e-6)
}

/**
 * Pozycje do rezerwacji z rezerwacji Kompletora (ACTIVE) zamówienia, w zakresie ustawionym dla Fakturowni. Kg: gramy
 * Kompletora na kg Fakturowni. Towar w zakresie bez jednoznacznego towaru w Fakturowni = błąd trwały (nie rezerwujemy
 * części zamówienia po cichu).
 */
async function pozycjeDoRezerwacji(db: Tx, orderId: string, u: UstawieniaFakturowni, poKodzie: ReadonlyMap<string, number>, anulowanie?: string): Promise<PozycjeRezerwacji> {
  const res = await db.reservation.findMany({ where: { orderId, ...(anulowanie ? { state: 'RELEASED', releasedReason: anulowanie } : { state: 'ACTIVE' }) }, select: { productId: true, qtyBase: true } })
  if (!res.length) return {}
  const produkty = await db.product.findMany({ where: { id: { in: [...new Set(res.map((r) => r.productId))] } }, select: { id: true, sku: true, unit: true, kind: true } })
  const byId = new Map(produkty.map((p) => [p.id, p]))
  const lokalneId = new Map<number, string>()
  const out: PozycjeRezerwacji = {}
  for (const r of res) {
    const p = byId.get(r.productId)
    if (!p || p.kind !== 'STOCKED') continue
    const sku = normalizujSku(p.sku)
    if (!u.pelnyKatalog && !u.produkty.includes(sku)) continue
    if (!sku) throw new BladRezerwacji('Produkt magazynowy nie ma SKU w Kompletorze.', true)
    const towar = poKodzie.get(sku)
    if (!towar) throw new BladRezerwacji(`Produkt ${p.sku} nie ma jednoznacznego towaru w Fakturowni (kod)`, true)
    if (lokalneId.has(towar) && lokalneId.get(towar) !== p.id) throw new BladRezerwacji(`Kilka produktów Kompletora pasuje do kodu ${p.sku}`, true)
    lokalneId.set(towar, p.id)
    const q = p.unit === 'KG' ? r.qtyBase / 1000 : r.qtyBase
    out[String(towar)] = Math.round(((out[String(towar)] ?? 0) + q) * 1000) / 1000
  }
  return out
}

async function akcjeDokumentu(api: KlientFakturowni, doc: Dok): Promise<PozycjeRezerwacji | null> {
  if (Array.isArray(doc['warehouse_actions'])) return ilosciZAkcji(doc['warehouse_actions'])
  return ilosciZAkcji(await api.wszystkie('/warehouse_actions.json', { warehouse_document_id: String(doc['id']) }))
}

async function znajdzRezerwacje(api: KlientFakturowni, orderId: string): Promise<Dok | null> {
  const found: Dok[] = []
  for await (const rows of api.strony('/warehouse_documents.json')) {
    for (const r of rows) if (r['number'] === numerRezerwacji(orderId)) found.push(r)
  }
  if (found.length > 1) throw new BladRezerwacji(`W Fakturowni jest kilka dokumentów ${numerRezerwacji(orderId)}: uzgodnij rezerwację ręcznie`, true)
  return found[0] ?? null
}

function idDokumentu(doc: Dok): string {
  const id = identyfikatorFakturowni(doc['id'])
  if (!id) throw new BladRezerwacji('Fakturownia: dokument rezerwacji bez poprawnego identyfikatora', true)
  return String(id)
}

async function sprawdzDokument(api: KlientFakturowni, doc: Dok, docId: string, orderId: string, magazyn: number, pozycje: PozycjeRezerwacji): Promise<void> {
  if (!pasujeDoRezerwacji(doc, orderId, magazyn) || idDokumentu(doc) !== docId) throw new BladRezerwacji(`Dokument ${docId} nie jest rezerwacją ${numerRezerwacji(orderId)} w magazynie ${magazyn}`, true)
  if (rezerwacjaPowiazana(doc)) throw new BladRezerwacji(`Rezerwacja ${numerRezerwacji(orderId)} jest powiązana z WZ albo fakturą`, true)
  const akcje = await akcjeDokumentu(api, doc)
  if (!akcje || !takieSame(akcje, pozycje)) throw new BladRezerwacji(`Ilości w rezerwacji ${numerRezerwacji(orderId)} różnią się od zapisu w Kompletorze`, true)
}

export const STATUSY_REZERWACJI = ['DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE', 'SPAKOWANE'] as const
const statusyRezerwacji = new Set<string>(STATUSY_REZERWACJI)
const stanyFaktury = ['SENDING', 'UNKNOWN', 'ISSUED'] as const

async function zapisNadalWlaczony(tx: Tx, organizationId: string, u: UstawieniaFakturowni): Promise<boolean> {
  const [org] = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`SELECT settings FROM "Organization" WHERE id = ${organizationId} FOR SHARE`
  if (!org || programFaktur(org.settings) !== FAKTUROWNIA_KEY) return false
  const teraz = parseUstawieniaFakturowni(org.settings)
  const zk = obiegZkWlaczony(u)
  return teraz.rezerwacje && !teraz.suchyPrzebieg && teraz.rezerwacjeOd === u.rezerwacjeOd && teraz.magazynId === u.magazynId &&
    teraz.klientRezerwacjiId === u.klientRezerwacjiId && obiegZkWlaczony(teraz) === zk &&
    !!teraz.pelnyKatalog === !!u.pelnyKatalog &&
    (zk || u.pelnyKatalog || (teraz.produkty.length === u.produkty.length && teraz.produkty.every((sku) => u.produkty.includes(sku))))
}

export type WynikRezerwacji = 'UTWORZONA' | 'ZNALEZIONA' | 'JUZ_JEST' | 'BEZ_POZYCJI' | 'SUCHY' | 'NIEPOTWIERDZONA' | 'WSTRZYMANA'

export async function zarezerwuj(db: PrismaClient, api: KlientFakturowni, orderId: string, u: UstawieniaFakturowni, poKodzie: ReadonlyMap<string, number>, opts: { now?: Date } = {}): Promise<WynikRezerwacji> {
  if (!u.magazynId) throw new BladRezerwacji('Brak magazynu Fakturowni w ustawieniach', true)
  const magazyn = u.magazynId
  const zk = obiegZkWlaczony(u) && kanalObieguZk((await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { channel: true } })).channel)
  const providerAccountKey = kluczKontaFakturowni(api)
  const where = { organizationId_orderId: { organizationId: organizationIdOf(db), orderId } }
  const pobierz = async (tx: Tx) => {
    const o = await lockOrder(tx, orderId)
    if (!statusyRezerwacji.has(o.status) || o.pendingAction || await tx.invoiceAttempt.count({ where: { orderId, state: { in: [...stanyFaktury] } } })) return null
    if (u.rezerwacjeOd && (!await tx.channelConfig.count({ where: { channel: o.channel, channelAccountId: o.channelAccountId, statusMode: 'PRACA' } }) ||
        !await tx.orderEvent.count({ where: { orderId, kind: 'PRZYJETE', createdAt: { gte: new Date(u.rezerwacjeOd) } } }))) return null
    if (!zk) return { o, pozycje: await pozycjeDoRezerwacji(tx, orderId, u, poKodzie), pelne: null }
    const pelne = await pelnePozycjeZk(tx, orderId)
    if ('powod' in pelne) throw new BladRezerwacji(pelne.powod, false)
    const wynik = mapujPozycjeZk(pelne, poKodzie)
    if ('powod' in wynik) throw new BladRezerwacji(wynik.powod, false)
    return { o, ...wynik, pelne }
  }
  const przed = await runTx(db, async (tx) => ({ dane: await pobierz(tx), wiersz: await tx.fakturowniaRezerwacja.findUnique({ where }) }))
  const poprzedniBlad = zk && przed.wiersz?.stan === 'BLAD' && !przed.wiersz.docId && !przed.wiersz.providerAccountKey && takieSame(przed.wiersz.pozycje as PozycjeRezerwacji, {})
  const wiersz = poprzedniBlad ? null : przed.wiersz
  if (wiersz?.providerAccountKey && wiersz.providerAccountKey !== providerAccountKey) return 'WSTRZYMANA'
  if (wiersz && wiersz.stan !== 'TWORZENIE') return 'JUZ_JEST'
  if (!przed.dane) return 'WSTRZYMANA'
  const { pozycje, pelne } = przed.dane
  const zgodne = (dane: Awaited<ReturnType<typeof pobierz>>) => !!dane && takieSame(pozycje, dane.pozycje) && dane.pelne?.migawka === pelne?.migawka
  if (wiersz && !takieSame(wiersz.pozycje as PozycjeRezerwacji, pozycje)) throw new BladRezerwacji('Pozycje zamówienia zmieniły się podczas zakładania rezerwacji', true)
  if (!Object.keys(pozycje).length) return 'BEZ_POZYCJI'
  if (u.suchyPrzebieg) return 'SUCHY'

  for (const { sku } of pelne?.pozycje ?? []) {
    const id = poKodzie.get(sku)
    const karta = await api.odczyt<Dok>(`/products/${id}.json`)
    if (!karta || indeksTowarow([karta]).poKodzie.get(sku) !== id)
      throw new BladRezerwacji(`Nie udało się potwierdzić towaru SKU ${sku} w Fakturowni. Kompletor ponowi próbę.`, false)
  }

  const znaleziony = await znajdzRezerwacje(api, orderId)
  if (wiersz && !znaleziony) {
    await alertNiepewnej(db, orderId, 'Nie potwierdzono rezerwacji po zapisie. Kompletor szuka dokumentu, ale nie ponawia zapisu.')
    return 'NIEPOTWIERDZONA'
  }

  const gotowaProba = await runTx(db, async (tx) => {
    const biezace = await pobierz(tx)
    if (!zgodne(biezace)) return false
    const teraz = await tx.fakturowniaRezerwacja.findUnique({ where })
    if (wiersz ? teraz?.stan !== 'TWORZENIE' || teraz.providerAccountKey !== wiersz.providerAccountKey || !takieSame(teraz.pozycje as PozycjeRezerwacji, pozycje)
      : poprzedniBlad ? teraz?.stan !== 'BLAD' || !!teraz.docId || !!teraz.providerAccountKey : !!teraz) return false
    if (!wiersz) {
      if (u.rezerwacjeOd && !await zapisNadalWlaczony(tx, where.organizationId_orderId.organizationId, u)) return false
      const konto = znaleziony && !zk ? null : providerAccountKey
      if (poprzedniBlad) await tx.fakturowniaRezerwacja.update({ where, data: { pozycje, providerAccountKey: konto, stan: 'TWORZENIE', lastError: null } })
      else await tx.fakturowniaRezerwacja.create({ data: { orderId, numer: numerRezerwacji(orderId), pozycje, providerAccountKey: konto } })
    }
    return true
  })
  if (!gotowaProba) return 'WSTRZYMANA'

  const odczytaneId = znaleziony ? idDokumentu(znaleziony) : await runTx(db, async (tx) => {
    const biezace = await pobierz(tx)
    const wiersz = await tx.fakturowniaRezerwacja.findUnique({ where })
    if (!zgodne(biezace) || wiersz?.stan !== 'TWORZENIE' || wiersz.providerAccountKey !== providerAccountKey) return null
    if (u.rezerwacjeOd && !await zapisNadalWlaczony(tx, where.organizationId_orderId.organizationId, u)) return null
    // Tylko właściciel świeżo zapisanego TWORZENIE może wysłać POST. Po awarii każdy przebieg wyłącznie czyta.
    const now = opts.now ?? new Date()
    return idDokumentu(await api.json<Dok>('POST', '/warehouse_documents.json', {
      jednokrotnie: true,
      json: { warehouse_document: {
        kind: 'res', number: numerRezerwacji(orderId), warehouse_id: magazyn,
        ...(u.klientRezerwacjiId ? { client_id: u.klientRezerwacjiId } : {}),
        issue_date: now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' }),
        description: opisRezerwacji(orderId),
        warehouse_actions: Object.entries(pozycje).map(([product_id, quantity]) => ({ product_id: Number(product_id), quantity })),
      } },
    }))
  }, { retries: 0 })
  if (!odczytaneId) return 'WSTRZYMANA'
  const doc = await api.odczyt<Dok>(`/warehouse_documents/${odczytaneId}.json`)
  if (!doc) {
    await alertNiepewnej(db, orderId, 'Fakturownia nie zwróciła zapisanej rezerwacji. Kompletor nie ponowi zapisu.')
    return 'NIEPOTWIERDZONA'
  }
  await sprawdzDokument(api, doc, odczytaneId, orderId, magazyn, pozycje)
  return runTx(db, async (tx) => {
    const biezace = await pobierz(tx)
    if (!biezace || !zgodne(biezace)) return 'WSTRZYMANA'
    if (zk && !await zapisNadalWlaczony(tx, where.organizationId_orderId.organizationId, u)) return 'WSTRZYMANA'
    const konto = wiersz ? wiersz.providerAccountKey : znaleziony && !zk ? null : providerAccountKey
    const r = await tx.fakturowniaRezerwacja.updateMany({ where: { orderId, stan: 'TWORZENIE', providerAccountKey: konto }, data: { docId: odczytaneId, stan: 'AKTYWNA', lastError: null } })
    if (r.count && biezace.pelne) await tx.order.update({ where: { id: orderId }, data: { flags: flagiPotwierdzeniaZk(biezace.o, biezace.pelne.migawka, odczytaneId, magazyn) } })
    return r.count ? znaleziony ? 'ZNALEZIONA' : 'UTWORZONA' : 'WSTRZYMANA'
  })
}

export type WynikZwolnienia = 'ZWOLNIONA' | 'JUZ_ZWOLNIONA' | 'BRAK' | 'SUCHY' | 'NIEPOTWIERDZONA' | 'WSTRZYMANA'

export async function zwolnij(db: PrismaClient, api: KlientFakturowni, orderId: string, u: UstawieniaFakturowni, poKodzie: ReadonlyMap<string, number>): Promise<WynikZwolnienia> {
  if (!u.magazynId) throw new BladRezerwacji('Brak magazynu Fakturowni w ustawieniach', true)
  const magazyn = u.magazynId
  const where = { organizationId_orderId: { organizationId: organizationIdOf(db), orderId } }
  const w = await db.fakturowniaRezerwacja.findUnique({ where })
  if (!w) return 'BRAK'
  if (w.providerAccountKey && w.providerAccountKey !== kluczKontaFakturowni(api)) return 'WSTRZYMANA'
  if (w.stan === 'ZWOLNIONA') return 'JUZ_ZWOLNIONA'
  if (u.suchyPrzebieg) return 'SUCHY'
  if (w.stan === 'BLAD') return 'WSTRZYMANA'

  const sprawdzAnulowanie = async (tx: Tx) => {
    const o = await lockOrder(tx, orderId)
    if (o.status !== 'ANULOWANE' || !o.cancelReason || o.pendingAction) return false
    if (await tx.invoiceAttempt.count({ where: { orderId, state: { in: [...stanyFaktury] } } }) ||
        await tx.reservation.count({ where: { orderId, state: { in: ['ACTIVE', 'CONSUMING', 'CONSUMED'] } } }) ||
        await tx.orderEvent.count({ where: { orderId, kind: { in: ['DO_WYSLANIA', 'DO_ODBIORU', 'WYSLANE', 'ODEBRANE', 'FAKTURA_BL'] } } })) {
      throw new BladRezerwacji('Anulowanie po wydaniu lub sprzedaży wymaga zwrotu albo korekty, nie usunięcia rezerwacji', true)
    }
    const zk = !!dowodZk(o)['docId'] || await czyZamowienieWObieguZk(tx, o, u)
    if (!zk) {
      const biezace = await pozycjeDoRezerwacji(tx, orderId, u, poKodzie, o.cancelReason)
      if (!takieSame(w.pozycje as PozycjeRezerwacji, biezace)) throw new BladRezerwacji('Ilości anulowanego zamówienia różnią się od rezerwacji w Fakturowni', true)
    }
    return true
  }
  if (!await runTx(db, sprawdzAnulowanie)) return 'WSTRZYMANA'

  const znaleziony = await znajdzRezerwacje(api, orderId)
  const idZListy = znaleziony && idDokumentu(znaleziony)
  if (w.docId && idZListy && w.docId !== idZListy) throw new BladRezerwacji(`Inny dokument ma numer ${w.numer}: nie usuwam rezerwacji`, true)
  const docId = w.docId ?? idZListy
  if (!docId) {
    await alertNiepewnej(db, orderId, 'Nie znaleziono identyfikatora rezerwacji. Brak wyniku nie potwierdza zwolnienia.')
    return 'NIEPOTWIERDZONA'
  }
  const sciezka = `/warehouse_documents/${docId}.json`
  const doc = await api.odczyt<Dok>(sciezka)
  if (!doc) {
    if (w.stan !== 'ZWALNIANIE' || znaleziony) throw new BladRezerwacji(`Rezerwacja ${w.numer} nie ma zgodnego odczytu po identyfikatorze: sprawdź stan w Fakturowni`, true)
    return runTx(db, async (tx) => {
      if (!await sprawdzAnulowanie(tx)) return 'WSTRZYMANA'
      const r = await tx.fakturowniaRezerwacja.updateMany({ where: { orderId, docId, stan: 'ZWALNIANIE' }, data: { stan: 'ZWOLNIONA', lastError: null } })
      return r.count ? 'ZWOLNIONA' : 'WSTRZYMANA'
    })
  }
  await sprawdzDokument(api, doc, docId, orderId, magazyn, w.pozycje as PozycjeRezerwacji)
  if (w.stan === 'ZWALNIANIE') {
    await alertNiepewnej(db, orderId, 'Fakturownia nadal zwraca rezerwację po próbie zwolnienia. Kompletor nie ponowi usunięcia.')
    return 'NIEPOTWIERDZONA'
  }
  const gotowaProba = await runTx(db, async (tx) => {
    if (!await sprawdzAnulowanie(tx) || (u.rezerwacjeOd && !await zapisNadalWlaczony(tx, where.organizationId_orderId.organizationId, u))) return false
    const r = await tx.fakturowniaRezerwacja.updateMany({ where: { orderId, docId: w.docId, stan: w.stan }, data: { docId, stan: 'ZWALNIANIE' } })
    return r.count === 1
  })
  if (!gotowaProba) return 'WSTRZYMANA'

  const aktualny = await api.odczyt<Dok>(sciezka)
  if (!aktualny) throw new BladRezerwacji(`Rezerwacja ${w.numer} zniknęła przed usunięciem`, true)
  await sprawdzDokument(api, aktualny, docId, orderId, magazyn, w.pozycje as PozycjeRezerwacji)
  const usunieto = await runTx(db, async (tx) => {
    if (!await sprawdzAnulowanie(tx) || (await tx.fakturowniaRezerwacja.findUnique({ where }))?.stan !== 'ZWALNIANIE') return false
    if (u.rezerwacjeOd && !await zapisNadalWlaczony(tx, where.organizationId_orderId.organizationId, u)) return false
    await api.zadanie('DELETE', sciezka, { jednokrotnie: true })
    return true
  }, { retries: 0 })
  if (!usunieto) return 'WSTRZYMANA'
  if (await api.odczyt(sciezka)) return 'NIEPOTWIERDZONA'
  return runTx(db, async (tx) => {
    if (!await sprawdzAnulowanie(tx)) return 'WSTRZYMANA'
    const r = await tx.fakturowniaRezerwacja.updateMany({ where: { orderId, docId, stan: 'ZWALNIANIE' }, data: { stan: 'ZWOLNIONA', lastError: null } })
    return r.count ? 'ZWOLNIONA' : 'JUZ_ZWOLNIONA'
  })
}

async function alertNiepewnej(db: PrismaClient, orderId: string, message: string): Promise<void> {
  await db.fakturowniaRezerwacja.updateMany({ where: { orderId, stan: { in: ['TWORZENIE', 'ZWALNIANIE'] } }, data: { lastError: message } })
  await alert(db, 'FAKTUROWNIA_REZERWACJA', orderId, message, `fakturownia-niepewna-rezerwacja:${orderId}`)
}

/** Błąd trwały rezerwacji: stan BLAD, ślad i alert dla obsługi (raz na zamówienie). */
export async function oznaczBladRezerwacji(db: PrismaClient, orderId: string, e: BladRezerwacji): Promise<void> {
  const organizationId = organizationIdOf(db)
  const lastError = e.message.slice(0, 1000)
  await db.fakturowniaRezerwacja.upsert({
    where: { organizationId_orderId: { organizationId, orderId } },
    create: { orderId, numer: numerRezerwacji(orderId), pozycje: {}, stan: 'BLAD', lastError },
    update: { stan: 'BLAD', lastError },
  })
  await alert(db, 'FAKTUROWNIA_REZERWACJA', orderId, `Rezerwacja w Fakturowni: ${e.message}`.slice(0, 1000), `fakturownia-rezerwacja:${orderId}`)
}

export async function oznaczBladZk(db: PrismaClient, orderId: string, e: BladRezerwacji): Promise<void> {
  const organizationId = organizationIdOf(db)
  const lastError = e.message.slice(0, 1000)
  await db.fakturowniaRezerwacja.upsert({
    where: { organizationId_orderId: { organizationId, orderId } },
    create: { orderId, numer: numerRezerwacji(orderId), pozycje: {}, stan: 'BLAD', lastError },
    update: { lastError },
  })
}
