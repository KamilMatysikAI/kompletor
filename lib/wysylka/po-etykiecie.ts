// procedura firmy „Po utworzeniu etykiety” w `Organization.settings.procedury.poEtykiecie` (bez migracji).
// Firma sama ustawia, co oznacza utworzenie etykiety (Ustawienia → Wysyłka i druk → Przewoźnicy, karta „Po utworzeniu
// etykiety”); przepływ pierwszej firmy to wartość w jej presecie, nie kod. Wartości:
//   - NIC (domyślna, gdy pola nie ma): jak przed zmianą. Etykieta nie pakuje; zamówienie już spakowane próbuje przejść
//     do „Do wysłania” (dotychczasowe `doWyslania` w lib/wysylka/nadanie.ts);
//   - SPAKOWANE: „domknij pakowanie, dalej jak dotąd”. Zamówienie przed
//     „Spakowane” przechodzi ścieżką do „Spakowane” (`packOrder`: faktura i rozchód wg ustawień firmy). Dalsze przejścia
//     bez zmian: po fakturze `doWyslaniaPoFakturze`, a etykieta na zamówieniu już spakowanym robi dawne
//     `doWyslania` (jak przy NIC), więc ta opcja nie odbiera żadnego dawnego przejścia;
//   - DO_WYSLANIA: „domknij pakowanie i doprowadź do Do wysłania” (odbiór osobisty: „Do odbioru”); gdy wydanie czeka na
//     fakturę albo na stanowisko, dokańcza przebieg workera `kontynuujSciezki` (trwały cel `flags.celSciezki`).
// Wykonanie wyłącznie przez wspólną funkcję rdzenia `przeprowadzZamowienie` (lib/rdzen/sciezka.ts). Zatrzymanie
// (braki, „Do wyjaśnienia”, błąd faktury…) nie cofa przesyłki: etykieta zostaje, zamówienie dostaje powód w historii
// i alert, a lista „Etykieta jest, pakowanie niedomknięte” na tej samej karcie ustawień ma przycisk „Domknij”.
// Kontynuacja: `kontynuujSciezki` co 2 minuty dokańcza zamówienia z trwałym celem (CZEKA: faktura,
// stanowisko) i zamówienia z etykietą przed „Spakowane”, przy których hak nie zadziałał (awaria procesu między zapisem
// przesyłki a hakiem, błąd zapisu). ODMOWY (otwarty alert ścieżki) nie ponawia: tam działa człowiek.
import type { OrderStatus, Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { CHANNEL_LABEL } from '../panel/format'
import { kontoZamowienia, pracaDostepna } from '../praca/wlacznik'
import { wczytajZamowienieEkranu } from '../praca/dane'
import { celSciezkiZFlag, celWygasl, przeprowadzZamowienie, SCIEZKA_WSTRZYMANA, SCIEZKA_ZATRZYMANA, wygasCelSciezki, ZRODLA_PROCEDURY_ETYKIETY, type CelSciezki, type WynikSciezki } from '../rdzen/sciezka'
import { alertSciezki, RANGA_STATUSU } from '../rdzen/sciezka-alerty'

type Db = PrismaClient

export const PROCEDURY_PO_ETYKIECIE = ['NIC', 'SPAKOWANE', 'DO_WYSLANIA'] as const
export type ProceduraPoEtykiecie = (typeof PROCEDURY_PO_ETYKIECIE)[number]
export const DOMYSLNA_PO_ETYKIECIE: ProceduraPoEtykiecie = 'NIC'
export const isProceduraPoEtykiecie = (v: unknown): v is ProceduraPoEtykiecie => typeof v === 'string' && (PROCEDURY_PO_ETYKIECIE as readonly string[]).includes(v)

/** Opisy do ekranu ustawień (bez żargonu). */
export const OPISY_PO_ETYKIECIE: Record<ProceduraPoEtykiecie, { nazwa: string; opis: string }> = {
  NIC: {
    nazwa: 'Nic nie zmieniaj',
    opis: 'Etykieta nie zmienia statusu zamówienia. Pakowanie zapisuje stanowisko albo przycisk „Spakuj” na karcie. Zamówienie już spakowane przechodzi do „Do wysłania”, gdy jest faktura.',
  },
  SPAKOWANE: {
    nazwa: 'Oznacz jako spakowane',
    opis: 'Utworzenie etykiety pakuje zamówienie tak samo jak „Spakuj”: Kompletor wystawia fakturę według ustawień dokumentów i zdejmuje towar ze stanu. Dalej jak dotąd: z fakturą zamówienie przechodzi do „Do wysłania” samo, a etykieta na zamówieniu już spakowanym przenosi je do „Do wysłania” jak przy „Nic nie zmieniaj”.',
  },
  DO_WYSLANIA: {
    nazwa: 'Spakowane i od razu „Do wysłania”',
    opis: 'Utworzenie etykiety pakuje zamówienie jak wyżej i od razu ustawia „Do wysłania” (odbiór osobisty: „Do odbioru”), także w firmie bez faktur. Gdy firma wymaga faktury przed wysyłką albo zamówienie jest otwarte na stanowisku pakowania, status przejdzie dalej sam po fakturze albo po stanowisku; gdy to nie nastąpi w ciągu doby, automat przestaje czekać i zgłasza alert. Automat bierze tylko etykiety z ostatnich 3 dni i pomija zamówienia, przy których po utworzeniu etykiety osoba zaznaczyła „Nie spakowano” albo przerwała zbieranie (nowa etykieta znosi to wstrzymanie).',
  },
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** Odczyt z `Organization.settings`; brak pola albo zła wartość = NIC (zachowanie). */
export function parsePoEtykiecie(settings: Prisma.JsonValue | null | undefined): ProceduraPoEtykiecie {
  const v = obj(obj(settings)['procedury'])['poEtykiecie']
  return isProceduraPoEtykiecie(v) ? v : DOMYSLNA_PO_ETYKIECIE
}

export async function proceduraPoEtykiecie(db: Db): Promise<ProceduraPoEtykiecie> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  return parsePoEtykiecie(org?.settings ?? null)
}

/**
 * Wynik zapisu: `procedura` = zapisane; `potwierdz: N` = bez zapisu, bo włączenie procedury domknie od razu N zamówień
 * z listy automatu, a wołający nie potwierdził dokładnie tej liczby.
 */
export type WynikZapisuPoEtykiecie = { procedura: ProceduraPoEtykiecie; potwierdz?: undefined } | { procedura?: undefined; potwierdz: number }

/**
 * Zapis z panelu: blokada wiersza firmy, tylko pole `procedury.poEtykiecie`, ślad w AuditLog (tylko przy zmianie).
 * Włączenie procedury (z „Nic nie zmieniaj” na inną) wymaga `potwierdzonaLiczba` równej liczbie zamówień, które
 * automat domknie od razu (policzonej w tej samej transakcji pod blokadą wiersza firmy).
 */
export async function zapiszPoEtykiecie(db: Db, nowa: ProceduraPoEtykiecie, actorId: string, o: { potwierdzonaLiczba?: number | null; now?: Date } = {}): Promise<WynikZapisuPoEtykiecie> {
  if (!isProceduraPoEtykiecie(nowa)) throw new Error('Nieznana procedura po utworzeniu etykiety')
  const organizationId = organizationIdOf(db)
  let potwierdz: number | null = null
  let potwierdzone: number | null = null
  await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`SELECT settings FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`
    if (!rows[0]) throw new Error('Brak firmy klienta')
    const settings = obj(rows[0].settings)
    const procedury = obj(settings['procedury'])
    const przed = parsePoEtykiecie(rows[0].settings)
    if (przed === nowa && procedury['poEtykiecie'] !== undefined) return
    if (przed === 'NIC' && nowa !== 'NIC') {
      const ile = await ileDomknieAutomat(tx, o.now ?? new Date())
      if (ile > 0 && o.potwierdzonaLiczba !== ile) {
        potwierdz = ile
        return
      }
      potwierdzone = ile
    }
    await tx.organization.update({ where: { id: organizationId }, data: { settings: { ...settings, procedury: { ...procedury, poEtykiecie: nowa } } as Prisma.InputJsonValue } })
    await tx.auditLog.create({ data: { entity: 'Organization.procedury', entityId: organizationId, actorId, before: { poEtykiecie: przed }, after: { poEtykiecie: nowa, ...(potwierdzone !== null ? { potwierdzoneDomkniecie: potwierdzone } : {}) } } })
  })
  return potwierdz !== null ? { potwierdz } : { procedura: nowa }
}

