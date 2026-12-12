// PDF wystawionej faktury zamówienia: przycisk „PDF” na karcie zamówienia i punkt zaczepienia dla maila
// „Faktura” / „Wysłane” z załącznikiem (poczta woła `pdfFakturyZamowienia` zamiast własnego pobierania).
// Fakturownia (`invoices/<id>.pdf`) i „KSeF bezpośrednio” (nasz generator: faktura przyjęta w KSeF albo wystawiona
// poza KSeF dla osoby prywatnej); inny program dopisze się tu przez zdolność `pdf` dostawcy.
import { rozpakujPdf } from '../klienci/pdf-fakturowni'
import { FakturowniaAdapter } from '../adaptery/fakturownia'
import { kluczKontaFakturowni } from '../fakturownia/klient'
import { odczytajWskazanyDokument } from '../fakturownia/faktury'
import { FAKTUROWNIA_KEY, SEKRETY_FAKTUROWNI } from '../fakturownia/ustawienia'
import type { PrismaClient } from '@prisma/client'
import { PODGLAD_AUDIT } from '../klienci/odczyt'
import { resolveSecrets, type SecretSource } from '../sekrety'
import type { FetchLike } from '../zrodla/http'
import { STATUSY_KSEF_WYSTAWIONE } from '../rdzen/dokument-sprzedazy'
import { ustawieniaDokumentowFirmy } from './firma'

export class BladPdfFaktury extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export interface PdfFaktury {
  nazwaPliku: string
  contentType: string
  bytes: Uint8Array
  numer: string | null
  /** tylko PDF dokumentu KSeF: zgodność danych bazy z dokumentem w KSeF (null = nie da się sprawdzić). */
  zgodnaZKsef?: boolean | null
}

/** Ostatnia wystawiona faktura bieżącej paczki (albo wskazanej `packageNo`, albo dokładnie dokumentu `docId`). */
export async function wystawionaFaktura(db: PrismaClient, orderId: string, packageNo?: number, docId?: string, attemptId?: string) {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { id: true, packageNo: true } })
  if (!o) return null
  const gdzie = attemptId ? { id: attemptId, wfirmaDocId: { not: null } } : docId ? { wfirmaDocId: docId } : { packageNo: packageNo ?? o.packageNo, wfirmaDocId: { not: null } }
  const proby = await db.invoiceAttempt.findMany({ where: { orderId, state: 'ISSUED', ...gdzie }, orderBy: { attemptNo: 'desc' }, take: docId && !attemptId ? 2 : 1, select: { id: true, packageNo: true, wfirmaDocId: true, number: true, idExternal: true, program: true, payload: true } })
  // Starszy plan poczty wskazuje tylko identyfikator z programu; nie zgadujemy przy kolizji.
  if (proby.length > 1) return null
  return proby[0] ?? null
}

/**
 * Nagłówek `Content-Disposition` z nazwą pliku z polskimi literami (np. „ł” w numerze faktury): zapas ASCII
 * w `filename` (litery bez ogonków, reszta na „-”) i pełna nazwa w `filename*=UTF-8''` (RFC 6266/5987). Sam znak
 * spoza Latin-1 w nagłówku Node odrzuca, więc pobranie kończyłoby się błędem.
 */
