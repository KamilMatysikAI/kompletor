// PDF faktury wystawionej w Kompletorze wgrywany do zamówienia w kanale sprzedaży (Allegro: kupujący widzi go
// w szczegółach zakupu). Kolejka w `ChannelInvoiceUpload`, jeden wiersz na zamówienie i dokument (unikalność daje
// idempotencję planu). Plan i wykonanie idą w zadaniu workera `kanaly-zapis` obok statusów i numerów nadania.
//
// Plan: konta z adapterem, który deklaruje `order.invoice.write`, z włączonym wyłącznikiem „Wgrywaj faktury do zamówień”
// (`fakturyDoKanaluWlaczone`, domyślnie wyłączony). Zamówienia tego konta, w których kupujący poprosił o fakturę
// (`wantInvoiceNip`), bez dosyłek i anulowanych, z fakturą wystawioną w ostatnich 2 dobach: wFirma = próba `InvoiceAttempt`
// ISSUED z numerem, „KSeF bezpośrednio” = wiersz faktury KSeF z `fakturyKsefZamowien`. Konto w podglądzie dostaje wiersz
// CIEN („wgrałbym”), konto pracujące bez zapisu nie dostaje nic (jak statusy w lib/kanaly/zapis-host.ts).
//
// Wykonanie: każdy wiersz osobno w try/catch (błąd jednego nie zatrzymuje reszty), zajęcie atomowe `FOR UPDATE SKIP
// LOCKED`, bez ponowień w tym samym przebiegu (następna próba po odstępie, najwyżej MAX_PROB_FAKTURY prób). Adapter przed
// zapisem czyta faktury zamówienia w kanale, więc wiersz porzucony w trakcie zapisu wraca do kolejki bez ryzyka drugiego
// pliku. Trwały błąd = stan BLAD, alert dla biura i „Ponów” na karcie zamówienia.
//
// Bez danych nabywcy: w bazie, alertach i logach tylko numer faktury, numer zamówienia i komunikat kanału. Sam PDF żyje
// w pamięci przebiegu (pobranie zostawia wpis w dzienniku podglądów jak każde pobranie PDF faktury).
import type { Channel, ChannelInvoiceState, ChannelMode, Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { createAccountAdapter, loadChannelAccounts, type ChannelAccountSettings } from '../adaptery/konta'
import { type ChannelAdapter, type Capability, FAKTURY_DO_KANALU_WYLACZONE, fakturyDoKanaluWlaczone, hasOrderInvoiceWriter, type WriteOutcome } from '../adaptery/kontrakt'
import { deriveReference } from '../adaptery/rejestr'
import { executeWrite } from '../adaptery/zapis'
import { ODLOZENIE_WYLACZONEGO_MS } from '../integracje/oslona'
import { alert } from '../rdzen/stan'
import { SourceError } from '../zrodla/http'
import { ustawieniaDokumentowFirmy } from '../dokumenty/firma'
import { fakturyKsefZamowien } from '../dokumenty/faktury-do-maila'
import { BladPdfFaktury, pdfFakturyZamowienia } from '../dokumenty/pdf'
import { when } from '../panel/format'
import { type HostCtx, OKNO_PLANOWANIA_MS, powodBlokady } from './zapis-host'

export const ZDOLNOSC_FAKTURY: Capability = 'order.invoice.write'
/** Alert dla biura: faktura nie weszła do zamówienia w kanale (trzeba wgrać ręcznie albo kliknąć „Ponów wgranie”). */
export const ALERT_FAKTURA_KANAL = 'KANAL_FAKTURA_BLAD'
/** Kto pobiera PDF faktury do kanału (wpis w dzienniku podglądów danych klienta). */
export const AKTOR_FAKTURY_KANAL = 'system:faktury-kanal'
/** Najwięcej prób jednego wiersza (przejściowe błędy kanału albo programu do faktur), potem BLAD i alert. */
export const MAX_PROB_FAKTURY = 8
const BACKOFF_MS = [60_000, 120_000, 300_000, 600_000, 1_800_000, 3_600_000]
/** Wiersz w WYSYLANIE dłużej niż tyle = przebieg padł w trakcie; wraca do kolejki (adapter czyta przed zapisem). */
const PORZUCONY_MS = 10 * 60_000
const PACZKA = 10
const PRZEBIEG_MS = 4 * 60_000
/** Zamówienia starsze niż tyle nie są brane pod uwagę przy szukaniu świeżych faktur (ogranicza zapytanie). */
const OKNO_ZAMOWIEN_MS = 60 * 24 * 3600_000

const accLabel = (a: { channel: Channel; channelAccountId: string }) => `${a.channel}/${a.channelAccountId}`
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500)
const adapterOpts = (ctx: HostCtx) => ({ ...(ctx.fetch ? { fetch: ctx.fetch } : {}), ...(ctx.http ? { http: ctx.http } : {}), ...(ctx.now ? { oslona: { now: () => ctx.now! } } : {}) })
/** Powód przy nieoczekiwanym wyjątku w trakcie wgrywania (szczegół tylko w logu serwera, nie na karcie). */
export const BLAD_WEWNETRZNY_FAKTURY = 'błąd Kompletora w trakcie wgrywania; szczegóły są w logu serwera'
/** Powody zapisane przez Kompletor (pobranie PDF, wyłącznik, błąd wewnętrzny), nie odpowiedź Allegro. */
const POWOD_KOMPLETORA_RE = /(?:^|: )(?:nie udało się pobrać PDF|nic nie wysłano|błąd Kompletora|zamówienia nie ma w bazie)/
/** Powód z odpowiedzi Allegro: kod HTTP, odmowa, skan pliku, wpis bez pliku, brak formularza albo brak odpowiedzi. */
const POWOD_ALLEGRO_RE = /HTTP \d{3}|Allegro (?:odrzuciło|odmówiło|ma już)|w Allegro jest wpis|formularza nie ma w Allegro|brak odpowiedzi Allegro/
/** Czy powód błędu wgrania pochodzi z Allegro (etykieta „Powód (Allegro)” na karcie), a nie z Kompletora. */
export const powodZAllegro = (powod: string | null): boolean => !!powod && !POWOD_KOMPLETORA_RE.test(powod) && POWOD_ALLEGRO_RE.test(powod)
const BEZ_DOSYLEK: Prisma.OrderWhereInput = { NOT: { externalId: { contains: '#dosle-' } } }