/** Cel ścieżki dla procedury i przewoźnika; null = procedura NIC. */
export function celPoEtykiecie(p: ProceduraPoEtykiecie, carrier: string | null): CelSciezki | null {
  if (p === 'SPAKOWANE') return 'SPAKOWANE'
  if (p === 'DO_WYSLANIA') return carrier === 'OSOBISTY' ? 'DO_ODBIORU' : 'DO_WYSLANIA'
  return null
}

/** Komunikat dla osoby, która utworzyła przesyłkę (null = bez uwag). */
export function komunikatPoEtykiecie(w: WynikSciezki): string | null {
  // hak etykiety zastał wstrzymanie zapisane po utworzeniu tej etykiety („Nie spakowano”, przerwane zbieranie)
  if (w.celZdjety) return 'Etykieta jest; osoba wstrzymała pakowanie tego zamówienia („Nie spakowano” albo przerwane zbieranie), więc automat go nie pakuje. Spakuj ręcznie („Spakuj” na karcie) albo na stanowisku.'
  if (!w.zatrzymanie) return null
  if (w.zatrzymanie.rodzaj === 'CZEKA') return w.zatrzymanie.powod
  return `Etykieta jest, ale pakowanie nie zostało domknięte: ${w.zatrzymanie.powod}`
}

