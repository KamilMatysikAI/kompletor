// API operatora: założenie firmy z zaproszeniem pierwszego właściciela i ponowne zaproszenie właściciela. Tylko
// w trybie hostingu (`APP_MODE=hosted`): w self-hoście jedną firmę zakłada kreator /start, a konta haseł startowych.
//
// Firma powstaje z tego samego presetu co w kreatorze i poleceniu `org:create` (magazyn „Główny”, domyślne reguły,
// program do faktur „brak”), opcjonalnie od razu z kontem hostingu. Właściciel dostaje zaproszenie istniejącą drogą
// zaproszeń (link `PANEL_URL/zaproszenie`, 7 dni, jednorazowy): ustawia na nim własne hasło (albo loguje się kontem,
// które już ma) i trafia na pulpit z listą uruchomienia. Mail idzie pocztą instancji (lib/hosting/poczta-instancji.ts);
// bez niej link wraca w odpowiedzi do operatora, a konto z tego linku ma hasło do zmiany przy pierwszym logowaniu.
//
// Klient systemowy dostaje ten moduł w parametrze (z lib/operator/trasy.ts). Firma, konto hostingu, zaproszenie i wpisy
// w historii firmy w jednej transakcji: błąd w połowie nie zostawia firmy bez zaproszenia. Mail po transakcji.
import type { Prisma, PrismaClient } from '@prisma/client'
import { appModeOf } from '@/lib/db'
import { isValidEmail, normalizeEmail } from '@/lib/auth/sesje'
import { createInvitation, invitationLink, markInvitationDelivered, panelBaseUrl, type InvitationSender } from '@/lib/auth/zaproszenia'
import { apiZWiersza, HostingInputError, parseKontoHostingu, wierszZDanych, type KontoHostinguApi, type KontoHostinguDane } from '@/lib/hosting/konto'
import { applyOrgPresetTx, presetNowejFirmy } from '@/lib/organizacje'
import { AUDYT_HOSTINGU, type FirmaRef } from './firmy'

type Env = Record<string, string | undefined>

/** Odmowa wykonania z powodu stanu instalacji albo danych (HTTP 409), z treścią po polsku. */
export class OperatorKonflikt extends Error {
  constructor(
    message: string,
    readonly pole?: string,
  ) {
    super(message)
    this.name = 'OperatorKonflikt'
  }
}

export const MSG_TYLKO_HOSTING = 'Zakładanie firm i zapraszanie właścicieli działa tylko w trybie hostingu (APP_MODE=hosted)'
export const MSG_BRAK_PANEL_URL = 'Brak adresu panelu (PANEL_URL): link zaproszenia nie powstanie'
export const MSG_SLUG_ZAJETY = 'Firma o takim adresie (slug) już jest'
export const MSG_MA_WLASCICIELA = 'Firma ma już właściciela: kolejne osoby zaprasza właściciel w panelu'