/** Klucz idempotencji wgrania: firma + zamówienie + dokument (ten sam przy każdym ponowieniu). */
export const refFaktury = (organizationId: string, orderId: string, docId: string) => deriveReference([organizationId, 'kanal-faktura', orderId, docId])

/** Nazwa pliku w kanale z numeru faktury: same znaki ASCII (litery bez ogonków), reszta na „-”. */
export function nazwaPlikuFaktury(numer: string): string {
  const ascii = numer
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[łŁ]/g, (c) => (c === 'ł' ? 'l' : 'L'))
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return `faktura-${ascii || 'bez-numeru'}.pdf`
}

// ─── Plan ────────────────────────────────────────────────────────────────────

export interface PlanFaktur {
  /** nowe wiersze do wgrania (OCZEKUJE) */
  zaplanowane: number
  /** nowe wiersze „wgrałbym” (konto w podglądzie) */
  cien: number
  /** wiersze CIEN przywrócone do kolejki po przełączeniu konta na pracę z zapisem */
  przywrocone: number
  bledyPlanu: string[]
}

interface KontoFaktur {
  settings: ChannelAccountSettings
  /** null = zapisze; tekst = konto w podglądzie (wiersz CIEN z tym powodem) */
  cien: string | null
}

async function kontaFaktur(db: PrismaClient, ctx: Pick<HostCtx, 'registry'>): Promise<KontoFaktur[]> {
  const modes = new Map((await db.channelConfig.findMany({ where: { active: true }, select: { channel: true, channelAccountId: true, statusMode: true } })).map((r) => [accLabel(r), r.statusMode]))
  const out: KontoFaktur[] = []
  for (const s of await loadChannelAccounts(db)) {
    const mode: ChannelMode | undefined = modes.get(accLabel(s))
    const manifest = ctx.registry.get(s.adapterKey)?.manifest ?? null
    if (!mode || !manifest || manifest.readOnly || !manifest.capabilities.includes(ZDOLNOSC_FAKTURY)) continue
    // wyłącznik konta domyślnie wyłączony: brak pola = ani wiersza, ani żądania
    if (!fakturyDoKanaluWlaczone(s.config)) continue
    const why = powodBlokady(s, mode, manifest, ZDOLNOSC_FAKTURY)
    // konto pracujące, które i tak nie zapisze (zapis wyłączony, wyłączone po błędach): bez wierszy, jak statusy
    if (why && mode === 'PRACA') continue
    out.push({ settings: s, cien: why })
  }
  return out
}