/**
 * Wołane przez `utworzPrzesylke` po zapisie przesyłki UTWORZONA (lib/wysylka/nadanie.ts `zakonczUtworzona`).
 * `obsluzone: false` = procedura NIC: nadanie robi dawne `doWyslania`. Nigdy nie rzuca: przesyłka już istnieje,
 * a błąd domknięcia trafia do komunikatu, logu i alertu ścieżki (zamówienie na liście „do domknięcia”).
 */
export async function poUtworzeniuEtykiety(db: Db, a: { orderId: string; actorId: string; numer: string | null; now?: Date }): Promise<{ obsluzone: boolean; info: string | null }> {
  let cel: CelSciezki | null
  try {
    const o = await db.order.findUnique({ where: { id: a.orderId }, select: { carrier: true, status: true } })
    cel = o ? celPoEtykiecie(await proceduraPoEtykiecie(db), o.carrier) : null
    // SPAKOWANE domyka tylko pakowanie; zamówienie już spakowane (albo dalej) idzie dawną drogą (`doWyslania`)
    if (o && cel === 'SPAKOWANE' && (RANGA_STATUSU[o.status] ?? -1) >= RANGA_STATUSU.SPAKOWANE!) cel = null
  } catch (e) {
    console.error(`[po-etykiecie] ${a.orderId}: odczyt procedury: ${e instanceof Error ? e.message : String(e)}`)
    return { obsluzone: false, info: null }
  }
  if (!cel) return { obsluzone: false, info: null }
  try {
    const w = await przeprowadzZamowienie(db, { orderId: a.orderId, cel, actorId: a.actorId, zrodlo: 'ETYKIETA', trackingNo: a.numer, ...(a.now ? { now: a.now } : {}) })
    return { obsluzone: true, info: komunikatPoEtykiecie(w) }
  } catch (e) {
    console.error(`[po-etykiecie] ${a.orderId}: ${e instanceof Error ? e.message : String(e)}`)
    // błąd ma trafić do ludzi, nie tylko do logu serwera; automat (`kontynuujSciezki`) spróbuje jeszcze raz
    const spakowane = await alertBledu(db, a.orderId, 'Etykieta utworzona').catch(() => false)
    return {
      obsluzone: true,
      info: spakowane
        ? 'Etykieta jest, zamówienie spakowane, ale status nie przeszedł dalej (błąd zapisu). Automat spróbuje ponownie za kilka minut; możesz też zmienić status na karcie zamówienia.'
        : 'Etykieta jest, ale pakowanie nie zostało domknięte (błąd zapisu). Automat spróbuje ponownie za kilka minut; możesz też spakować z karty zamówienia („Spakuj”).',
    }
  }
}

/**
 * Alert dla Magazynu: prowadzi na kartę zamówienia (dostępną dla magazynu), nie do ustawień. Tekst
 * według stanu: przed „Spakowane” pakowanie niedomknięte („Spakuj”), dalej status, który nie przeszedł. Zwraca, czy
 * zamówienie było już spakowane.
 */
