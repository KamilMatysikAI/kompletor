import type { PrismaClient } from '@prisma/client'
import { dzienWystawienia } from '../dokumenty/platnosci'
import { obiekt } from '../pomocniki/json'
import { FindValidationError } from '../rdzen/rozchod'
import type { CorrectionResult, FoundCorrection, KorektyDokumentow } from '../rdzen/zwroty'
import { sprzedazDoKorektyFakturowni } from '../zwroty/dane-korekty-fakturowni'
import { BladTresci } from './dokument'
import { sprawdzSprzedaz } from './faktury'
import { BladFakturowni, kluczKontaFakturowni, type KlientFakturowni } from './klient'
import { stanKsefFakturowni } from './oczekiwanie-ksef'
import { identyfikatorFakturowni as id } from './ustawienia'

type Dok = Record<string, unknown>
type Sprzedaz = NonNullable<Awaited<ReturnType<typeof sprzedazDoKorektyFakturowni>>>
type ZwrotTowaru = { id: number; tysiaczne: number }
const lista = (v: unknown): Dok[] => Array.isArray(v) ? v.map(obiekt) : []
const tekst = (v: unknown) => typeof v === 'string' ? v.trim() : ''

function jednostki(v: unknown, mnoznik: number): number | null {
  const x = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v) ? Number(v) : NaN
  const n = Math.round(x * mnoznik)
  return Number.isSafeInteger(n) && Math.abs(n - x * mnoznik) < 1e-6 ? n : null
}

function proporcja(grosze: number, iloscPo: number, iloscPrzed: number): number {
  const dzielnik = BigInt(iloscPrzed)
  return Number((BigInt(grosze) * BigInt(iloscPo) * 2n + dzielnik) / (dzielnik * 2n))
}

export function pozycjeKorektyFakturowni(faktura: Dok, zwrot: readonly ZwrotTowaru[]) {
  const pozycje = lista(faktura.positions)
  if (!zwrot.length || new Set(zwrot.map(z => z.id)).size !== zwrot.length) throw new BladTresci('Zwrot wymaga jednoznacznych pozycji faktury.')
  return zwrot.map(z => {
    const pasujace = pozycje.filter(p => id(p.product_id) === z.id)
    const p = pasujace[0]
    const przed = jednostki(p?.quantity, 1000)
    const brutto = jednostki(p?.total_price_gross, 100)
    if (pasujace.length !== 1 || !p || !przed || !Number.isSafeInteger(z.tysiaczne) || z.tysiaczne <= 0 ||
        z.tysiaczne > przed || brutto === null || brutto < 0 || !tekst(p.name) || !['23', '8', '5', '0', 'zw'].includes(String(p.tax))) {
      throw new BladTresci('Nie można jednoznacznie ustalić ilości lub wartości zwrotu na fakturze.')
    }
    const po = przed - z.tysiaczne
    const bruttoPo = proporcja(brutto, po, przed)
    const bazowa = { name: p.name, tax: String(p.tax), product_id: z.id, quantity_unit: p.quantity_unit }
    const wiersz = (kind: string, ilosc: number, gr: number) => ({
      ...bazowa, kind, quantity: String(ilosc / 1000), total_price_gross: (gr / 100).toFixed(2),
    })
    return {
      ...wiersz('correction', -z.tysiaczne, bruttoPo - brutto),
      correction_before_attributes: wiersz('correction_before', przed, brutto),
      correction_after_attributes: wiersz('correction_after', po, bruttoPo),
    }
  })
}

type PozycjeKorekty = ReturnType<typeof pozycjeKorektyFakturowni>

function podpisPozycji(p: Dok): string {
  return JSON.stringify([tekst(p.name), jednostki(p.quantity, 1000), jednostki(p.total_price_gross, 100), String(p.tax)])
}

function sprawdzPozycjeKorekty(doc: Dok, oczekiwane: PozycjeKorekty): boolean {
  const podpis = (poz: string[][]) => poz.map(p => JSON.stringify(p)).sort().join('\n')
  const jest = lista(doc.positions).map(p => [p, obiekt(p.correction_before), obiekt(p.correction_after)].map(podpisPozycji))
  const maByc = oczekiwane.map(p => [p, p.correction_before_attributes, p.correction_after_attributes].map(podpisPozycji))
  const brutto = oczekiwane.reduce((suma, p) => suma + jednostki(p.total_price_gross, 100)!, 0)
  return podpis(jest) === podpis(maByc) && jednostki(doc.price_gross, 100) === brutto
}