/** Wystawione faktury zamówień (dokument, numer, chwila wystawienia) wg programu firmy. */
async function wystawioneFaktury(db: PrismaClient, orderIds: string[]): Promise<{ orderId: string; docId: string; numer: string; at: Date }[]> {
  if (!orderIds.length) return []
  const program = (await ustawieniaDokumentowFirmy(db)).program
  if (program === 'ksef') {
    return (await fakturyKsefZamowien(db, orderIds)).flatMap((f) => (f.numer ? [{ orderId: f.orderId, docId: f.docId, numer: f.numer, at: f.at }] : []))
  }
  if (program !== 'wfirma') return []
  const rows = await db.invoiceAttempt.findMany({
    where: { orderId: { in: orderIds }, state: 'ISSUED', wfirmaDocId: { not: null }, number: { not: null } },
    select: { orderId: true, wfirmaDocId: true, number: true, updatedAt: true },
  })
  return rows.map((r) => ({ orderId: r.orderId, docId: r.wfirmaDocId!, numer: r.number!, at: r.updatedAt }))
}

/**
 * Plan wgrań: zamówienia kont z włączonym wyłącznikiem, z fakturą wystawioną w ostatnich 2 dobach i bez wiersza
 * w kolejce. Ponowny plan nie dokłada wierszy (unikalność firma + zamówienie + dokument). Błąd jednego konta nie
 * zatrzymuje pozostałych (`bledyPlanu`).
 */
export async function planujFakturyDoKanalu(db: PrismaClient, ctx: Pick<HostCtx, 'registry' | 'now'>): Promise<PlanFaktur> {
  const now = ctx.now ?? new Date()
  const since = new Date(now.getTime() - OKNO_PLANOWANIA_MS)
  const organizationId = organizationIdOf(db)
  const stats: PlanFaktur = { zaplanowane: 0, cien: 0, przywrocone: 0, bledyPlanu: [] }
  let konta: KontoFaktur[]
  try {
    konta = await kontaFaktur(db, ctx)
  } catch (e) {
    stats.bledyPlanu.push(`faktury do kanału: ${msg(e)}`)
    return stats
  }
  for (const k of konta) {
    const acc = { channel: k.settings.channel, channelAccountId: k.settings.channelAccountId }
    try {
      // konto przełączone z podglądu na pracę z zapisem: świeże „wgrałbym” wracają do kolejki
      if (!k.cien) {
        const r = await db.channelInvoiceUpload.updateMany({ where: { ...acc, state: 'CIEN', createdAt: { gte: since } }, data: { state: 'OCZEKUJE', nextAttemptAt: now, doneAt: null, lastError: null, attempts: 0 } })
        stats.przywrocone += r.count
      }
      const orders = await db.order.findMany({
        // tylko zamówienia główne: paczki z podziału (`#paczka-n`) i dosyłki mają własne faktury, których nie wgrywamy
        where: { ...acc, parentOrderId: null, wantInvoiceNip: true, status: { not: 'ANULOWANE' }, createdAt: { gte: new Date(now.getTime() - OKNO_ZAMOWIEN_MS) }, AND: [BEZ_DOSYLEK] },
        select: { id: true },
        take: 5000,
      })
      const faktury = (await wystawioneFaktury(db, orders.map((o) => o.id))).filter((f) => f.at >= since)
      if (!faktury.length) continue
      const data: Prisma.ChannelInvoiceUploadCreateManyInput[] = faktury.map((f) => ({
        ...acc,
        orderId: f.orderId,
        docId: f.docId,
        invoiceNumber: f.numer.slice(0, 100),
        state: (k.cien ? 'CIEN' : 'OCZEKUJE') satisfies ChannelInvoiceState,
        reference: refFaktury(organizationId, f.orderId, f.docId),
        nextAttemptAt: now,
        createdAt: now,
        ...(k.cien ? { doneAt: now, lastError: `nic nie wysłano: ${k.cien}`.slice(0, 1000) } : {}),
      }))
      const n = (await db.channelInvoiceUpload.createMany({ data, skipDuplicates: true })).count
      if (k.cien) stats.cien += n
      else stats.zaplanowane += n
    } catch (e) {
      stats.bledyPlanu.push(`faktury ${accLabel(acc)}: ${msg(e)}`)
    }
  }
  return stats
}

