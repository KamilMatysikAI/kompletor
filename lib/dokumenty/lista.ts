// Lista faktur i korekt (jak „Faktury i paragony” w BaseLinkerze). Jeden odczyt ze wszystkich
// programów: wFirma (próby `InvoiceAttempt`, korekty przy zwrotach `Return.correction*`) i KSeF bezpośrednio
// (`KsefInvoiceDraft`: faktury VAT i korekty KOR). Klient bazy firmy (RLS), tylko odczyt, strony liczone w bazie.
//
// Nabywca: lista nie odszyfrowuje danych klientów (masowy odczyt danych osobowych bez potrzeby); kolumna mówi „firma”
// albo „osoba prywatna”, a filtr „nabywca” szuka po e-mailu, telefonie albo NIP-ie skrótem (jak wyszukiwarka zamówień,
// lib/klienci/odczyt.ts), nazwisk nie przeszukujemy. Pełne dane nabywcy są na karcie zamówienia i w PDF.
import { FAKTUROWNIA_KEY } from '../fakturownia/ustawienia'
import { type InvoiceAttempt, type KsefInvoiceDraft, type PrismaClient, type Return } from '@prisma/client'
import { fakturyDoKorekty, opisDoKorekty } from '../ksef/do-korekty'
import type { Ton } from '../panel/statusy'
import { STATUS_KSEF_LABEL, type StatusKsef } from '../ksef/szkice'
import { fromWarsaw, toWarsaw } from '../rdzen/kalendarz'

export type ZakladkaFaktur = 'faktury' | 'korekty'
export type StanDokumentu = 'WYSTAWIONA' | 'W_KOLEJCE' | 'BLAD' | 'SZKIC' | 'POZA_KSEF'

/**
 * Filtr „Stan” listy: wszystkie wystawione (wFirma, przyjęte w KSeF, wystawione poza KSeF), tylko faktury w KSeF
 * (zwykle firmy z NIP-em), tylko wystawione poza KSeF (osoby prywatne), do wystawienia albo w drodze (szkice, kolejka),
 * błąd wystawienia.
 */
export const FILTRY_STANU = ['wystawione', 'ksef', 'poza_ksef', 'w_toku', 'blad'] as const
export type FiltrStanu = (typeof FILTRY_STANU)[number]
export const ETYKIETA_FILTRU_STANU: Record<FiltrStanu, string> = {
  wystawione: 'Wystawione (wszystkie)',
  ksef: 'Wysłane do KSeF',
  poza_ksef: 'Wystawione poza KSeF (osoby prywatne)',
  w_toku: 'Do wystawienia albo w drodze',
  blad: 'Błąd wystawienia',
}
export const filtrStanu = (v: string | null | undefined): FiltrStanu | null => ((FILTRY_STANU as readonly string[]).includes(v ?? '') ? (v as FiltrStanu) : null)

export interface WierszFaktury {
  /** Klucz akcji: `w:<próba>` (wFirma), `k:<wiersz KSeF>`, `z:<zwrot>` (korekta wFirmy). */
  klucz: string
  rodzaj: 'faktura' | 'korekta'
  program: 'wfirma' | 'ksef' | typeof FAKTUROWNIA_KEY
  /** Numer z programu do faktur (wFirma) albo z naszej serii (KSeF); null = jeszcze bez numeru. */
  numer: string | null
  /** Nasz identyfikator dokumentu (pod numerem z programu). */
  nasz: string
  orderId: string
  zamowienie: string
  nabywca: 'firma' | 'osoba prywatna'
  bruttoGr: number | null
  data: Date
  /** Data wystawienia (RRRR-MM-DD) dokumentu programu wbudowanego z numerem; null = szkic albo wFirma (pokazujemy `data`). */
  dataWystawienia: string | null
  /** Faktura do korekty (brak z rozliczeniem albo anulowanie po wystawieniu): tekst znacznika; null = nie. */
  doKorekty: string | null
  stan: StanDokumentu
  stanTekst: string
  ton: Ton
  ksefNumer: string | null
  blad: string | null
  /** PDF: z programu (wFirma, `docId`) albo z naszego generatora (`draftId`); null = brak pliku. */
  pdf: { wfirmaDocId: string } | { draftId: string } | null
  /** „Ponów”: tor ponowienia; null = nic do ponowienia. */
  ponow: 'ksef' | null
  /** Faktura: można zgłosić korektę (zwrot zamówienia); korekta: zwrot, z którego powstała. */
  returnId: string | null
  /** Korekta: numer faktury korygowanej. */
  korygowana: string | null
}