async function alertBledu(db: Db, orderId: string, kto: string): Promise<boolean> {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { status: true } })
  const r = o ? RANGA_STATUSU[o.status] : undefined
  const spakowane = r !== undefined && r >= RANGA_STATUSU.SPAKOWANE!
  const message = spakowane
    ? `${kto}, status nie przeszedł dalej: błąd zapisu. Automat spróbuje ponownie; jeśli zostanie, otwórz kartę zamówienia i zmień status ręcznie.`
    : `${kto}, pakowanie niedomknięte: błąd zapisu. Automat spróbuje ponownie; jeśli zostanie, otwórz kartę zamówienia i kliknij „Spakuj”.`
  await alertSciezki(db, { orderId, message, dedupeKey: `sciezka-blad:${orderId}`, prog: spakowane ? RANGA_STATUSU.DO_WYSLANIA! : RANGA_STATUSU.SPAKOWANE! })
  return spakowane
}

/** Statusy przed spakowaniem, w których przesyłka mogła już powstać (lib/wysylka/nadanie.ts STATUSY_NADANIA). */
export const PRZED_SPAKOWANIEM: readonly OrderStatus[] = ['DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE']

export interface DoDomkniecia {
  id: string
  numer: string
  status: OrderStatus
  przesylkaOd: Date
}

/** Lista kontrolna: przesyłka utworzona, a zamówienie jeszcze przed „Spakowane” (najstarsze pierwsze). Tylko odczyt. */
export async function doDomkniecia(db: Db, limit = 50): Promise<{ lista: DoDomkniecia[]; razem: number }> {
  const where = { status: { in: [...PRZED_SPAKOWANIEM] }, carrierShipments: { some: { state: 'UTWORZONA' as const } } }
  const [razem, rows] = await Promise.all([
    db.order.count({ where }),
    db.order.findMany({
      where,
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: { id: true, channel: true, channelNumber: true, externalId: true, status: true, carrierShipments: { where: { state: 'UTWORZONA' }, orderBy: { createdAt: 'asc' }, take: 1, select: { createdAt: true } } },
    }),
  ])
  // kolejność jak kolumna „przesyłka od” (najstarsza przesyłka pierwsza); okno to najstarsze zamówienia
  const lista = rows.map((r) => ({ id: r.id, numer: `${CHANNEL_LABEL[r.channel]} ${r.channelNumber ?? r.externalId}`, status: r.status, przesylkaOd: r.carrierShipments[0]?.createdAt ?? new Date(0) }))
  return { razem, lista: lista.sort((a, b) => a.przesylkaOd.getTime() - b.przesylkaOd.getTime()) }
}

/**
 * „Domknij” z listy kontrolnej: ta sama ścieżka co po etykiecie, z bramkami trybu pracy jak na karcie. Firma z procedurą
 * NIC domyka do „Spakowane”. Pojedyncze zamówienie, bez masowego zapisu.
 */
export async function domknijPoEtykiecie(db: Db, orderId: string, userId: string, env: Record<string, string | undefined> = process.env): Promise<{ blad: string | null; info: string | null }> {
  const o = await wczytajZamowienieEkranu(db, orderId)
  if (!o) return { blad: 'Nie ma takiego zamówienia.', info: null }
  try {
    if (!pracaDostepna(await kontoZamowienia(db, o, env), env)) return { blad: 'Domknięcie działa tylko dla kont w trybie PRACA.', info: null }
  } catch {
    return { blad: 'Zła wartość EKRANY_PRACA na tej instancji: domknięcie wyłączone.', info: null }
  }
  const s = await db.order.findUnique({ where: { id: orderId }, select: { carrier: true, carrierShipments: { where: { state: 'UTWORZONA' }, orderBy: { createdAt: 'desc' }, take: 1, select: { trackingNumber: true } } } })
  if (!s?.carrierShipments.length) return { blad: 'To zamówienie nie ma utworzonej przesyłki.', info: null }
  const cel = celPoEtykiecie(await proceduraPoEtykiecie(db), s.carrier) ?? 'SPAKOWANE'
  const w = await przeprowadzZamowienie(db, { orderId, cel, actorId: `user:${userId}`, zrodlo: 'DOMKNIJ', trackingNo: s.carrierShipments[0]!.trackingNumber })
  if (w.zatrzymanie?.rodzaj === 'ODMOWA') return { blad: w.zatrzymanie.powod, info: null }
  return { blad: null, info: w.zatrzymanie?.powod ?? null }
}

