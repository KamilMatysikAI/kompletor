'use server'
// Produkty → Ceny w kanałach: ustawienia cen (cenniki, źródło ceny konta, ceny ręczne), „Odśwież z wFirmy” i wysyłka
// cen do kanałów (próg zmiany, „Potwierdź”, „Wyślij ceny teraz”). Uprawnienie `produkty.dodawanie`. Do kanału ceny
// wysyła tylko worker (lib/ceny/zapis.ts) i tylko na kontach z „Wysyłaj ceny z Kompletora”; tu najwyżej zlecenie.
import type { Channel } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { notFound, redirect } from 'next/navigation'
import { requirePermission } from '@/lib/panel/kontekst'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { potwierdzZmiane, ustawProgZmianyCen, ZapisCenError, zlecWysylkeCen } from '@/lib/ceny/zapis'
import { CenyError, kwotaZFormularza, narzutZFormularza, usunCennik, ustawCeneOferty, ustawCeneWCenniku, ustawRegulaKonta, utworzCennik, zlecOdswiezenieCen, zmienCennik } from '@/lib/ceny/ustawienia'

const ADRES = '/produkty/ceny'
const t = (f: FormData, k: string) => String(f.get(k) ?? '').trim()

async function wykonaj(fn: () => Promise<void>, ok: string, kotwica = ''): Promise<never> {
  try {
    await fn()
  } catch (e) {
    if (e instanceof CenyError || e instanceof ZapisCenError) redirect(`${ADRES}?${new URLSearchParams({ blad: e.message })}${kotwica}`)
    console.error(`[ceny] ${e instanceof Error ? e.name : 'błąd'}`)
    redirect(`${ADRES}?${new URLSearchParams({ blad: 'Nie udało się zapisać. Spróbuj ponownie.' })}`)
  }
  revalidatePath(ADRES)
  redirect(`${ADRES}?${new URLSearchParams({ zapisano: ok })}${kotwica}`)
}

/** Konto z formularza (`CHANNEL:id`). */
function konto(v: string): { channel: Channel; channelAccountId: string } {
  const [channel, ...rest] = v.split(':')
  if (!channel || !rest.length) throw new CenyError('Wybierz konto kanału.')
  return { channel: channel as Channel, channelAccountId: rest.join(':') }
}

/** Cena z formularza: pusta = usuń cenę ręczną, inaczej kwota > 0. */
const cenaZ = (f: FormData) => (t(f, 'cena') === '' ? null : kwotaZFormularza(f.get('cena')))

export async function dodajCennik(f: FormData): Promise<void> {
  const ctx = await requirePermission('produkty.dodawanie')
  const source = t(f, 'zrodlo') === 'WFIRMA' ? 'WFIRMA' : 'KOMPLETOR'
  await wykonaj(() => utworzCennik(ctx.db, { key: t(f, 'klucz'), name: t(f, 'nazwa'), source, wfirmaPriceName: t(f, 'grupa') || null, currency: t(f, 'waluta') || null }, ctx.user.id).then(() => undefined), 'cennik')
}

export async function zmienCennikAkcja(f: FormData): Promise<void> {
  const ctx = await requirePermission('produkty.dodawanie')
  await wykonaj(() => zmienCennik(ctx.db, t(f, 'id'), { name: t(f, 'nazwa'), wfirmaPriceName: t(f, 'grupa') || null, currency: t(f, 'waluta') || null }, ctx.user.id), 'cennik-zmiana')
}

export async function usunCennikAkcja(f: FormData): Promise<void> {
  const ctx = await requirePermission('produkty.dodawanie')
  await wykonaj(() => usunCennik(ctx.db, t(f, 'id'), ctx.user.id), 'cennik-usuniety')
}

export async function zapiszRegulaKonta(f: FormData): Promise<void> {
  const ctx = await requirePermission('produkty.dodawanie')
  const zrodlo = t(f, 'zrodlo')
  await wykonaj(async () => {
    const narzut = narzutZFormularza(f.get('narzut'))
    await ustawRegulaKonta(
      ctx.db,
      {
        ...konto(t(f, 'konto')),
        mode: zrodlo ? 'CENNIK' : 'NIE_RUSZAJ',
        priceListId: zrodlo || null,
        rule: narzut !== null && narzut !== 0 ? 'NARZUT' : 'BEZ_ZMIANY',
        markupPct: narzut,
      },
      ctx.user.id,
    )
  }, 'konto')
}

export async function zapiszCeneWCenniku(f: FormData): Promise<void> {
  const ctx = await requirePermission('produkty.dodawanie')
  await wykonaj(async () => {
    const sku = t(f, 'sku')
    const p = sku ? await ctx.db.product.findFirst({ where: { sku }, select: { id: true } }) : null
    if (!p) throw new CenyError(`Nie ma produktu o SKU „${sku}”.`)
    await ustawCeneWCenniku(ctx.db, t(f, 'cennik'), p.id, cenaZ(f), ctx.user.id)
  }, 'cena')
}

/** Cena ręczna oferty: oferta wskazana numerem w kanale i kontem (każda oferta, nie tylko te widoczne na ekranie). */
export async function zapiszCeneOferty(f: FormData): Promise<void> {
  const ctx = await requirePermission('produkty.dodawanie')
  await wykonaj(async () => {
    const numer = t(f, 'numer')
    if (!numer) throw new CenyError('Podaj numer oferty w kanale.')
    const o = await ctx.db.channelOffer.findFirst({ where: { ...konto(t(f, 'konto')), externalId: numer }, select: { id: true } })
    if (!o) throw new CenyError(`Na tym koncie nie ma oferty o numerze „${numer}”. Numery ofert widać w tabeli wyżej.`)
    await ustawCeneOferty(ctx.db, o.id, cenaZ(f), ctx.user.id)
  }, 'oferta')
}

export async function odswiezZWfirmy(): Promise<void> {
  const ctx = await requirePermission('produkty.dodawanie')
  await wykonaj(() => zlecOdswiezenieCen(ctx.db), 'odswiezanie')
}

/**
 * Próg zmiany ceny i dolna granica obniżki, powyżej / poniżej których wysyłka czeka na „Potwierdź”. Te same uprawnienia
 * co wyłącznik „Wysyłaj ceny z Kompletora” na koncie (zmiana trybu kanału i ustawienia).
 */
export async function zapiszProgCen(f: FormData): Promise<void> {
  const ctx = await requirePermission('kanaly.tryb')
  if (!ctx.permissions.has('ustawienia')) notFound()
  await wykonaj(() => ustawProgZmianyCen(ctx.db, f.get('prog'), ctx.user.id, f.get('dolna')), 'prog', '#wysylka')
}

/** „Potwierdź” przy zmianie ponad próg: zgoda na tę jedną kwotę tej oferty. */
export async function potwierdzCene(f: FormData): Promise<void> {
  const ctx = await requirePermission('produkty.dodawanie')
  await wykonaj(() => potwierdzZmiane(ctx.db, { registry: defaultRegistry() }, { konto: t(f, 'konto'), externalId: t(f, 'numer'), nowaGr: Number(t(f, 'gr')) }, ctx.user.id), 'potwierdzone', '&podglad=1#wysylka')
}

/** „Wyślij ceny teraz”: zlecenie przebiegu workera (wysyła tylko konta z wyłącznikiem cen). */
export async function wyslijCenyTeraz(): Promise<void> {
  const ctx = await requirePermission('produkty.dodawanie')
  await wykonaj(() => zlecWysylkeCen(ctx.db), 'wysylka', '#wysylka')
}