export function naglowekPobrania(nazwaPliku: string, tryb: 'inline' | 'attachment' = 'inline'): string {
  const ascii =
    nazwaPliku
      .replace(/ł/g, 'l')
      .replace(/Ł/g, 'L')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'plik.pdf'
  const utf8 = encodeURIComponent(nazwaPliku).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${tryb}; filename="${ascii}"; filename*=UTF-8''${utf8}`
}

const nazwa = (numer: string | null, docId: string) => `faktura-${(numer ?? docId).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || docId}.pdf`

/** Cel wpisu w dzienniku podglądów danych klienta przy pobraniu PDF faktury. */
export const CEL_PDF_FAKTURY = 'FAKTURA_PDF'

/**
 * `actorId`: kto pobiera plik (osoba z panelu albo `system:poczta` przy załączniku maila). PDF niesie pełne dane
 * nabywcy, więc każde udane pobranie zostawia wpis w dzienniku podglądów (Ustawienia → Dane klientów), jak wydruk.
 */
export async function pdfFakturyZamowienia(db: PrismaClient, orderId: string, deps: { secrets: SecretSource; actorId: string; fetch?: FetchLike; packageNo?: number; docId?: string; attemptId?: string }): Promise<PdfFaktury> {
  if (!deps.actorId.trim()) throw new Error('pdfFakturyZamowienia: brak actorId')
  const u = await ustawieniaDokumentowFirmy(db)
  const f = await wystawionaFaktura(db, orderId, deps.packageNo, deps.docId, deps.attemptId)
  if (!f && !deps.attemptId && u.program === 'ksef') return pdfFakturyKsef(db, orderId, deps)
  if (!f?.wfirmaDocId) throw new BladPdfFaktury('To zamówienie nie ma jeszcze wystawionej faktury', 404)
  let pdf: { contentType: string; base64: string }
  if (f.program === FAKTUROWNIA_KEY) {
    const przypadek = await db.fakturowniaDokument.findFirst({ where: { orderId, packageNo: f.packageNo } })
    if (przypadek?.pdfSavedAt) {
      if (przypadek.state !== 'UZGODNIONY' || przypadek.invoiceAttemptId !== f.id || przypadek.saleId !== f.wfirmaDocId || przypadek.expectedOid !== f.idExternal)
        throw new BladPdfFaktury('Załącznik nie odpowiada dokumentowi tej paczki', 409)
      pdf = { contentType: 'application/pdf', base64: rozpakujPdf(deps.secrets.env, przypadek) }
    } else {
      const k = await resolveSecrets(db, SEKRETY_FAKTUROWNI, { ...deps.secrets, envFallback: false })
      if (!SEKRETY_FAKTUROWNI.every((n) => k[n])) throw new BladPdfFaktury('Brak subdomeny albo tokenu Fakturowni w konfiguracji firmy', 409)
      const adapter = new FakturowniaAdapter({ secrets: k, fetch: deps.fetch ?? fetch })
      try {
        if (przypadek) {
          const payload = f.payload
          const migawka = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload['fakturownia'] : null
          if (przypadek.state !== 'UZGODNIONY' || przypadek.identityMethod !== 'OID' || przypadek.invoiceAttemptId !== f.id ||
              przypadek.expectedOid !== f.idExternal || przypadek.saleId !== f.wfirmaDocId || !przypadek.wzId ||
              przypadek.providerAccountKey !== kluczKontaFakturowni(adapter.api) || !migawka || typeof migawka !== 'object' || Array.isArray(migawka)) {
            throw new BladPdfFaktury('Brak potwierdzonej tożsamości dokumentu Fakturowni tej paczki', 409)
          }
          const dokument = await odczytajWskazanyDokument(adapter.api, f.wfirmaDocId, f.idExternal, migawka, przypadek.wzId)
          if (!dokument) throw new BladPdfFaktury('Nie potwierdzono dokumentu Fakturowni tej paczki', 409)
        }
        pdf = await adapter.getInvoicePdf(f.wfirmaDocId)
      } catch (e) {
        if (e instanceof BladPdfFaktury) throw e
        throw new BladPdfFaktury(`Nie udało się pobrać PDF z Fakturowni: ${e instanceof Error ? e.message.slice(0, 200) : 'błąd'}`, 502)
      }
    }
  } else {
    if (f.program === 'wfirma') throw new BladPdfFaktury('Brak lokalnej kopii PDF tej faktury. Oryginał znajdziesz w archiwum wFirmy.', 409)
    throw new BladPdfFaktury('Program przypisany do tej faktury nie udostępnia PDF-u w Kompletorze.', 409)
  }
  await db.auditLog.create({ data: { entity: PODGLAD_AUDIT, entityId: orderId, actorId: deps.actorId, after: { cel: CEL_PDF_FAKTURY, zakres: 'PELNY', docId: f.wfirmaDocId } } })
  return { nazwaPliku: nazwa(f.number, f.wfirmaDocId), contentType: pdf.contentType, bytes: new Uint8Array(Buffer.from(pdf.base64, 'base64')), numer: f.number }
}

/**
 * PDF faktury zamówienia z programu „KSeF bezpośrednio”: wystawiona faktura bieżącej paczki (albo `packageNo`, albo
 * dokładnie wiersz `docId` = id faktury KSeF), przyjęta w KSeF albo wystawiona poza KSeF (osoba prywatna). Plik
 * z naszego generatora (`pdfDokumentuKsef`, wpis CEL_PDF_FAKTURY w dzienniku podglądów). Brak wystawionej = 404.
 */
async function pdfFakturyKsef(db: PrismaClient, orderId: string, deps: { actorId: string; packageNo?: number; docId?: string }): Promise<PdfFaktury> {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { packageNo: true } })
  if (!o) throw new BladPdfFaktury('To zamówienie nie ma jeszcze wystawionej faktury', 404)
  const wystawione = [...STATUSY_KSEF_WYSTAWIONE]
  const d = await db.ksefInvoiceDraft.findFirst({
    where: { orderId, returnId: '', rodzaj: 'VAT', numer: { not: null }, status: { in: wystawione }, ...(deps.docId ? { id: deps.docId } : { packageNo: deps.packageNo ?? o.packageNo }) },
    select: { id: true },
  })
  if (!d) throw new BladPdfFaktury('To zamówienie nie ma jeszcze wystawionej faktury', 404)
  // import w chwili użycia: pdf-ksef importuje z tego modułu (błąd i cel wpisu), więc statyczny import byłby cyklem
  const { pdfDokumentuKsef } = await import('./pdf-ksef')
  return pdfDokumentuKsef(db, d.id, { actorId: deps.actorId })
}