// ─── Kontynuacja ──────────────────────────────────────────────

/** Zadanie workera: dokończenie ścieżek (trwały cel i etykiety bez domkniętego pakowania). */
export const KONTYNUACJA_SCIEZEK_JOB = 'wysylka-kontynuacja-sciezek'
/** Przesyłka młodsza niż to obsługuje jeszcze hak przy jej utworzeniu (bez dublowania pracy). */
export const KONTYNUACJA_PO_MS = 2 * 60_000
/** CZEKA (faktura, stanowisko): następna próba najwcześniej po tym czasie. */
export const KONTYNUACJA_CZEKA_MS = 5 * 60_000
/** Błąd albo konto poza trybem PRACA: następna próba po tym czasie. */
export const KONTYNUACJA_BLAD_MS = 30 * 60_000
/** Pamięć odroczonych w procesie workera (id zamówienia → do kiedy pomijać); id są unikalne między firmami. */
const odroczoneKontynuacji = new Map<string, number>()

/** Automat po etykiecie bierze tylko przesyłki z tego okna; starsze domyka człowiek przyciskiem „Domknij” z listy. */
export const OKNO_PO_ETYKIECIE_MS = 3 * 86_400_000

/** Statusy, w których trwały cel może jeszcze czekać na dokończenie (zapytanie workera zawężone statusem). */
export const STATUSY_Z_CELEM: readonly OrderStatus[] = ['DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE', 'SPAKOWANE', 'DO_WYSLANIA', 'DO_ODBIORU', 'WYSLANE']

/**
 * Zamówienia, które automat po etykiecie domknie sam: przed „Spakowane”, z przesyłką UTWORZONA z okna
 * `OKNO_PO_ETYKIECIE_MS` (lista workera: starszą niż `KONTYNUACJA_PO_MS`, młodszą obsługuje hak), bez wstrzymania przez
 * osobę („Nie spakowano”, przerwane zbieranie, cofnięcie statusu). `doTeraz`: całe okno bez dolnej granicy wieku (liczba do
 * potwierdzenia przy włączeniu procedury: etykieta sprzed minuty też zostanie domknięta, gdy hak przy „Nic nie zmieniaj”
 * nic z nią nie zrobił).
 */
export function whereKandydatow(now: Date, o: { doTeraz?: boolean } = {}): Prisma.OrderWhereInput {
  const t = now.getTime()
  return {
    status: { in: [...PRZED_SPAKOWANIEM] },
    carrierShipments: { some: { state: 'UTWORZONA', createdAt: { gte: new Date(t - OKNO_PO_ETYKIECIE_MS), ...(o.doTeraz ? {} : { lte: new Date(t - KONTYNUACJA_PO_MS) }) } } },
  }
}

/**
 * Zamówienia z `where`, które osoba wstrzymała po utworzeniu bieżącej etykiety (wpis SCIEZKA_WSTRZYMANA nie starszy niż
 * najnowsza przesyłka UTWORZONA, jak `wstrzymanyTx` w rdzeniu). Nowa etykieta znosi wstrzymanie. Zbiór ograniczony
 * oknem przesyłek z `where`; wynik idzie do `notIn` (odsiane w zapytaniu, nie po `take`).
 */