// ─── Wykonanie ───────────────────────────────────────────────────────────────

export interface WykonanieFaktur {
  wgrane: number
  ponowienia: number
  bledy: number
  /** wiersze porzucone w trakcie zapisu, wrócone do kolejki */
  porzucone: number
}

type Zajety = { id: string; orderId: string; channel: Channel; channelAccountId: string; docId: string; invoiceNumber: string; reference: string; attempts: number }

async function zajmij(db: PrismaClient, now: Date): Promise<Zajety[]> {
  // zajęcie atomowe: dwa przebiegi workera nie dostaną tego samego wiersza; próba liczy się przy zajęciu
  return db.$queryRaw<Zajety[]>`
    UPDATE "ChannelInvoiceUpload" w SET state = 'WYSYLANIE', "lockedAt" = ${now}, attempts = w.attempts + 1
    WHERE w.id IN (
      SELECT id FROM "ChannelInvoiceUpload" WHERE state = 'OCZEKUJE' AND "nextAttemptAt" <= ${now}
      ORDER BY "createdAt", id LIMIT ${PACZKA} FOR UPDATE SKIP LOCKED)
    RETURNING w.id, w."orderId", w.channel, w."channelAccountId", w."docId", w."invoiceNumber", w.reference, w.attempts`
}

async function alertFaktury(db: PrismaClient, w: Zajety, tekst: string): Promise<void> {
  const o = await db.order.findUnique({ where: { id: w.orderId }, select: { externalId: true, channelNumber: true } })
  const nr = o?.channelNumber ?? o?.externalId ?? w.orderId
  // ref = id zamówienia: alert prowadzi na kartę z „Ponów wgranie” (REF_ZAMOWIENIA w lib/powiadomienia/grupy.ts)
  await alert(db, ALERT_FAKTURA_KANAL, w.orderId, `Sklep ${accLabel(w)}, zamówienie ${nr}: faktura ${w.invoiceNumber} nie weszła do zamówienia — ${tekst}`.slice(0, 2000), `faktura-kanal:${w.id}:${w.attempts}`)
}

/** PDF faktury z programu do faktur; błąd pobrania jako wynik zapisu (bez żądania do kanału). */
async function pdfDoKanalu(db: PrismaClient, w: Zajety, ctx: HostCtx): Promise<Uint8Array | WriteOutcome> {
  try {
    const pdf = await pdfFakturyZamowienia(db, w.orderId, { secrets: ctx.secrets, actorId: AKTOR_FAKTURY_KANAL, docId: w.docId, ...(ctx.fetch ? { fetch: ctx.fetch } : {}) })
    return pdf.bytes
  } catch (e) {
    const przejsciowy = (e instanceof BladPdfFaktury && e.status >= 500) || e instanceof SourceError
    return { kind: przejsciowy ? 'PRZEJSCIOWY' : 'TRWALY', reference: w.reference, message: `nie udało się pobrać PDF faktury: ${msg(e)}` }
  }
}