export interface FiltryFaktur {
  zakladka: ZakladkaFaktur
  seria?: string
  numer?: string
  /** 1–12 */
  miesiac?: number
  rok?: number
  /** Zamówienia z wyszukiwania po e-mailu, telefonie albo NIP-ie (null = bez filtra). */
  zamowieniaNabywcy?: string[] | null
  tylkoBledy?: boolean
  /** Stan dokumentu (null = wszystkie); `tylkoBledy` = to samo co `blad` (stary adres `blad=tak`). */
  stan?: FiltrStanu | null
  /** Strona: ile dokumentów (domyślnie 50, najwyżej 250) i ile pominąć od początku. */
  ile?: number
  pomin?: number
}

export const NA_STRONE_DOMYSLNIE = 50
export const NA_STRONE_MAX = 250

const TON: Record<StanDokumentu, Ton> = { WYSTAWIONA: 'sukces', W_KOLEJCE: 'info', BLAD: 'blad', SZKIC: 'neutralny', POZA_KSEF: 'neutralny' }

/**
 * Skrót komunikatu do kolumny „Stan” (przegląd, ekran): najwyżej `max` znaków, cięcie na granicy słowa z „…”,
 * nigdy w pół słowa; `caly` = pełny tekst do rozwinięcia, gdy skrót coś uciął (null = mieści się w całości).
 */
export function skrotKomunikatu(tekst: string, max = 160): { skrot: string; caly: string | null } {
  const t = tekst.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return { skrot: t, caly: null }
  let ciecie = t.slice(0, max - 1)
  // ostatnia spacja, jeśli nie zjada więcej niż połowy; inaczej (jedno długie słowo, np. numer) twarde cięcie
  const spacja = ciecie.lastIndexOf(' ')
  if (spacja >= max / 2) ciecie = ciecie.slice(0, spacja)
  return { skrot: `${ciecie.replace(/[\s,;:(–-]+$/u, '')}…`, caly: t }
}

/** Stan wiersza KSeF słowem (czysta funkcja). */
export function stanKsef(status: string, ksefNumer: string | null): { stan: StanDokumentu; tekst: string } {
  const s = status as StatusKsef
  // numer KSeF osobną linią na liście (długi ciąg bez spacji nie mieści się w odznace na 390 px)
  if (s === 'PRZYJETA') return { stan: 'WYSTAWIONA', tekst: ksefNumer ? 'Wysłana do KSeF' : 'Przyjęta w KSeF' }
  if (s === 'WYSTAWIONA_POZA_KSEF') return { stan: 'WYSTAWIONA', tekst: 'Wystawiona poza KSeF (osoba prywatna)' }
  if (s === 'WYSYLANA' || s === 'WYSLANA') return { stan: 'W_KOLEJCE', tekst: STATUS_KSEF_LABEL[s] }
  if (s === 'ODRZUCONA' || s === 'BLAD_WYSYLKI' || s === 'BLAD_WALIDACJI') return { stan: 'BLAD', tekst: STATUS_KSEF_LABEL[s] }
  if (s === 'POZA_KSEF') return { stan: 'POZA_KSEF', tekst: 'Poza KSeF (osoba prywatna)' }
  return { stan: 'SZKIC', tekst: 'Szkic: czeka na wysyłkę do KSeF' }
}

