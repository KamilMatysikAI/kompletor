import { isDeepStrictEqual } from 'node:util'
import type { Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { programFaktur } from '../dokumenty/ustawienia'
import { wersjaRekorduKlienta } from '../klienci/zapis'
import { obiekt } from '../pomocniki/json'
import { lockOrder } from '../rdzen/przejscia'
import { FindValidationError } from '../rdzen/rozchod'
import { runTx } from '../rdzen/stan'
import type { SecretSource } from '../sekrety'
import type { FetchLike } from '../zrodla/http'
import { BladTresci } from './dokument'
import { sprawdzSprzedaz, uzgodnij } from './faktury'
import { kluczKontaFakturowni, type KlientFakturowni } from './klient'
import { czyZamowienieWObieguZk, mapujPozycjeZk, obiegZkWlaczony, pelnePozycjeZk } from './obieg-zk'
import { BLAD_KSEF, stanKsefFakturowni } from './oczekiwanie-ksef'
import { ilosciZAkcji, pasujeDoRezerwacji, rezerwacjaPowiazana, type PozycjeRezerwacji } from './rezerwacje'
import { bezNabywcy, daneSprzedazy, nabywcaFaktury } from './sprzedaz-dane'
import { FAKTUROWNIA_KEY, identyfikatorFakturowni as id, parseUstawieniaFakturowni, type UstawieniaFakturowni } from './ustawienia'
import { odczytajAkcjeWydania, teSamePozycje } from './uzgodnienie-wz'

type Dok = Record<string, unknown>
const json = (v: Dok) => v as Prisma.InputJsonObject

async function znajdz(api: KlientFakturowni, oid: string) {
  const rows = await api.wszystkie('/invoices.json', { oid, period: 'all' })
  if (!rows.length) return null
  const jedyny = rows[0]
  if (rows.length !== 1 || jedyny?.oid !== oid || !id(jedyny.id)) throw new BladTresci('Niejednoznaczny wynik wyszukiwania sprzedaży po oid')
  return id(jedyny.id)
}

export async function sprzedaj(db: PrismaClient, api: KlientFakturowni, orderId: string, u: UstawieniaFakturowni,
  towary: ReadonlyMap<string, number>, now: Date, fetchApi: FetchLike, secrets: SecretSource): Promise<'UZGODNIONY' | 'CZEKA' | 'CZEKA_KSEF' | 'POMINIETY'> {
  if (!obiegZkWlaczony(u) || !u.dokumenty || !u.magazynId) return 'POMINIETY'
  const organizationId = organizationIdOf(db)
  const where = { organizationId_orderId: { organizationId, orderId } }
  const d = await db.fakturowniaDokument.findUnique({ where, include: {
    reservation: true, shipment: true, order: { include: { invoices: true, lines: true } },
  } })
  if (!d || d.state !== 'OCZEKUJE_NA_WZ' || d.providerAccountKey !== kluczKontaFakturowni(api) || d.warehouseId !== u.magazynId) return 'POMINIETY'
  const { order: o, reservation: rez, shipment: s } = d
  if (o.status !== 'SPAKOWANE' || o.pendingAction || o.parentOrderId || o.packageNo !== 1 || d.packageNo !== o.packageNo ||
      o.lines.some(l => l.removed || l.qtyRejected) || o.invoices.some(x => ['SENDING', 'UNKNOWN', 'ISSUED'].includes(x.state)) ||
      s.state !== 'UTWORZONA' || s.extraNo !== 0 || !s.trackingNumber?.trim() || !s.labelFetchedAt || !s.labelCiphertext?.length ||
      !s.labelAuthTag?.length || !s.labelIv?.length || !s.labelKeyVersion || !['PDF', 'ZPL'].includes(s.labelFormat ?? '')) return 'POMINIETY'
  if (!await czyZamowienieWObieguZk(db, o, u)) return 'POMINIETY'
  const pozycje = obiekt(obiekt(d.snapshot).pozycje) as PozycjeRezerwacji
  if (!teSamePozycje(pozycje, obiekt(rez.pozycje) as PozycjeRezerwacji) || !id(d.rezId)) throw new BladTresci('Niezgodna migawka rezerwacji')
  const attemptNo = 1 + Math.max(0, ...o.invoices.map(x => x.attemptNo))
  const oid = `${orderId}/${d.packageNo}/${attemptNo}`
  if (d.expectedOid && d.expectedOid !== oid) throw new BladTresci('Zmieniła się referencja próby sprzedaży')
  const warunek = { id: d.id, state: 'OCZEKUJE_NA_WZ' as const }
  let migawka = obiekt(d.saleSnapshot)
  let wersjaKlienta = migawka.wersjaKlienta
  const aktualne = async (tx: Prisma.TransactionClient) => {
    const order = await lockOrder(tx, orderId)
    const org = await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { settings: true } })
    const cfg = parseUstawieniaFakturowni(org.settings)
    const pelne = await pelnePozycjeZk(tx, orderId)
    if ('powod' in pelne || pelne.lokalnyMagazynId !== d.localWarehouseId) throw new BladTresci('Brak pełnej rezerwacji w magazynie paczki')
    const teraz = mapujPozycjeZk(pelne, towary)
    if ('powod' in teraz || !teSamePozycje(pozycje, teraz.pozycje)) throw new BladTresci('Zmieniły się pozycje paczki')
    if (order.updatedAt.getTime() !== o.updatedAt.getTime() || order.status !== 'SPAKOWANE' || order.pendingAction ||
        programFaktur(org.settings) !== FAKTUROWNIA_KEY || !cfg.dokumenty || !await czyZamowienieWObieguZk(tx, order, cfg) ||
        cfg.magazynId !== u.magazynId || cfg.dzialId !== u.dzialId || cfg.rezerwacjeOd !== u.rezerwacjeOd ||
        wersjaKlienta !== await wersjaRekorduKlienta(tx, orderId) ||
        !await tx.shipment.count({ where: { id: s.id, updatedAt: s.updatedAt, state: 'UTWORZONA' } }) ||
        await tx.order.count({ where: { parentOrderId: orderId } }) ||
        await tx.invoiceAttempt.count({ where: { orderId, state: { in: ['SENDING', 'UNKNOWN', 'ISSUED'] } } })) throw new BladTresci('Zmiana zamówienia lub ustawień przed sprzedażą')
  }
  let invoice = obiekt(migawka.fakturownia)
  let saleId = await znajdz(api, oid)
  if (!d.saleStartedAt) {
    if (saleId || (o.blOrderId && (await znajdz(api, 'BL-' + o.blOrderId) || await znajdz(api, String(o.blOrderId))))) throw new BladTresci('Sprzedaż istnieje przed rozpoczęciem próby')
    const t = await daneSprzedazy(db, api, orderId, oid, u, towary, d.releaseStartedAt ?? now, fetchApi, secrets)
    if (!d.releaseStartedAt) wersjaKlienta = await wersjaRekorduKlienta(db, orderId)
    const stan = ilosciZAkcji((t.body.invoice.positions as Dok[]).filter(p => p.product_id && p.product_id !== t.wysylkaProduktId))
    if (!stan || !teSamePozycje(pozycje, stan)) throw new BladTresci('Ilości na dokumencie nie odpowiadają pełnej rezerwacji')
    if (rez.stan !== (d.releaseStartedAt ? 'ZWALNIANIE' : 'AKTYWNA')) throw new BladTresci('Brak aktywnej rezerwacji')
    const url = `/warehouse_documents/${d.rezId}.json`
    const res = await api.odczyt(url)
    if (!res && !d.releaseStartedAt) throw new BladTresci('Nie znaleziono rezerwacji przed zwolnieniem')
    if (res) {
      if (id(res.id) !== id(d.rezId) || !pasujeDoRezerwacji(res, orderId, d.warehouseId) || rezerwacjaPowiazana(res)) throw new BladTresci('Niezgodna albo powiązana rezerwacja')
      const ilosci = ilosciZAkcji(await odczytajAkcjeWydania(api, id(d.rezId)!))
      if (!ilosci || !teSamePozycje(pozycje, ilosci)) throw new BladTresci('Zmienione ilości rezerwacji w Fakturowni')
    }
    if (t.rodzaj === 'vat' || d.releaseStartedAt) await runTx(db, aktualne)
    t.body.invoice = await nabywcaFaktury(api, t.body.invoice, t.email)
    invoice = { ...bezNabywcy(t.body.invoice), ...(t.wysylkaProduktId ? { wysylkaProduktId: t.wysylkaProduktId } : {}) }
    const pelne = await pelnePozycjeZk(db, orderId)
    if ('powod' in pelne) throw new BladTresci(pelne.powod)
    const powiazaniaTowarow = Object.fromEntries(pelne.pozycje.map(p => [p.id, { id: towary.get(p.sku), tysiaczne: p.tysiaczne }]))
    migawka = { fakturownia: invoice, doKsef: t.doKsef, wersjaKlienta,
      ...(!d.releaseStartedAt || migawka.powiazaniaTowarow !== undefined ? { powiazaniaTowarow } : {}),
    }
    if (d.releaseStartedAt) {
      if (!isDeepStrictEqual(d.saleSnapshot, migawka)) throw new BladTresci('Zmiana danych podczas zwalniania rezerwacji')
    } else {
      await runTx(db, async tx => {
        await aktualne(tx)
        await tx.fakturowniaDokument.update({ where: { ...warunek, releaseStartedAt: null }, data: {
          releaseStartedAt: now, expectedOid: oid, identityMethod: 'OID', saleSnapshot: json(migawka),
        } })
        await tx.fakturowniaRezerwacja.update({ where: { ...where, stan: 'AKTYWNA' }, data: { stan: 'ZWALNIANIE' } })
      })
    }
    if (res) {
      await api.zadanie('DELETE', url)
      if (await api.odczyt(url)) return 'CZEKA'
    }
    await runTx(db, async tx => {
      await aktualne(tx)
      await tx.fakturowniaRezerwacja.update({ where: { ...where, stan: 'ZWALNIANIE' }, data: { stan: 'ZWOLNIONA' } })
      await tx.fakturowniaDokument.update({ where: { ...warunek, saleStartedAt: null }, data: { saleStartedAt: now } })
    })
    const wynik = await api.json<Dok>('POST', '/invoices.json', { json: t.body })
    saleId = id(wynik?.id)
  }
  if (!saleId) throw new BladTresci('Brak potwierdzenia sprzedaży po oid, sprawdź wynik w Fakturowni')
  if (d.saleStartedAt && (!d.releaseStartedAt || rez.stan !== 'ZWOLNIONA' || invoice.oid !== oid)) throw new BladTresci('Niekompletny zapis próby sprzedaży')
  if (migawka.id && migawka.id !== saleId) throw new FindValidationError('Zmiana identyfikatora sprzedaży')
  const url = `/invoices/${saleId}.json`
  let doc = await api.odczyt(url)
  if (!doc) return 'CZEKA'
  const { numer } = sprawdzSprzedaz(doc, saleId, oid, invoice)
  if (migawka.number && migawka.number !== numer) throw new FindValidationError('Zmiana numeru dokumentu sprzedaży')
  if (!migawka.id) {
    migawka = { ...migawka, id: saleId, number: numer }
    await db.fakturowniaDokument.update({ where: warunek, data: { saleSnapshot: json(migawka) } })
  }
  if (!doc.warehouse_document_id) {
    if (d.wzStartedAt) throw new BladTresci('Nie potwierdzono powiązania WZ po próbie utworzenia, sprawdź wynik w Fakturowni')
    const clientId = id(doc.client_id)
    if (!clientId) throw new BladTresci('Brak klienta do WZ')
    await runTx(db, async tx => {
      await aktualne(tx)
      await tx.fakturowniaDokument.update({ where: { ...warunek, wzStartedAt: null }, data: { wzStartedAt: now } })
    })
    await api.zadanie('POST', '/warehouse_documents.json', { json: { warehouse_document: {
      kind: 'wz', warehouse_id: d.warehouseId, client_id: clientId, invoice_ids: [saleId],
      warehouse_actions: Object.entries(pozycje).map(([k, v]) => ({ product_id: Number(k), quantity: String(v) })),
    } } })
    doc = await api.odczyt(url)
    if (!doc?.warehouse_document_id) return 'CZEKA'
  }
  if (await uzgodnij(api, doc, saleId, oid, invoice) !== numer) throw new FindValidationError('Zmiana numeru dokumentu po utworzeniu WZ')
  const wzId = String(id(doc.warehouse_document_id))
  if (migawka.doKsef) {
    const ksef = await api.odczyt(url, { 'fields[invoice]': 'gov_status,gov_id' })
    const stanKsef = stanKsefFakturowni(ksef?.gov_status, ksef?.gov_id)
    if (stanKsef === 'BLAD_KSEF') throw new BladTresci(BLAD_KSEF)
    if (stanKsef === 'CZEKA_KSEF') return stanKsef
  }
  await runTx(db, async tx => {
    await aktualne(tx)
    const proba = await tx.invoiceAttempt.create({ data: {
      organizationId, orderId, packageNo: d.packageNo, attemptNo, idExternal: oid, program: FAKTUROWNIA_KEY,
      state: 'ISSUED', documentOnly: true, wfirmaDocId: String(saleId), number: numer, payload: json(migawka),
    } })
    await tx.fakturowniaDokument.update({ where: warunek, data: {
      state: 'UZGODNIONY', saleId: String(saleId), invoiceAttemptId: proba.id, wzId,
      wzConfirmedAt: now, wzOperatorId: 'automat:etykieta', wzVerification: 'POCHODZENIE_DOSTAWCY',
    } })
  })
  return 'UZGODNIONY'
}