const daneStron = (p: Dok) => Object.fromEntries(Object.entries(p).filter(([k, v]) =>
  v !== null && v !== undefined && (/^(buyer|seller)_/.test(k) || [
    'department_id', 'client_id', 'currency', 'sell_date', 'use_invoice_issuer', 'invoice_issuer', 'use_delivery_address', 'delivery_address',
  ].includes(k))))

export class KorektyFakturowni implements KorektyDokumentow {
  readonly finansowa = true

  constructor(private readonly db: PrismaClient, private readonly api: KlientFakturowni, private readonly now: Date) {}

  private async przygotuj(returnId: string) {
    const r = await this.db.return.findUnique({ where: { id: returnId }, include: { lines: { select: { productId: true, qty: true } } } })
    if (!r || r.invoiceDocId !== null || r.status !== 'KOREKTA') throw new BladTresci('Brak zlecenia korekty Fakturowni.')
    const s = await sprzedazDoKorektyFakturowni(this.db, r.orderId)
    if (!s || s.konto !== kluczKontaFakturowni(this.api) || s.faktura.kind !== 'vat' || !id(s.id)) {
      throw new BladTresci('Brak potwierdzonej faktury VAT na tym koncie Fakturowni.')
    }
    const ilosci = new Map<string, number>()
    for (const l of r.lines) ilosci.set(l.productId, (ilosci.get(l.productId) ?? 0) + l.qty)
    const produkty = await this.db.product.findMany({ where: { id: { in: [...ilosci.keys()] } }, select: { id: true, unit: true } })
    if (produkty.length !== ilosci.size) throw new BladTresci('Brak produktów ze zwrotu w katalogu.')
    const staraFaktura = !Object.keys(s.powiazania).length
    const wydane = Object.entries(s.wydane)
    const historyczne = staraFaktura && wydane.length === 1 ? await this.db.reservation.groupBy({
      where: { orderId: r.orderId, state: 'CONSUMED' }, by: ['productId'], _sum: { qtyBase: true },
    }) : []
    const zwrot = produkty.map(p => {
      const mnoznik = p.unit === 'KG' ? 1 : 1000
      const tysiaczne = ilosci.get(p.id)! * mnoznik
      const zapis = obiekt(s.powiazania[p.id])
      const [staryId, staraIlosc] = wydane[0] ?? []
      const staraPewna = historyczne.length === 1 && historyczne[0]?.productId === p.id &&
        (historyczne[0]._sum.qtyBase ?? 0) * mnoznik === jednostki(staraIlosc, 1000)
      const towarId = id(staraPewna ? staryId : zapis.id)
      const sprzedane = towarId ? jednostki(s.wydane[towarId], 1000) : null
      if (!towarId || !sprzedane || tysiaczne > sprzedane || (!staraPewna && zapis.tysiaczne !== sprzedane)) {
        throw new BladTresci('Nie udało się potwierdzić powiązania towaru z fakturą sprzedaży. Wystaw korektę w Fakturowni.')
      }
      return { id: towarId, tysiaczne }
    })
    return { s, pozycje: pozycjeKorektyFakturowni(s.faktura, zwrot), proba: r.correctionTry }
  }

  private async znajdz(oid: string) {
    const rows = await this.api.wszystkie('/invoices.json', { oid, period: 'all' })
    if (!rows.length) return null
    const d = rows[0]
    const docId = id(d?.id)
    if (rows.length !== 1 || !docId || d?.oid !== oid || d.kind !== 'correction') {
      throw new FindValidationError('Fakturownia: niejednoznaczny wynik wyszukiwania korekty.')
    }
    return docId
  }