/** Stan próby wFirmy słowem (czysta funkcja). */
export function stanWfirmy(state: string): { stan: StanDokumentu; tekst: string } {
  if (state === 'ISSUED') return { stan: 'WYSTAWIONA', tekst: 'Wystawiona' }
  if (state === 'SENDING' || state === 'UNKNOWN') return { stan: 'W_KOLEJCE', tekst: state === 'SENDING' ? 'W kolejce' : 'W kolejce: sprawdzamy w programie, czy powstała' }
  return { stan: 'BLAD', tekst: 'Błąd wystawienia' }
}

function zakresDat(f: FiltryFaktur): { gte: Date; lt: Date } | null {
  if (!f.rok) return null
  if (f.miesiac) {
    const mm = String(f.miesiac).padStart(2, '0')
    const nast = f.miesiac === 12 ? `${f.rok + 1}-01-01` : `${f.rok}-${String(f.miesiac + 1).padStart(2, '0')}-01`
    return { gte: fromWarsaw(`${f.rok}-${mm}-01`, 0), lt: fromWarsaw(nast, 0) }
  }
  return { gte: fromWarsaw(`${f.rok}-01-01`, 0), lt: fromWarsaw(`${f.rok + 1}-01-01`, 0) }
}

// Filtry seria/numer/stan i porządek liczy baza (jedno zapytanie na stronę razem z liczbą wszystkich), więc lista
// ma strony bez górnego limitu. Jedno stałe zapytanie na zakładkę, wszystkie filtry jako parametry: filtr pusty
// (null) jest wyłączony warunkiem `param IS NULL OR …`. Dokument programu wbudowanego z numerem liczy się po dacie
// wystawienia (północ w Warszawie), jak eksport CSV dla księgowej; szkic bez numeru po chwili utworzenia. `src`: w = próba wFirmy (ostatnia próba paczki),
// z = korekta wFirmy (zwrot), k = dokument KSeF. Daty jako ISO przeliczone na UTC (kolumny `timestamp` Prismy
// trzymają czas UTC). Wynik: zawsze co najmniej jeden wiersz z liczbą `n`; `src`/`id` puste, gdy strona jest pusta.
type WierszStrony = { n: number; src: 'w' | 'z' | 'k' | null; id: string | null }

function parametry(f: FiltryFaktur) {
  const d = zakresDat(f)
  const seria = f.seria?.trim().toLowerCase() || null
  const numer = f.numer?.trim().toLowerCase() || null
  return {
    od: d ? d.gte.toISOString() : null,
    do: d ? d.lt.toISOString() : null,
    zam: f.zamowieniaNabywcy ?? null,
    seria,
    numer,
    bledy: !!f.tylkoBledy,
    stan: f.stan ?? null,
  }
}


