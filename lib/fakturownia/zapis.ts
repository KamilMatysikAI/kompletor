import { stanFakturowni, zewnetrznyStan } from './zrodlo-stanu'
import type { Prisma } from '@prisma/client'
import type { Env } from '../konfiguracja'
import { zaszyfrujSekret, zapiszSekretTx } from '../sekrety'
import { normalizujSubdomene } from './klient'
import { identyfikatorFakturowni, normalizujSku, parseUstawieniaFakturowni, FAKTUROWNIA_KEY, SEKRET_DOMENA, SEKRET_TOKEN, type UstawieniaFakturowni } from './ustawienia'

export class UstawieniaFakturowniError extends Error {}

export interface FormularzFakturowni {
  obiegZk?: boolean
  vatZKartySku?: string
  paragonVat8Sku?: string
  dzialId?: string
  miejsceWystawienia?: string
  wysylkaProduktId?: string
  magazynId: string
  cennikId: string
  cennikKlucz: string
  klientRezerwacjiId: string
  produkty: string
  pelnyKatalog?: boolean
  subdomena: string
  token: string
  stany: boolean
  ceny: boolean
  rezerwacje: boolean
  rezerwacjeZewnetrzne?: boolean
  korekty?: boolean
  suchyPrzebieg: boolean
}

export function fakturowniaZFormularza(form: FormData): FormularzFakturowni | undefined {
  if (!form.has('fakturowniaPole')) return undefined
  const s = (key: string) => String(form.get(`fakturownia.${key}`) ?? '').trim()
  const b = (key: string) => s(key) === 'tak'
  return {
    vatZKartySku: s('vatZKartySku'), paragonVat8Sku: s('paragonVat8Sku'),
    miejsceWystawienia: s('miejsceWystawienia'),
    obiegZk: b('obiegZk'), dzialId: s('dzialId'), magazynId: s('magazynId'), cennikId: s('cennikId'), cennikKlucz: s('cennikKlucz'), klientRezerwacjiId: s('klientRezerwacjiId'),
    ...(form.has('fakturownia.wysylkaProduktId') ? { wysylkaProduktId: s('wysylkaProduktId') } : {}),
    produkty: s('produkty'), subdomena: s('subdomena'), token: s('token'), stany: b('stany'), ceny: b('ceny'), rezerwacje: b('rezerwacje'),
    rezerwacjeZewnetrzne: b('rezerwacjeZewnetrzne'), korekty: b('korekty'),
    ...(form.has('fakturownia.zakres') ? { pelnyKatalog: s('zakres') === 'pelny' } : {}),
    suchyPrzebieg: s('tryb') !== 'zapis',
  }
}

const aktywneRezerwacje = async (tx: Prisma.TransactionClient) => await tx.fakturowniaRezerwacja.count({
  where: { OR: [
    { stan: { in: ['TWORZENIE', 'AKTYWNA', 'ZWALNIANIE'] } },
    { stan: 'BLAD', OR: [{ docId: { not: null } }, { pozycje: { not: {} } }] },
  ] },
}) || await tx.fakturowniaDokument.count({ where: { completedAt: null, saleStartedAt: { not: null }, order: { status: { not: 'ANULOWANE' } } } })

async function sprawdzPowrotDoLokalnegoStanu(tx: Prisma.TransactionClient) {
  if (await tx.reservation.findFirst({ where: { warehouseId: 'glowny', state: { in: ['ACTIVE', 'CONSUMING'] } }, select: { id: true } }))
    throw new UstawieniaFakturowniError('Zakończ otwarte przydziały do kompletacji przed wyłączeniem stanów z Fakturowni.')
}

export async function sprawdzZmianeProgramuFakturowni(tx: Prisma.TransactionClient, odchodzimy: boolean): Promise<void> {
  if (await tx.invoiceAttempt.count({ where: { state: { in: ['SENDING', 'UNKNOWN'] } } })) {
    throw new UstawieniaFakturowniError('Rozlicz dokumenty w toku, zanim zmienisz program na Fakturownię albo z Fakturowni.')
  }
  if (odchodzimy && await aktywneRezerwacje(tx)) throw new UstawieniaFakturowniError('Rozlicz otwarte rezerwacje Fakturowni, zanim zmienisz program.')
  if (odchodzimy && await stanFakturowni(tx)) await sprawdzPowrotDoLokalnegoStanu(tx)
  if (odchodzimy && await tx.return.count({ where: { status: 'KOREKTA', invoiceDocId: null } }))
    throw new UstawieniaFakturowniError('Rozlicz zlecone korekty Fakturowni, zanim zmienisz program.')
}