/**
 * Wgrywa oczekujące faktury do zamówień w kanałach. Każdy wiersz osobno; stan WYSYLANIE przed wywołaniem kanału,
 * wynik (WGRANA / OCZEKUJE z odstępem / BLAD z alertem) zaraz po. Bez ponowień w tym samym przebiegu.
 */
export async function wykonajFakturyDoKanalu(db: PrismaClient, ctx: HostCtx): Promise<WykonanieFaktur> {
  const now = ctx.now ?? new Date()
  const stats: WykonanieFaktur = { wgrane: 0, ponowienia: 0, bledy: 0, porzucone: 0 }
  // porzucone w trakcie zapisu: adapter przed zapisem i tak sprawdza faktury zamówienia w kanale, więc wracają do kolejki
  const stare = await db.channelInvoiceUpload.updateMany({
    where: { state: 'WYSYLANIE', lockedAt: { lt: new Date(now.getTime() - PORZUCONY_MS) } },
    data: { state: 'OCZEKUJE', lockedAt: null, nextAttemptAt: now, lastError: 'przebieg przerwany w trakcie wgrywania: kolejna próba sprawdzi, czy faktura jest już w zamówieniu' },
  })
  stats.porzucone = stare.count
  const started = Date.now()
  let rows = await zajmij(db, now)
  if (!rows.length) return stats
  const accounts = new Map((await loadChannelAccounts(db, { activeOnly: false })).map((a) => [accLabel(a), a]))
  const modes = new Map((await db.channelConfig.findMany({ select: { channel: true, channelAccountId: true, statusMode: true } })).map((c) => [accLabel(c), c.statusMode]))
  const adapters = new Map<string, ChannelAdapter | string>()
  const finish = async (id: string, data: Prisma.ChannelInvoiceUploadUpdateManyMutationInput) => {
    const r = await db.channelInvoiceUpload.updateMany({ where: { id, state: 'WYSYLANIE' }, data: { lockedAt: null, ...data } })
    if (!r.count) console.warn(`[faktury-do-kanalu] wiersz ${id} zabrany w trakcie wgrywania (wynik ${String(data.state)} nie zapisany)`)
  }
  const odstep = (attempts: number) => BACKOFF_MS[Math.min(Math.max(attempts, 1) - 1, BACKOFF_MS.length - 1)]!
  for (;;) {
    for (const w of rows) {
      try {
        const label = accLabel(w)
        const acc = accounts.get(label)
        const mode = modes.get(label)
        const manifest = acc ? ctx.registry.get(acc.adapterKey)?.manifest : null
        const why = !acc || !mode ? 'brak konta' : (powodBlokady(acc, mode, manifest, ZDOLNOSC_FAKTURY) ?? (fakturyDoKanaluWlaczone(acc.config) ? null : FAKTURY_DO_KANALU_WYLACZONE))
        if (why && acc?.wylaczonePoBledach) {
          // konto wyłączone po błędach: wiersz czeka bez próby, po „Włącz ponownie” pójdzie sam
          await finish(w.id, { state: 'OCZEKUJE', attempts: w.attempts - 1, nextAttemptAt: new Date(now.getTime() + ODLOZENIE_WYLACZONEGO_MS), lastError: `nic nie wysłano: ${why}`.slice(0, 1000) })
          stats.ponowienia++
          continue
        }
        if (why) {
          // warunek przestał być spełniony po zaplanowaniu (wyłącznik, podgląd): nic nie wychodzi, „Ponów” po włączeniu
          await finish(w.id, { state: 'BLAD', lastError: `nic nie wysłano: ${why}`.slice(0, 1000) })
          stats.bledy++
          continue
        }
        let a = adapters.get(label)
        if (a === undefined) {
          try {
            a = await createAccountAdapter(db, ctx.registry, acc!, ctx.secrets, adapterOpts(ctx))
          } catch (e) {
            a = `zła konfiguracja konta: ${msg(e)}`
          }
          adapters.set(label, a)
        }
        if (typeof a === 'string' || !hasOrderInvoiceWriter(a)) {
          const tekst = typeof a === 'string' ? a : 'ten rodzaj konta nie przyjmuje faktur'
          await finish(w.id, { state: 'BLAD', lastError: `nic nie wysłano: ${tekst}`.slice(0, 1000) })
          await alertFaktury(db, w, tekst)
          stats.bledy++
          continue
        }
        const writer = a
        const o = await db.order.findUnique({ where: { id: w.orderId }, select: { externalId: true } })
        const pdf = o ? await pdfDoKanalu(db, w, ctx) : ({ kind: 'TRWALY', reference: w.reference, message: 'zamówienia nie ma w bazie' } satisfies WriteOutcome)
        const out: WriteOutcome =
          pdf instanceof Uint8Array
            ? await executeWrite(writer, w.reference, () => writer.uploadOrderInvoice(o!.externalId, { invoiceNumber: w.invoiceNumber, fileName: nazwaPlikuFaktury(w.invoiceNumber), bytes: pdf }, w.reference))
            : pdf
        if (out.kind === 'OK') {
          await finish(w.id, { state: 'WGRANA', doneAt: now, lastError: null, externalId: out.externalRef?.slice(0, 200) ?? null })
          stats.wgrane++
        } else if (out.kind === 'PRZEJSCIOWY' && out.odlozone) {
          // osłona odłożyła zapis (limit tempa): nic nie wyszło, więc próba się nie liczy
          await finish(w.id, { state: 'OCZEKUJE', attempts: w.attempts - 1, nextAttemptAt: new Date(now.getTime() + Math.max(1_000, out.retryAfterMs ?? 60_000)), lastError: out.message.slice(0, 1000) })
          stats.ponowienia++
        } else if (out.kind === 'PRZEJSCIOWY' && w.attempts < MAX_PROB_FAKTURY) {
          await finish(w.id, { state: 'OCZEKUJE', nextAttemptAt: new Date(now.getTime() + Math.max(out.retryAfterMs ?? 0, odstep(w.attempts))), lastError: out.message.slice(0, 1000) })
          stats.ponowienia++
        } else {
          const tekst = out.kind === 'PRZEJSCIOWY' ? `nie udało się po ${w.attempts} próbach: ${out.message}` : out.message
          await finish(w.id, { state: 'BLAD', lastError: tekst.slice(0, 1000) })
          await alertFaktury(db, w, tekst.slice(0, 500))
          stats.bledy++
        }
      } catch (e) {
        // nieoczekiwany wyjątek (baza): kolejna próba po odstępie jest bezpieczna (adapter czyta przed zapisem);
        // treść wyjątku tylko do logu serwera, na kartę i do alertu idzie stałe zdanie
        console.error(`[faktury-kanal] ${accLabel(w)} wiersz ${w.id}: ${msg(e)}`)
        const koniec = w.attempts >= MAX_PROB_FAKTURY
        await finish(w.id, koniec ? { state: 'BLAD', lastError: BLAD_WEWNETRZNY_FAKTURY } : { state: 'OCZEKUJE', nextAttemptAt: new Date(now.getTime() + odstep(w.attempts)), lastError: BLAD_WEWNETRZNY_FAKTURY }).catch(() => {})
        if (koniec) await alertFaktury(db, w, BLAD_WEWNETRZNY_FAKTURY).catch(() => {})
        if (koniec) stats.bledy++
        else stats.ponowienia++
      }
    }
    if (rows.length < PACZKA || Date.now() - started > PRZEBIEG_MS) break
    rows = await zajmij(db, now)
    if (!rows.length) break
  }
  return stats
}