function stronaFaktur(db: PrismaClient, f: FiltryFaktur, ile: number, pomin: number): Promise<WierszStrony[]> {
  const { od, do: przed, zam, seria, numer, bledy, stan } = parametry(f)
  return db.$queryRaw<WierszStrony[]>`WITH d AS (
      SELECT * FROM (SELECT DISTINCT ON (p."orderId", p."packageNo") 'w'::text AS src, p.id, p."orderId" AS order_id,
          p.number AS numer, NULL::text AS ksef, p.state = 'FAILED' AS blad, p."createdAt" AS data,
          CASE WHEN p.state = 'ISSUED' THEN 'wystawiona' WHEN p.state = 'FAILED' THEN 'blad' ELSE 'w_toku' END AS st
        FROM "InvoiceAttempt" p
        WHERE (${od}::timestamptz IS NULL OR p."createdAt" >= (${od}::timestamptz AT TIME ZONE 'UTC'))
          AND (${przed}::timestamptz IS NULL OR p."createdAt" < (${przed}::timestamptz AT TIME ZONE 'UTC'))
          AND (${zam}::text[] IS NULL OR p."orderId" = ANY(${zam}::text[]))
        ORDER BY p."orderId", p."packageNo", p."attemptNo" DESC) w
      UNION ALL
      SELECT 'k'::text, k.id, k."orderId", k.numer, k."ksefNumer", k.status IN ('ODRZUCONA', 'BLAD_WYSYLKI', 'BLAD_WALIDACJI'), (CASE WHEN k.numer IS NOT NULL AND k."dataWystawienia" IS NOT NULL THEN ((k."dataWystawienia"::date)::timestamp AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'UTC' ELSE k."createdAt" END),
          CASE WHEN k.status = 'PRZYJETA' THEN 'ksef' WHEN k.status = 'WYSTAWIONA_POZA_KSEF' THEN 'poza_ksef'
            WHEN k.status IN ('ODRZUCONA', 'BLAD_WYSYLKI', 'BLAD_WALIDACJI') THEN 'blad' ELSE 'w_toku' END
        FROM "KsefInvoiceDraft" k
        WHERE k.rodzaj = 'VAT'
          AND (${od}::timestamptz IS NULL OR (CASE WHEN k.numer IS NOT NULL AND k."dataWystawienia" IS NOT NULL THEN ((k."dataWystawienia"::date)::timestamp AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'UTC' ELSE k."createdAt" END) >= (${od}::timestamptz AT TIME ZONE 'UTC'))
          AND (${przed}::timestamptz IS NULL OR (CASE WHEN k.numer IS NOT NULL AND k."dataWystawienia" IS NOT NULL THEN ((k."dataWystawienia"::date)::timestamp AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'UTC' ELSE k."createdAt" END) < (${przed}::timestamptz AT TIME ZONE 'UTC'))
          AND (${zam}::text[] IS NULL OR k."orderId" = ANY(${zam}::text[]))
    ), x AS (
      SELECT d.src, d.id, d.data FROM d LEFT JOIN "Order" o ON o.id = d.order_id
      WHERE (${seria}::text IS NULL OR left(lower(coalesce(d.numer, '')), length(${seria}::text)) = ${seria}::text)
        AND (${numer}::text IS NULL OR strpos(lower(coalesce(d.numer, '')), ${numer}::text) > 0
          OR strpos(lower(coalesce(o."channelNumber", o."externalId", d.order_id)), ${numer}::text) > 0
          OR strpos(lower(coalesce(d.ksef, '')), ${numer}::text) > 0)
        AND (NOT ${bledy}::boolean OR d.blad)
        AND (${stan}::text IS NULL OR d.st = ${stan}::text OR (${stan}::text = 'wystawione' AND d.st IN ('wystawiona', 'ksef', 'poza_ksef')))
    ), s AS (SELECT x.src, x.id, x.data FROM x ORDER BY x.data DESC, x.src, x.id DESC LIMIT ${ile}::int OFFSET ${pomin}::int)
    SELECT (SELECT count(*)::int FROM x) AS n, s.src, s.id FROM (SELECT 1) j LEFT JOIN s ON true ORDER BY s.data DESC, s.src, s.id DESC`
}