  private async potwierdz(docId: number, oid: string, idExternal: string, s: Sprzedaz, pozycje: PozycjeKorekty): Promise<FoundCorrection> {
    const d = await this.api.odczyt(`/invoices/${docId}.json`, { correction_positions: 'full' })
    if (!d || id(d.id) !== docId || d.oid !== oid || d.kind !== 'correction' || id(d.invoice_id) !== id(s.id) || !tekst(d.number)) {
      throw new FindValidationError('Fakturownia: brak potwierdzenia tożsamości korekty. Sprawdź dokument przed ponowieniem.')
    }
    const wynik: FoundCorrection = { docId: String(docId), idExternal, pz: {} }
    if (!sprawdzPozycjeKorekty(d, pozycje) || d.currency !== s.faktura.currency || id(d.warehouse_document_id) ||
        ![true, 1, '1', 'true'].includes(d.exclude_from_stock_level as string | number | boolean)) {
      wynik.ostrzezenie = { kod: 'KOREKTA_NIEZGODNA', tresc: `Korekta ${tekst(d.number)} istnieje. Sprawdź jej pozycje, kwoty i wpływ na magazyn w Fakturowni.` }
    }
    if (s.doKsef) {
      const gov = await this.api.odczyt(`/invoices/${docId}.json`, { 'fields[invoice]': 'gov_status,gov_id' })
      if (!gov || gov.gov_status === undefined || stanKsefFakturowni(gov.gov_status, gov.gov_id) === 'CZEKA_KSEF') {
        throw new Error('Korekta w Fakturowni czeka na potwierdzenie KSeF.')
      }
      if (stanKsefFakturowni(gov.gov_status, gov.gov_id) === 'BLAD_KSEF') {
        wynik.ostrzezenie = { kod: 'KOREKTA_NIESPRAWDZONA', tresc: `Korekta ${tekst(d.number)} istnieje. Sprawdź jej treść i status wysyłki do KSeF w Fakturowni.` }
      }
    }
    return wynik
  }

  async issueCorrection(req: { idExternal: string; invoiceDocId: string }): Promise<CorrectionResult> {
    const returnId = req.idExternal.split('/')[1]!
    const oid = `zwrot/${returnId}`
    let zapisMozliwy = false
    try {
      const { s, pozycje } = await this.przygotuj(returnId)
      if (s.id !== req.invoiceDocId) throw new BladTresci('Zmieniła się faktura powiązana ze zwrotem.')
      zapisMozliwy = true
      const znaleziony = await this.znajdz(oid)
      if (znaleziony) return { kind: 'OK', ...await this.potwierdz(znaleziony, oid, req.idExternal, s, pozycje) }
      zapisMozliwy = false
      const oryginal = await this.api.odczyt(`/invoices/${s.id}.json`)
      if (!oryginal) throw new BladTresci('Nie znaleziono faktury pierwotnej w Fakturowni.')
      sprawdzSprzedaz(oryginal, id(s.id)!, s.oid, { ...s.faktura, paid: oryginal.paid, paid_date: oryginal.paid_date })
      const gov = s.doKsef ? await this.api.odczyt(`/invoices/${s.id}.json`, { 'fields[invoice]': 'gov_status,gov_id' }) : null
      if (s.doKsef && stanKsefFakturowni(gov?.gov_status, gov?.gov_id) !== 'OK') throw new BladTresci('Faktura pierwotna nie ma potwierdzenia KSeF.')
      const invoice = {
        ...daneStron(oryginal),
        kind: 'correction', oid, oid_unique: 'yes',
        invoice_id: s.id, from_invoice_id: s.id, correction_reason: 'Zwrot towaru',
        issue_date: dzienWystawienia(this.now), exclude_from_stock_level: true,
        calculating_strategy: { position: 'keep_gross', sum: 'keep_gross', invoice_form_price_kind: 'gross' },
        positions: pozycje,
        ...(gov ? { gov_corrected_invoice_number: gov.gov_id } : {}),
      }
      zapisMozliwy = true
      const odpowiedz = await this.api.json<Dok>('POST', '/invoices.json', { json: { invoice, ...(s.doKsef ? { gov_save_and_send: true } : {}) } })
      const docId = id(odpowiedz?.id)
      return docId ? { kind: 'OK', ...await this.potwierdz(docId, oid, req.idExternal, s, pozycje) } : { kind: 'TIMEOUT' }
    } catch (e) {
      if (e instanceof BladFakturowni && e.httpStatus === 429 && e.message.startsWith('Fakturownia POST '))
        return { kind: 'LIMIT', message: e.message, ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {}) }
      if (!zapisMozliwy || (e instanceof BladFakturowni && /POST/.test(e.message) && [400, 401, 403, 422].includes(e.httpStatus ?? 0))) {
        return { kind: 'ERROR', message: e instanceof Error ? e.message : 'Błąd korekty Fakturowni.' }
      }
      return { kind: 'TIMEOUT' }
    }
  }

  async findCorrectionsByPrefix(prefix: string): Promise<FoundCorrection[]> {
    const returnId = prefix.split('/')[1]!
    const { s, pozycje, proba } = await this.przygotuj(returnId)
    const oid = `zwrot/${returnId}`
    const docId = await this.znajdz(oid)
    return docId ? [await this.potwierdz(docId, oid, `${prefix}${proba}`, s, pozycje)] : []
  }
}
