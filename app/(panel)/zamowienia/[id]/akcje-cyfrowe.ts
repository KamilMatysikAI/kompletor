'use server'
// Karta zamówienia → linki do pobrania pozycji bez stanu: „Wyślij ponownie” (nowy link mailem, stary przestaje działać)
// i „Przedłuż” (ten sam link, termin dłuższy o ważność z ustawień). Uprawnienie jak inne akcje pozycji
// (`zamowienia.edycja_pozycji`), klient bazy firmy z sesji (RLS). Link musi należeć do zamówienia z formularza.
// Komunikat wraca kodem w adresie karty (lib/karta/komunikaty.ts); jawnego linku nic tu nie zwraca: wynik
// `wyslijPonownie` nie ma tokenu, a do przeglądarki i logu idzie tylko kod odmowy albo sukcesu.
//
// „Wyślij ponownie” przechodzi przez bramkę karty (`bramkaKarty`: zamówienie firmy i tryb pracy konta) i bramki maila
// (`bramkaMaila`: moduł, wysyłka na instalacji, poczta firmy, tryb konta sklepu) oraz bramki samego zamówienia
// (`powodZamowienia`: nieopłacone, w trakcie anulowania). Przy zamkniętej bramce działający link
// zostaje (odmowa z powodem słowami, co trzeba włączyć), bo nowy link zgasiłby stary, a mail i tak by nie wyszedł.
// Link, który już nie działa (unieważniony, wygasły, z wyczerpanym limitem, niewysłany), wolno odnowić zawsze: nic nie
// gaśnie, a mail wyjdzie sam po otwarciu bramki (komunikat o tym na karcie). „Przedłuż” maila nie wysyła, więc bramek
// maila nie sprawdza.
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { ustawieniaFirmy, przedluz, wyslijPonownie, type WynikZmiany } from '@/lib/cyfrowe/dostarczenia'
import { bramkaMaila, powodZamowienia } from '@/lib/cyfrowe/karta'
import { bramkaKarty, ID_RE } from '@/lib/karta/bramka'
import { naKarte } from '@/lib/karta/komunikaty-serwer'
import { requirePermission } from '@/lib/panel/kontekst'

const ID_LINKU = /^[0-9a-f-]{36}$/i
const KOTWICA = '#pliki-klienta'

const ODMOWA: Record<Exclude<WynikZmiany, { ok: true }>['powod'], string> = {
  brak: 'Nie ma takiego linku w tym zamówieniu (odśwież kartę).',
  uniewaznione: 'Link jest unieważniony: przedłużyć go nie można, nowy link wyśle „Wyślij ponownie”.',
  anulowane: 'Zamówienie jest anulowane: link nie działa.',
  'pozycja-usunieta': 'Pozycja jest usunięta z zamówienia albo w całości odrzucona: link nie działa.',
  niewyslany: 'Mail z tym linkiem nie wyszedł, a przedłużenie go nie wyśle: użyj „Wyślij ponownie”.',
}

/** Tryb pracy konta wyłączony (konto w podglądzie albo wyłącznik instalacji): słowami, gdzie to się włącza. */
const ZAMKNIETY_TRYB = 'konto sklepu nie jest w trybie aktywnym (Ustawienia → Sprzedaż i kanały → Kanały sprzedaży)'

type Akcja = 'wyslij' | 'przedluz'

type Kontekst = Awaited<ReturnType<typeof requirePermission>>

type Link = { sentAt: Date | null; revokedAt: Date | null; expiresAt: Date; downloads: number; maxDownloads: number }

/** Czy klient może dziś pobrać pliki tym linkiem (wysłany, nieunieważniony, w terminie, z pobraniami). */
const linkDziala = (d: Link, now: Date) => !!d.sentAt && !d.revokedAt && d.expiresAt > now && d.downloads < d.maxDownloads

/**
 * Zamknięta bramka maila dla zamówienia słowami albo null (mail z nowym linkiem wyjdzie w ciągu kilku minut).
 * `zamowienie`: przeszkoda w samym zamówieniu (nieopłacone, w trakcie anulowania), nie w ustawieniach.
 */
async function bramkaWysylki(db: Kontekst['db'], orderId: string): Promise<{ powod: string; zamowienie: boolean } | null> {
  const b = await bramkaKarty(db, orderId, (x) => db.order.findUnique({ where: { id: x }, select: { channel: true, channelAccountId: true } }))
  if (!b.ok) return { powod: ZAMKNIETY_TRYB, zamowienie: false }
  const mail = await bramkaMaila(db, await ustawieniaFirmy(db), b.konto?.statusMode ?? null, process.env)
  if (mail) return { powod: mail, zamowienie: false }
  const o = await db.order.findUnique({ where: { id: orderId }, select: { paymentState: true, pendingAction: true } })
  const powod = o ? powodZamowienia(o) : null
  return powod ? { powod, zamowienie: true } : null
}

async function wykonaj(ctx: Kontekst, form: FormData, co: Akcja): Promise<never> {
  const id = String(form.get('zamowienie') ?? '')
  const link = String(form.get('link') ?? '')
  if (!ID_RE.test(id)) redirect('/zamowienia')
  const now = new Date()
  let blad: string | null = null
  let czeka = false
  const d = ID_LINKU.test(link)
    ? await ctx.db.digitalDelivery.findFirst({ where: { id: link, orderId: id }, select: { id: true, sentAt: true, revokedAt: true, expiresAt: true, downloads: true, maxDownloads: true } })
    : null
  if (!d) blad = ODMOWA.brak
  else {
    if (co === 'wyslij') {
      const zamknieta = await bramkaWysylki(ctx.db, id)
      if (zamknieta && linkDziala(d, now))
        blad = `Nowego linku nie wysłano: ${zamknieta.powod}. Obecny link działa dalej; ${zamknieta.zamowienie ? 'gdy to się zmieni,' : 'po włączeniu'} kliknij „Wyślij ponownie” jeszcze raz.`
      else czeka = !!zamknieta
    }
    if (!blad) {
      const r = co === 'wyslij' ? await wyslijPonownie(ctx.db, d.id, { actorId: ctx.user.id, now }) : await przedluz(ctx.db, d.id, { actorId: ctx.user.id, now })
      if (!r.ok) blad = ODMOWA[r.powod]
    }
  }
  revalidatePath(`/zamowienia/${id}`)
  redirect(
    await naKarte(id, blad ? { blad } : co === 'przedluz' ? { ok: 'cyfrowe.przedluzone' } : czeka ? { info: 'cyfrowe.nowy-link-czeka' } : { ok: 'cyfrowe.nowy-link' }, KOTWICA),
  )
}

export async function wyslijLinkPonownieKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.edycja_pozycji')
  await wykonaj(ctx, form, 'wyslij')
}

export async function przedluzLinkKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.edycja_pozycji')
  await wykonaj(ctx, form, 'przedluz')
}