function stronaKorekt(db: PrismaClient, f: FiltryFaktur, ile: number, pomin: number): Promise<WierszStrony[]> {
  const { od, do: przed, zam, seria, numer, bledy, stan } = parametry(f)
  return db.$queryRaw<WierszStrony[]>`WITH d AS (
      SELECT 'z'::text AS src, r.id, r."orderId" AS order_id, r."correctionDocId" AS numer, NULL::text AS ksef,
          (r."correctionDocId" IS NULL AND COALESCE(r."correctionState"::text, 'FAILED') = 'FAILED') AS blad, r."updatedAt" AS data,
          CASE WHEN r."correctionDocId" IS NOT NULL THEN 'wystawiona'
            WHEN COALESCE(r."correctionState"::text, 'FAILED') = 'FAILED' THEN 'blad' ELSE 'w_toku' END AS st
        FROM "Return" r
        WHERE r."invoiceDocId" IS NOT NULL AND (r."correctionState" IS NOT NULL OR r."correctionDocId" IS NOT NULL)
          AND (${od}::timestamptz IS NULL OR r."createdAt" >= (${od}::timestamptz AT TIME ZONE 'UTC'))
          AND (${przed}::timestamptz IS NULL OR r."createdAt" < (${przed}::timestamptz AT TIME ZONE 'UTC'))
          AND (${zam}::text[] IS NULL OR r."orderId" = ANY(${zam}::text[]))
      UNION ALL
      SELECT 'k'::text, k.id, k."orderId", k.numer, k."ksefNumer", k.status IN ('ODRZUCONA', 'BLAD_WYSYLKI', 'BLAD_WALIDACJI'), (CASE WHEN k.numer IS NOT NULL AND k."dataWystawienia" IS NOT NULL THEN ((k."dataWystawienia"::date)::timestamp AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'UTC' ELSE k."createdAt" END),
          CASE WHEN k.status = 'PRZYJETA' THEN 'ksef' WHEN k.status = 'WYSTAWIONA_POZA_KSEF' THEN 'poza_ksef'
            WHEN k.status IN ('ODRZUCONA', 'BLAD_WYSYLKI', 'BLAD_WALIDACJI') THEN 'blad' ELSE 'w_toku' END
        FROM "KsefInvoiceDraft" k
        WHERE k.rodzaj = 'KOR'
          AND (${od}::timestamptz IS NULL OR (CASE WHEN k.numer IS NOT NULL AND k."dataWystawienia" IS NOT NULL THEN ((k."dataWystawienia"::date)::timestamp AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'UTC' ELSE k."createdAt" END) >= (${od}::timestamptz AT TIME ZONE 'UTC'))
          AND (${przed}::timestamptz IS NULL OR (CASE WHEN k.numer IS NOT NULL AND k."dataWystawienia" IS NOT NULL THEN ((k."dataWystawienia"::date)::timestamp AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'UTC' ELSE k."createdAt" END) < (${przed}::timestamptz AT TIME ZONE 'UTC'))
          AND (${zam}::text[] IS NULL OR k."orderId" = ANY(${zam}::text[]))
    ), x AS (
      SELECT d.src, d.id, d.data FROM d LEFT JOIN "Order" o ON o.id = d.order_id
      WHERE (${seria}::text IS NULL OR left(lower(coalesce(d.numer, '')), length(${seria}::text)) = ${seria}::text)
        AND (${numer}::text IS NULL OR strpos(lower(coalesce(d.numer, '')), ${numer}::text) > 0
          OR strpos(lower(coalesce(o."channelNumber", o."externalId", d.order_id)), ${numer}::text) > 0
          OR strpos(lower(coalesce(d.ksef, '')), ${numer}::text) > 0)
        AND (NOT ${bledy}::boolean OR d.blad)
        AND (${stan}::text IS NULL OR d.st = ${stan}::text OR (${stan}::text = 'wystawione' AND d.st IN ('wystawiona', 'ksef', 'poza_ksef')))
    ), s AS (SELECT x.src, x.id, x.data FROM x ORDER BY x.data DESC, x.src, x.id DESC LIMIT ${ile}::int OFFSET ${pomin}::int)
    SELECT (SELECT count(*)::int FROM x) AS n, s.src, s.id FROM (SELECT 1) j LEFT JOIN s ON true ORDER BY s.data DESC, s.src, s.id DESC`
}

/**
 * Strona dokumentów zakładki, najnowsze pierwsze, i liczba wszystkich pasujących (do „1–50 z 312”). Bez danych
 * osobowych (patrz nagłówek). Klient bazy firmy: zapytanie surowe też idzie przez RLS.
 */