/** Plan, potem wykonanie (jeden przebieg firmy w zadaniu `kanaly-zapis`). Błąd planu nie zatrzymuje wykonania. */
export async function przebiegFakturDoKanalu(db: PrismaClient, ctx: HostCtx): Promise<PlanFaktur & WykonanieFaktur> {
  const plan = await planujFakturyDoKanalu(db, ctx)
  const run = await wykonajFakturyDoKanalu(db, ctx)
  return { ...plan, ...run }
}

// ─── Karta zamówienia ────────────────────────────────────────────────────────

/** Wpis w historii zamówienia po „Ponów wgranie” z karty. */
export const ZDARZENIE_FAKTURA_KANAL_PONOWIONA = 'FAKTURA_KANAL_PONOWIONA'

/**
 * „Ponów wgranie” z karty: tylko wiersze w błędzie wracają do kolejki z zerowym licznikiem prób (worker wgra przy
 * przebiegu). Wiersz wgrany, czekający albo w podglądzie zostaje bez zmian, więc ponowne kliknięcie nie dubluje
 * pliku. Zamyka alerty biura o tych wierszach (klucz alertu zwolniony, żeby kolejny błąd znowu dał alert) i zostawia
 * wpis w historii zamówienia z osobą z sesji. Zwraca liczbę wierszy przywróconych do kolejki.
 */