export async function wstrzymanePoEtykiecie(db: Pick<Db, 'order'>, where: Prisma.OrderWhereInput): Promise<string[]> {
  const rows = await db.order.findMany({
    where: { ...where, events: { some: { kind: SCIEZKA_WSTRZYMANA } } },
    select: {
      id: true,
      carrierShipments: { where: { state: 'UTWORZONA' }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
      events: { where: { kind: SCIEZKA_WSTRZYMANA }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
    },
  })
  return rows
    .filter((r) => {
      const e = r.events[0]?.createdAt
      const p = r.carrierShipments[0]?.createdAt
      return !!e && (!p || e.getTime() >= p.getTime())
    })
    .map((r) => r.id)
}

/** Ile zamówień automat domknie po włączeniu procedury (całe okno do teraz, bez tych z otwartą odmową ścieżki). */
export async function ileDomknieAutomat(db: Pick<Db, 'alert' | 'order'>, now = new Date()): Promise<number> {
  const odmowy = (await db.alert.findMany({ where: { kind: SCIEZKA_ZATRZYMANA, closedAt: null, dedupeKey: { startsWith: 'sciezka:' } }, select: { ref: true } })).map((a) => a.ref)
  const where = whereKandydatow(now, { doTeraz: true })
  const bez = [...odmowy, ...(await wstrzymanePoEtykiecie(db, where))]
  return db.order.count({ where: { ...where, ...(bez.length ? { id: { notIn: bez } } : {}) } })
}

export interface WynikKontynuacji {
  /** Cele zdjęte przez przebieg: po terminie ważności albo po wyłączeniu procedury po etykiecie. */
  wygasle: number
  przeprowadzone: number
  czeka: number
  odmowy: number
  pominiete: number
  bledy: number
}

/**
 * Jeden przebieg dokończenia ścieżek firmy: (a) zamówienia z trwałym celem `flags.celSciezki` (zatrzymanie CZEKA: faktura
 * w drodze, okno stanowiska; także bez przesyłki), (b) przy procedurze ≠ NIC zamówienia z przesyłką
 * UTWORZONA sprzed `KONTYNUACJA_PO_MS`, jeszcze przed „Spakowane”, bez otwartej odmowy ścieżki. Każde zamówienie osobno
 * (błąd jednego nie zatrzymuje reszty), z bramką trybu pracy konta jak „Domknij”. ODMOWA nie wraca (cel zdjęty, alert
 * otwarty); CZEKA wraca po `KONTYNUACJA_CZEKA_MS`. Braków automat nigdy nie zamyka (`zBrakami` zawsze false).
 */
export async function kontynuujSciezki(
  db: Db,
  o: { now?: Date; env?: Record<string, string | undefined>; limit?: number; odroczone?: Map<string, number> } = {},
): Promise<WynikKontynuacji> {
  const now = o.now ?? new Date()
  const env = o.env ?? process.env
  const t = now.getTime()
  const limit = o.limit ?? 30
  const odroczone = o.odroczone ?? odroczoneKontynuacji
  for (const [id, do_] of odroczone) if (do_ <= t) odroczone.delete(id)
  const pominiete = [...odroczone.keys()].slice(-1000)
  const bezOdroczonych = pominiete.length ? { id: { notIn: pominiete } } : {}
  const wynik: WynikKontynuacji = { wygasle: 0, przeprowadzone: 0, czeka: 0, odmowy: 0, pominiete: 0, bledy: 0 }

  const zadania = new Map<string, { cel: CelSciezki; trackingNo: string | null; zrodlo: string; tylkoGdyCel?: { cel: CelSciezki; od: string }; tylkoBezWstrzymania?: boolean; poTerminie?: boolean }>()
  const proc = await proceduraPoEtykiecie(db)
  // tylko statusy, w których cel może jeszcze czekać (bez skanu zamówień zamkniętych)
  const zCelem = await db.order.findMany({
    where: { status: { in: [...STATUSY_Z_CELEM] }, flags: { path: ['celSciezki', 'aktywny'], equals: true }, ...bezOdroczonych },
    select: { id: true, flags: true },
    orderBy: { updatedAt: 'asc' },
    take: limit,
  })
  for (const r of zCelem) {
    const c = celSciezkiZFlag(r.flags)
    if (!c) continue
    try {
      // firma wróciła do „Nic nie zmieniaj”: cele zapisane przez procedurę po etykiecie wygasają (wpis w historii)
      if (proc === 'NIC' && ZRODLA_PROCEDURY_ETYKIETY.has(c.zrodlo)) {
        if (await wygasCelSciezki(db, r.id, c, { now, alert: false })) wynik.wygasle++
        continue
      }
    } catch (e) {
      wynik.bledy++
      odroczone.set(r.id, t + KONTYNUACJA_BLAD_MS)
      console.error(`[${KONTYNUACJA_SCIEZEK_JOB}] ${r.id}: wygaszenie celu: ${e instanceof Error ? e.message : String(e)}`)
      continue
    }
    // termin ważności: po nim jeszcze jedna próba (faktura z ostatnich minut doby przejdzie), a gdy dalej czeka, jeden
    // alert z powodem i koniec ponawiania (niżej)
    zadania.set(r.id, { cel: c.cel, trackingNo: c.trackingNo ?? null, zrodlo: 'KONTYNUACJA', tylkoGdyCel: { cel: c.cel, od: c.od }, ...(celWygasl(c, now) ? { poTerminie: true } : {}) })
  }
  if (proc !== 'NIC' && zadania.size < limit) {
    // otwarte odmowy odsiewane w zapytaniu, nie po `take` (inaczej najstarsze z alertem zagłodzą nowsze)
    const odmowy = (await db.alert.findMany({ where: { kind: SCIEZKA_ZATRZYMANA, closedAt: null, dedupeKey: { startsWith: 'sciezka:' } }, select: { ref: true } })).map((a) => a.ref)
    const where = whereKandydatow(now)
    const bezIds = [...new Set([...pominiete, ...odmowy, ...zadania.keys(), ...(await wstrzymanePoEtykiecie(db, where))])].slice(-2000)
    const rows = await db.order.findMany({
      where: { ...where, ...(bezIds.length ? { id: { notIn: bezIds } } : {}) },
      select: { id: true, carrier: true, carrierShipments: { where: { state: 'UTWORZONA' }, orderBy: { createdAt: 'desc' }, take: 1, select: { trackingNumber: true } } },
      orderBy: { updatedAt: 'asc' },
      take: limit - zadania.size,
    })
    for (const r of rows) {
      const cel = celPoEtykiecie(proc, r.carrier)
      // status i wstrzymanie sprawdza jeszcze raz rdzeń pod blokadą zamówienia (osoba mogła zdecydować po odczycie listy)
      if (cel) zadania.set(r.id, { cel, trackingNo: r.carrierShipments[0]?.trackingNumber ?? null, zrodlo: 'ETYKIETA_AUTOMAT', tylkoBezWstrzymania: true })
    }
  }

  for (const [orderId, z] of zadania) {
    try {
      const ekr = await wczytajZamowienieEkranu(db, orderId)
      if (!ekr || !pracaDostepna(await kontoZamowienia(db, ekr, env), env)) {
        // po terminie bez trybu pracy: bez ostatniej próby, od razu alert (nie czekamy bez końca)
        if (z.poTerminie && z.tylkoGdyCel && (await wygasCelSciezki(db, orderId, z.tylkoGdyCel, { now, alert: true }))) {
          wynik.wygasle++
          continue
        }
        wynik.pominiete++
        odroczone.set(orderId, t + KONTYNUACJA_BLAD_MS)
        continue
      }
      const w = await przeprowadzZamowienie(db, { orderId, cel: z.cel, actorId: 'system:kontynuacja', zrodlo: z.zrodlo, trackingNo: z.trackingNo, now, ...(z.tylkoGdyCel ? { tylkoGdyCel: z.tylkoGdyCel } : {}), ...(z.tylkoBezWstrzymania ? { tylkoBezWstrzymania: true } : {}) })
      if (w.celZdjety) wynik.pominiete++
      else if (!w.zatrzymanie) wynik.przeprowadzone++
      else if (w.zatrzymanie.rodzaj === 'CZEKA' && z.poTerminie && z.tylkoGdyCel) {
        // ostatnia próba po terminie dalej czeka: cel zdjęty z alertem (bez ponawiania bez końca)
        if (await wygasCelSciezki(db, orderId, z.tylkoGdyCel, { now, alert: true })) wynik.wygasle++
      } else if (w.zatrzymanie.rodzaj === 'CZEKA') {
        wynik.czeka++
        odroczone.set(orderId, t + KONTYNUACJA_CZEKA_MS)
      } else wynik.odmowy++
    } catch (e) {
      wynik.bledy++
      odroczone.set(orderId, t + KONTYNUACJA_BLAD_MS)
      console.error(`[${KONTYNUACJA_SCIEZEK_JOB}] ${orderId}: ${e instanceof Error ? e.message : String(e)}`)
      await alertBledu(db, orderId, 'Automat dokończenia ścieżki').catch(() => undefined)
    }
  }
  return wynik
}