export async function listaFaktur(db: PrismaClient, f: FiltryFaktur): Promise<{ wiersze: WierszFaktury[]; razem: number }> {
  const zam = f.zamowieniaNabywcy ?? null
  if (zam && !zam.length) return { wiersze: [], razem: 0 }
  const ile = Math.min(Math.max(Math.floor(f.ile ?? NA_STRONE_DOMYSLNIE), 1), NA_STRONE_MAX)
  const pomin = Math.max(Math.floor(f.pomin ?? 0), 0)
  const wynik = await (f.zakladka === 'faktury' ? stronaFaktur : stronaKorekt)(db, f, ile, pomin)
  const razem = wynik[0]?.n ?? 0
  const strona = wynik.flatMap((r) => (r.src && r.id ? [{ src: r.src, id: r.id }] : []))
  const ids = (src: string) => strona.filter((r) => r.src === src).map((r) => r.id)
  const [proby, zwroty, ksef] = await Promise.all([
    ids('w').length ? db.invoiceAttempt.findMany({ where: { id: { in: ids('w') } } }) : [],
    ids('z').length ? db.return.findMany({ where: { id: { in: ids('z') } } }) : [],
    ids('k').length ? db.ksefInvoiceDraft.findMany({ where: { id: { in: ids('k') } } }) : [],
  ])
  const doKorygowanych = ksef.flatMap((k) => (k.korygowanaId ? [k.korygowanaId] : []))
  const korygowane = new Map(
    (doKorygowanych.length ? await db.ksefInvoiceDraft.findMany({ where: { id: { in: doKorygowanych } }, select: { id: true, numer: true } }) : []).map((k) => [k.id, k.numer]),
  )
  const wg = new Map<string, WierszFaktury>()
  for (const p of proby) wg.set(`w:${p.id}`, wierszZProgramu(p))
  for (const r of zwroty) wg.set(`z:${r.id}`, wierszKorektyWfirmy(r))
  for (const k of ksef) wg.set(`k:${k.id}`, wierszKsef(k, korygowane))
  const wiersze = strona.flatMap((r) => wg.get(`${r.src}:${r.id}`) ?? [])
  const doZamowien = [...new Set(wiersze.map((w) => w.orderId))]
  const zamowienia = new Map(
    (doZamowien.length ? await db.order.findMany({ where: { id: { in: doZamowien } }, select: { id: true, externalId: true, channelNumber: true, wantInvoiceNip: true, totalGross: true } }) : []).map(
      (o) => [o.id, { numer: o.channelNumber ?? o.externalId, firma: o.wantInvoiceNip, brutto: Math.round(Number(o.totalGross) * 100) }] as const,
    ),
  )
  const faktKsef = ksef.filter((k) => k.rodzaj === 'VAT' && k.numer).map((k) => k.id)
  const doKorekty = new Map((await fakturyDoKorekty(db, { ids: faktKsef })).map((x) => [`k:${x.id}`, opisDoKorekty(x)]))
  for (const w of wiersze) {
    w.doKorekty = doKorekty.get(w.klucz) ?? null
    const zm = zamowienia.get(w.orderId)
    w.zamowienie = zm?.numer ?? w.orderId
    w.nabywca = zm?.firma ? 'firma' : 'osoba prywatna'
    if (w.bruttoGr === null && w.rodzaj === 'faktura' && zm) w.bruttoGr = zm.brutto
  }
  return { wiersze, razem }
}

function wierszZProgramu(p: InvoiceAttempt): WierszFaktury {
  const s = stanWfirmy(p.state)
  return {
    klucz: `w:${p.id}`,
    rodzaj: 'faktura',
    program: p.program === FAKTUROWNIA_KEY ? FAKTUROWNIA_KEY : 'wfirma',
    numer: p.number,
    nasz: p.idExternal,
    orderId: p.orderId,
    zamowienie: '',
    nabywca: 'osoba prywatna',
    bruttoGr: null,
    data: p.createdAt,
    dataWystawienia: null,
    doKorekty: null,
    stan: s.stan,
    stanTekst: s.tekst,
    ton: TON[s.stan],
    ksefNumer: null,
    blad: p.state === 'FAILED' ? p.lastError : null,
    pdf: p.program === FAKTUROWNIA_KEY && p.state === 'ISSUED' && p.wfirmaDocId ? { wfirmaDocId: p.wfirmaDocId } : null,
    ponow: null,
    returnId: null,
    korygowana: null,
  }
}