/** Czy firma ma aktywnego właściciela (aktywne członkostwo z rolą właściciela i aktywne konto). */
export async function maAktywnegoWlasciciela(tx: Prisma.TransactionClient, organizationId: string): Promise<boolean> {
  return !!(await tx.membership.findFirst({ where: { organizationId, role: 'WLASCICIEL', active: true, user: { active: true } }, select: { userId: true } }))
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
/** Slugi zarezerwowane: `demo` włącza w panelu pasek danych fikcyjnych. */
const ZAREZERWOWANE = new Set(['demo'])
const POLA = new Set(['nazwa', 'slug', 'wlasciciel', 'hosting'])

export interface NowaFirma {
  nazwa: string
  /** Wymagany: ponowione żądanie z tym samym slugiem kończy się 409 zamiast drugiej firmy. */
  slug: string
  wlasciciel: { email: string }
  hosting: KontoHostinguDane | null
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** E-mail właściciela z treści (`wlasciciel.email`). */
export function parseWlasciciel(v: unknown, pole = 'wlasciciel'): { email: string } {
  if (!isObj(v)) throw new HostingInputError(`Pole ${pole} musi być obiektem z polem email`, pole)
  for (const k of Object.keys(v)) if (k !== 'email') throw new HostingInputError(`Nieznane pole ${pole}.${k}`, `${pole}.${k}`)
  const email = typeof v['email'] === 'string' ? normalizeEmail(v['email']) : ''
  if (!isValidEmail(email)) throw new HostingInputError(`Pole ${pole}.email musi być adresem e-mail`, `${pole}.email`)
  return { email }
}

/** Treść `POST /firmy` (kontrakt, zmiana 4). Nieznane pola = 400, jak przy koncie hostingu. */
export function parseNowaFirma(v: unknown): NowaFirma {
  if (!isObj(v)) throw new HostingInputError('Treść musi być obiektem JSON', 'tresc')
  for (const k of Object.keys(v)) if (!POLA.has(k)) throw new HostingInputError(`Nieznane pole ${k}`, k)
  const nazwa = typeof v['nazwa'] === 'string' ? v['nazwa'].replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''
  if (!nazwa) throw new HostingInputError('Pole nazwa jest wymagane', 'nazwa')
  if (nazwa.length > 120) throw new HostingInputError('Pole nazwa może mieć najwyżej 120 znaków', 'nazwa')
  if (v['slug'] === undefined || v['slug'] === null || v['slug'] === '') throw new HostingInputError('Pole slug jest wymagane (adres firmy w panelu, np. z nazwy: małe litery, cyfry i myślniki)', 'slug')
  if (typeof v['slug'] !== 'string' || !SLUG_RE.test(v['slug'])) throw new HostingInputError('Pole slug: małe litery, cyfry i myślniki, 1–40 znaków, bez myślnika na początku', 'slug')
  if (ZAREZERWOWANE.has(v['slug'])) throw new HostingInputError('Ten slug jest zarezerwowany', 'slug')
  const slug = v['slug']
  const wlasciciel = parseWlasciciel(v['wlasciciel'])
  const hosting = v['hosting'] === undefined || v['hosting'] === null ? null : parseKontoHostingu(v['hosting'])
  return { nazwa, slug, wlasciciel, hosting }
}

export interface DepsZakladania {
  env: Env
  now: Date
  sender: InvitationSender
  log?: (m: string) => void
}

export interface ZaproszenieApi {
  email: string
  wazneDo: string
  /** true = mail z linkiem przyjął serwer poczty instancji; link wtedy nie wraca. */
  wyslane: boolean
  /** Link do przekazania właścicielowi, tylko gdy mail nie wyszedł (konto z niego ma hasło do zmiany). */
  link: string | null
}

function warunkiHostingu(env: Env): string {
  if (appModeOf(env) !== 'hosted') throw new OperatorKonflikt(MSG_TYLKO_HOSTING)
  const base = panelBaseUrl(env)
  if (!base) throw new OperatorKonflikt(MSG_BRAK_PANEL_URL)
  return base
}

async function wyslij(
  sys: PrismaClient,
  inv: { id: string; token: string; expiresAt: Date; organizationId: string; organizationName: string; email: string },
  base: string,
  d: DepsZakladania,
): Promise<ZaproszenieApi> {
  const link = invitationLink(base, inv.token)
  let wyslane = false
  try {
    wyslane = (await d.sender.send({ id: inv.id, email: inv.email, organizationName: inv.organizationName, role: 'WLASCICIEL', link, expiresAt: inv.expiresAt })).delivered
    if (wyslane) await markInvitationDelivered(sys, { id: inv.id, organizationId: inv.organizationId })
  } catch (e) {
    // zaproszenie zostaje; link wraca operatorowi (bez treści błędu: mogłaby zawierać link)
    ;(d.log ?? ((m: string) => console.error(m)))(`[operator] wysyłka zaproszenia: ${(e as Error)?.name ?? 'błąd'}`)
    wyslane = false
  }
  return { email: inv.email, wazneDo: inv.expiresAt.toISOString(), wyslane, link: wyslane ? null : link }
}

async function zaproszenieTx(tx: Prisma.TransactionClient, organizationId: string, email: string, aktor: string, now: Date) {
  const inv = await createInvitation(tx, { organizationId, email, role: 'WLASCICIEL', permissions: [], invitedById: null, odOperatora: true, now })
  // bez tokenu i jego skrótu; adres jest w zaproszeniu, w historii tylko rola i źródło
  await tx.auditLog.create({ data: { organizationId, entity: 'Invitation', entityId: inv.id, actorId: aktor, after: { role: 'WLASCICIEL', permissions: [], zaproszenie: true, odOperatora: true } } })
  return inv
}

export interface WynikZalozenia {
  firma: { id: string; slug: string; nazwa: string }
  hosting: KontoHostinguApi | null
  zaproszenie: ZaproszenieApi
}

/**
 * `POST /firmy`: nowa firma (+ konto hostingu) + zaproszenie właściciela w jednej transakcji, potem mail. Slug podaje
 * operator, więc ponowienie tego samego żądania (np. po przerwanym połączeniu) kończy się 409 na slugu, a nie drugą
 * firmą; dwa równoległe żądania z tym samym slugiem też: drugie pada na unikalności i wraca jako 409.
 */
export async function zalozFirmeZZaproszeniem(sys: PrismaClient, dane: NowaFirma, aktor: string, d: DepsZakladania): Promise<WynikZalozenia> {
  const base = warunkiHostingu(d.env)
  const zapis = async (tx: Prisma.TransactionClient) => {
    const p = presetNowejFirmy({ slug: dane.slug, name: dane.nazwa })
    const zajety = await tx.organization.findFirst({ where: { OR: [{ slug: p.slug }, { id: p.id }] }, select: { id: true } })
    if (zajety) throw new OperatorKonflikt(MSG_SLUG_ZAJETY, 'slug')
    // Wiersz firmy zakładamy jawnie, zanim preset dołoży resztę. `applyOrgPresetTx` jest idempotentny: firmę, którą
    // równoległe żądanie zatwierdziło między sprawdzeniem wyżej a presetem, uznałby za „już jest” i dopisał do niej
    // drugie zaproszenie właściciela. `create` zawsze pada na unikalności id albo sluga (P2002 → 409 niżej),
    // a gdy tamta transakcja jeszcze trwa, czeka na jej koniec.
    await tx.organization.create({ data: { id: p.id, slug: p.slug, name: p.name, settings: (p.settings ?? {}) as Prisma.InputJsonValue } })
    await applyOrgPresetTx(tx, p)
    await tx.auditLog.create({ data: { organizationId: p.id, entity: 'Organization', entityId: p.id, actorId: aktor, after: { nazwa: p.name, slug: p.slug, zalozona: 'operator' } } })
    let hosting = null
    if (dane.hosting) {
      hosting = await tx.hostingAccount.create({ data: { organizationId: p.id, ...wierszZDanych(dane.hosting) } })
      await tx.auditLog.create({ data: { organizationId: p.id, entity: AUDYT_HOSTINGU, entityId: p.id, actorId: aktor, after: dane.hosting as unknown as Prisma.InputJsonValue } })
    }
    const inv = await zaproszenieTx(tx, p.id, dane.wlasciciel.email, aktor, d.now)
    return { id: p.id, slug: p.slug, nazwa: p.name, hosting, inv }
  }
  let r: Awaited<ReturnType<typeof zapis>>
  try {
    r = await sys.$transaction(zapis, { timeout: 30_000, maxWait: 30_000 })
  } catch (e) {
    // równoległe założenie z tym samym slugiem: unikalność w bazie
    if (typeof e === 'object' && e && (e as { code?: string }).code === 'P2002') throw new OperatorKonflikt(MSG_SLUG_ZAJETY, 'slug')
    throw e
  }
  const zaproszenie = await wyslij(sys, { ...r.inv, organizationId: r.id, organizationName: r.nazwa, email: dane.wlasciciel.email }, base, d)
  return { firma: { id: r.id, slug: r.slug, nazwa: r.nazwa }, hosting: r.hosting ? apiZWiersza(r.hosting) : null, zaproszenie }
}

/** Blokada wiersza firmy czeka na każdą otwartą transakcję zapisu tej firmy (np. import): limit jak w zapisie konta. */
const TX_ZAPROSZENIA = { timeout: 20_000, maxWait: 20_000 } as const

/**
 * `POST /firmy/{firma}/zaproszenie`: nowe zaproszenie właściciela, wyłącznie dla firmy bez aktywnego właściciela (mail
 * nie doszedł albo pierwszy link wygasł). Firma z aktywnym właścicielem = 409 bez zaproszenia: operator nie dopisuje
 * osób do działającej firmy. Otwarte zaproszenie na ten adres zostaje cofnięte (nowy link zastępuje stary). Firma
 * nieaktywna albo z kontem zawieszonym lub zamkniętym = odmowa, bo przyjęcie i tak by nie przeszło.
 */
export async function zaprosWlasciciela(sys: PrismaClient, firma: FirmaRef, wlasciciel: { email: string }, aktor: string, d: DepsZakladania): Promise<{ zaproszenie: ZaproszenieApi }> {
  const base = warunkiHostingu(d.env)
  if (!firma.active) throw new OperatorKonflikt('Firma jest wyłączona: zaproszenia nie da się przyjąć')
  const inv = await sys.$transaction(async (tx) => {
    // ta sama kolejność blokad co zapis konta hostingu przez operatora (wiersz firmy najpierw)
    await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${firma.id} FOR UPDATE`
    const konto = await tx.hostingAccount.findUnique({ where: { organizationId: firma.id }, select: { stan: true } })
    if (konto && (konto.stan === 'suspended' || konto.stan === 'closed')) throw new OperatorKonflikt('Konto hostingu firmy jest zawieszone albo zamknięte: zaproszenia nie da się przyjąć')
    // operator zaprasza tylko do firmy bez działającego właściciela; kolejne osoby zaprasza właściciel w panelu.
    // Ten warunek idzie przed czymkolwiek, co zależy od adresu: firma z właścicielem daje jeden komunikat bez względu
    // na podany adres, więc tokenem operatora nie da się sprawdzić, kto jest właścicielem firmy.
    if (await maAktywnegoWlasciciela(tx, firma.id)) throw new OperatorKonflikt(MSG_MA_WLASCICIELA)
    const czlonek = await tx.membership.findFirst({ where: { organizationId: firma.id, user: { email: wlasciciel.email } }, select: { active: true, role: true } })
    // tu firma nie ma aktywnego właściciela, więc ten adres to właściciel z wyłączonym kontem osoby
    if (czlonek?.active && czlonek.role === 'WLASCICIEL') throw new OperatorKonflikt('Ta osoba jest już właścicielem firmy', 'wlasciciel.email')
    // przyjęcie przez aktywną osobę nie zmienia jej roli (zaproszenia), więc zaproszenie nic by nie dało
    if (czlonek?.active) throw new OperatorKonflikt('Ta osoba ma już dostęp do firmy z inną rolą: rolę zmienia właściciel w panelu', 'wlasciciel.email')
    if (czlonek && !czlonek.active) throw new OperatorKonflikt('Ta osoba ma wyłączony dostęp do firmy: włącza go właściciel w panelu', 'wlasciciel.email')
    return zaproszenieTx(tx, firma.id, wlasciciel.email, aktor, d.now)
  }, TX_ZAPROSZENIA)
  return { zaproszenie: await wyslij(sys, { ...inv, organizationId: firma.id, organizationName: firma.name, email: wlasciciel.email }, base, d) }
}