export async function zapiszFakturownieTx(
  tx: Prisma.TransactionClient,
  input: FormularzFakturowni,
  ctx: { organizationId: string; actorId: string; env: Env; teraz(): Promise<Date>; dotychczasowe: Prisma.JsonValue; tenSamProgram: boolean },
): Promise<{ ustawienia: UstawieniaFakturowni; zmiana: boolean }> {
  const id = (v: string, pole: string) => {
    const n = identyfikatorFakturowni(v)
    if (v && n === null) throw new UstawieniaFakturowniError(`${pole}: wpisz dodatni numer.`)
    return n
  }
  const przed = parseUstawieniaFakturowni(ctx.dotychczasowe)
  const pelnyKatalog = input.pelnyKatalog ?? !!przed.pelnyKatalog
  const dzialId = id(input.dzialId ?? '', 'Dział Fakturowni')
  const wysylkaProduktId = input.wysylkaProduktId === undefined ? przed.wysylkaProduktId
    : id(input.wysylkaProduktId, 'Karta usługi dostawy w Fakturowni')
  const obiegZk = input.obiegZk === true
  const korekty = input.korekty ?? przed.korekty ?? false
  if (obiegZk && !input.rezerwacje) throw new UstawieniaFakturowniError('Włącz rezerwacje dla obiegu ZK.')
  const rezerwacjeZewnetrzne = input.rezerwacjeZewnetrzne === true
  if (rezerwacjeZewnetrzne && input.rezerwacje) throw new UstawieniaFakturowniError('Rezerwacje zakłada albo Kompletor, albo Fakturownia poza Kompletorem: wybierz jedno.')
  if (rezerwacjeZewnetrzne && !(input.stany && pelnyKatalog)) throw new UstawieniaFakturowniError('Rezerwacje poza Kompletorem wymagają pobierania stanów pełnego katalogu.')
  const magazynId = id(input.magazynId, 'Magazyn Fakturowni')
  const cennikId = id(input.cennikId, 'Cennik Fakturowni')
  const klientRezerwacjiId = id(input.klientRezerwacjiId, 'Klient rezerwacji')
  const lista = (v = '') => {
    const sku = [...new Set(v.split(/[,\n]+/).map(normalizujSku).filter(Boolean))]
    if (sku.length > 2000 || sku.some(k => k.length > 100)) throw new UstawieniaFakturowniError('Wpisz do 2000 kodów SKU, po najwyżej 100 znaków.')
    return sku
  }
  const produkty = lista(input.produkty)
  const vatZKartySku = lista(input.vatZKartySku)
  const paragonVat8Sku = lista(input.paragonVat8Sku)
  if ((input.stany || input.ceny || (input.rezerwacje && !obiegZk)) && !pelnyKatalog && !produkty.length) throw new UstawieniaFakturowniError('Podaj kody SKU produktów do synchronizacji lub rezerwacji.')
  if ((input.stany || input.ceny || input.rezerwacje || korekty) && !magazynId) throw new UstawieniaFakturowniError('Podaj numer magazynu Fakturowni przed włączeniem synchronizacji, rezerwacji lub korekt.')
  const cennikKlucz = input.cennikKlucz || null
  if (input.ceny && (!cennikId || !cennikKlucz || !(await tx.priceList.count({ where: { key: cennikKlucz, source: 'KOMPLETOR', currency: 'PLN' } })))) {
    throw new UstawieniaFakturowniError('Synchronizacja cen wymaga numeru cennika Fakturowni i cennika Kompletora w PLN.')
  }
  const zmianaObiegu = obiegZk !== !!przed.obiegZk || (obiegZk && przed.suchyPrzebieg !== input.suchyPrzebieg)
  const zmianaRezerwacji = zmianaObiegu || magazynId !== przed.magazynId || pelnyKatalog !== !!przed.pelnyKatalog ||
    (przed.rezerwacje && !input.rezerwacje) || (!pelnyKatalog && przed.produkty.some((sku) => !produkty.includes(sku)))
  if (zmianaRezerwacji && await aktywneRezerwacje(tx)) throw new UstawieniaFakturowniError('Rozlicz otwarte rezerwacje, zanim zmienisz magazyn lub zakres produktów, usuniesz ich kody SKU lub wyłączysz rezerwacje Fakturowni.')

  const subdomena = input.subdomena ? normalizujSubdomene(input.subdomena) : null
  if (input.subdomena && !subdomena) throw new UstawieniaFakturowniError('Podaj subdomenę konta Fakturowni, np. „moj-sklep”.')
  if (input.token.length > 8192 || /\s/.test(input.token)) throw new UstawieniaFakturowniError('Wklej sam token Fakturowni, bez spacji i nowych linii.')
  const zapisane = await tx.integrationSecret.findMany({ where: { channel: null, channelAccountId: null, name: { in: [SEKRET_DOMENA, SEKRET_TOKEN] } }, select: { name: true } })
  const ma = (name: string) => zapisane.some((s) => s.name === name)
  if (subdomena && ma(SEKRET_DOMENA) && (await tx.invoiceAttempt.count({ where: { program: FAKTUROWNIA_KEY } }) || await aktywneRezerwacje(tx))) {
    throw new UstawieniaFakturowniError('Nie można podmienić konta Fakturowni z historią dokumentów lub otwartymi rezerwacjami. Token tego samego konta można wymienić.')
  }
  if ((input.stany || input.ceny || input.rezerwacje || korekty) && (!(subdomena || ma(SEKRET_DOMENA)) || !(input.token || ma(SEKRET_TOKEN)))) {
    throw new UstawieniaFakturowniError('Zapisz subdomenę i token Fakturowni, zanim włączysz jej funkcje.')
  }
  for (const [name, value] of [[SEKRET_DOMENA, subdomena], [SEKRET_TOKEN, input.token]] as const) {
    if (!value) continue
    await zapiszSekretTx(tx, ctx.organizationId, name, null, zaszyfrujSekret(ctx.env, ctx.organizationId, name, null, value))
    await tx.auditLog.create({ data: { entity: 'IntegrationSecret', entityId: name, actorId: ctx.actorId, after: { zmiana: 'zapisano' } } })
  }
  const rezerwacjeOd = input.rezerwacje
    ? (ctx.tenSamProgram && !zmianaObiegu && przed.rezerwacje && przed.suchyPrzebieg === input.suchyPrzebieg && przed.rezerwacjeOd) || (await ctx.teraz()).toISOString()
    : null
  const ustawienia: UstawieniaFakturowni = {
    magazynId, cennikId, cennikKlucz, klientRezerwacjiId, produkty,
    ...(pelnyKatalog ? { pelnyKatalog: true } : {}),
    ...(vatZKartySku.length ? { vatZKartySku } : {}),
    ...(paragonVat8Sku.length ? { paragonVat8Sku } : {}),
    stany: input.stany, ceny: input.ceny, rezerwacje: input.rezerwacje, ...(rezerwacjeZewnetrzne ? { rezerwacjeZewnetrzne } : {}), dokumenty: obiegZk, ...(obiegZk ? { obiegZk } : {}), ...(dzialId ? { dzialId } : {}),
    ...(korekty ? { korekty: true } : {}),
    ...(input.miejsceWystawienia ? { miejsceWystawienia: input.miejsceWystawienia } : {}),
    ...(wysylkaProduktId ? { wysylkaProduktId } : {}),
    suchyPrzebieg: input.suchyPrzebieg, rezerwacjeOd,
  }
  if (ctx.tenSamProgram && zewnetrznyStan(przed) && !zewnetrznyStan(ustawienia)) await sprawdzPowrotDoLokalnegoStanu(tx)
  const zmiana = JSON.stringify(przed) !== JSON.stringify(ustawienia)
  if (zmiana) await tx.auditLog.create({ data: { entity: 'Organization.fakturownia', entityId: ctx.organizationId, actorId: ctx.actorId, before: { ...przed }, after: { ...ustawienia } } })
  return { ustawienia, zmiana: zmiana || !!subdomena || !!input.token }
}