function wierszKorektyWfirmy(r: Return): WierszFaktury {
  const s = r.correctionDocId ? stanWfirmy('ISSUED') : stanWfirmy(r.correctionState ?? 'FAILED')
  return {
    klucz: `z:${r.id}`,
    rodzaj: 'korekta',
    program: 'wfirma',
    numer: r.correctionDocId,
    nasz: `zwrot/${r.id}`,
    orderId: r.orderId,
    zamowienie: '',
    nabywca: 'osoba prywatna',
    bruttoGr: null,
    data: r.updatedAt,
    dataWystawienia: null,
    doKorekty: null,
    stan: s.stan,
    stanTekst: s.tekst,
    ton: TON[s.stan],
    ksefNumer: null,
    blad: r.correctionState === 'FAILED' ? r.lastError : null,
    pdf: null,
    ponow: null,
    returnId: r.id,
    korygowana: r.invoiceDocId,
  }
}

function wierszKsef(k: KsefInvoiceDraft, korygowane: Map<string, string | null>): WierszFaktury {
  const s = stanKsef(k.status, k.ksefNumer)
  return {
    klucz: `k:${k.id}`,
    rodzaj: k.rodzaj === 'KOR' ? 'korekta' : 'faktura',
    program: 'ksef',
    numer: k.numer,
    nasz: k.id,
    orderId: k.orderId,
    zamowienie: '',
    nabywca: 'osoba prywatna',
    bruttoGr: k.bruttoGr,
    data: k.createdAt,
    dataWystawienia: k.numer && k.dataWystawienia ? k.dataWystawienia : null,
    doKorekty: null,
    stan: s.stan,
    stanTekst: s.tekst,
    ton: TON[s.stan],
    ksefNumer: k.ksefNumer,
    // WYSLANA z komunikatem = stan do sprawdzenia po nieudanym odczycie: pokazujemy go, bez tonu błędu;
    // PRZYJETA z komunikatem = dubel albo numer KSeF/UPO do sprawdzenia ręcznie
    blad: s.stan === 'BLAD' ? (k.lastError ?? s.tekst) : k.status === 'WYSLANA' || k.status === 'PRZYJETA' ? k.lastError : null,
    // PDF tylko dokumentu przyjętego w KSeF albo wystawionego poza KSeF (osoba prywatna): wizualizacja niewysłanej
    // faktury mogłaby trafić do klienta jako faktura
    pdf: (k.status === 'PRZYJETA' || k.status === 'WYSTAWIONA_POZA_KSEF') && k.numer && k.dataWystawienia ? { draftId: k.id } : null,
    // szkic poza KSeF (osoba prywatna): „Wystaw fakturę” tym samym torem (wyslijDoKsef kieruje go do wystawienia w Kompletorze)
    ponow: k.status === 'ODRZUCONA' || k.status === 'BLAD_WYSYLKI' || k.status === 'ZLOZONA' || k.status === 'ODLOZONA' || k.status === 'WYSLANA' || k.status === 'POZA_KSEF' ? 'ksef' : null,
    returnId: k.returnId || null,
    korygowana: k.korygowanaId ? (korygowane.get(k.korygowanaId) ?? null) : null,
  }
}

/** Miesiąc i rok „teraz” w Warszawie (domyślny filtr listy). */
export function biezacyOkres(now = new Date()): { rok: number; miesiac: number } {
  const [r, m] = toWarsaw(now).day.split('-')
  return { rok: Number(r), miesiac: Number(m) }
}