export async function ponowFaktureWKanale(db: PrismaClient, orderId: string, ctx: { now?: Date; actorId?: string } = {}): Promise<number> {
  const now = ctx.now ?? new Date()
  return db.$transaction(async (tx) => {
    const bledne = await tx.channelInvoiceUpload.findMany({ where: { orderId, state: 'BLAD' }, select: { id: true, invoiceNumber: true } })
    if (!bledne.length) return 0
    const r = await tx.channelInvoiceUpload.updateMany({
      where: { id: { in: bledne.map((w) => w.id) }, state: 'BLAD' },
      data: { state: 'OCZEKUJE', attempts: 0, nextAttemptAt: now, lockedAt: null, doneAt: null, lastError: null },
    })
    for (const w of bledne)
      await tx.alert.updateMany({ where: { kind: ALERT_FAKTURA_KANAL, closedAt: null, dedupeKey: { startsWith: `faktura-kanal:${w.id}:` } }, data: { closedAt: now, dedupeKey: null } })
    await tx.orderEvent.create({ data: { orderId, kind: ZDARZENIE_FAKTURA_KANAL_PONOWIONA, actorId: ctx.actorId ?? 'panel', data: { faktury: bledne.map((w) => w.invoiceNumber) } } })
    return r.count
  })
}

/**
 * Linia „Faktura w Allegro” na karcie: krótka odznaka, dopisek obok numeru faktury i powód błędu (tylko komunikat
 * kanału, bez danych nabywcy).
 */
export function opisFakturyWKanale(
  f: Pick<FakturaWKanale, 'state' | 'lastError' | 'doneAt'>,
  now = new Date(),
): { ton: 'sukces' | 'info' | 'blad' | 'neutralny'; tekst: string; dopisek: string | null; powod: string | null } {
  switch (f.state) {
    case 'WGRANA':
      return { ton: 'sukces', tekst: f.doneAt ? `Wgrana ${when(f.doneAt, now)}` : 'Wgrana', dopisek: null, powod: null }
    case 'BLAD':
      return { ton: 'blad', tekst: 'Błąd wgrania', dopisek: null, powod: f.lastError ?? 'Allegro nie przyjęło pliku (bez komunikatu)' }
    case 'CIEN':
      return { ton: 'neutralny', tekst: 'Podgląd', dopisek: 'konto w podglądzie nic nie wysyła; w trybie „Aktywny” ta faktura poszłaby do Allegro', powod: null }
    default:
      return { ton: 'info', tekst: 'Czeka na wgranie', dopisek: 'pójdzie w ciągu kilku minut', powod: null }
  }
}

export interface FakturaWKanale {
  invoiceNumber: string
  state: ChannelInvoiceState
  lastError: string | null
  doneAt: Date | null
  attempts: number
}

/** Stan wgrań faktur zamówienia (linia „Faktura w Allegro” na karcie). Bez danych nabywcy. */
export async function fakturyWKanaleZamowienia(db: PrismaClient, orderId: string): Promise<FakturaWKanale[]> {
  return db.channelInvoiceUpload.findMany({
    where: { orderId },
    orderBy: { createdAt: 'asc' },
    select: { invoiceNumber: true, state: true, lastError: true, doneAt: true, attempts: true },
  })
}
