'use server'
// Karta produktu bez stanu → „Pliki dla klienta”: wgranie pliku (trasa /api/wgraj/produkt-plik-cyfrowy woła tę akcję),
// dodanie linku https i „Usuń” (archiwum: plik zostaje w magazynie, przestaje być wydawany klientom). Uprawnienie jak
// przy zdjęciach produktu (`produkty.dodawanie`), klient bazy firmy z sesji (RLS). Typ pliku sprawdza osłona uploadu po
// treści (PDF, EPUB, MOBI, ZIP), nie po nazwie; nazwa dla klienta dostaje rozszerzenie z rozpoznanego typu.
import { revalidatePath } from 'next/cache'
import { archiwizuj, dodajLink, dodajPlik } from '@/lib/cyfrowe/zasoby'
import { cyfrowyPolicy, readUpload } from '@/lib/files/upload-guard'
import { requirePermission } from '@/lib/panel/kontekst'

/** Stan sekcji: komunikat po akcji (jak zakładka „Zdjęcia”), bez parametrów w adresie. */
export interface StanPlikow {
  ok: boolean
  komunikat: string | null
}

const ID_PRODUKTU = /^[a-z0-9]{1,40}$/i
const ID_ZASOBU = /^[0-9a-f-]{36}$/i

type Kontekst = Awaited<ReturnType<typeof requirePermission>>

async function wgraj(ctx: Kontekst, productId: string, form: FormData): Promise<StanPlikow> {
  const plik = await readUpload(form.get('plik'), cyfrowyPolicy(), { fallbackName: 'plik' })
  if (!plik) return { ok: false, komunikat: 'Wybierz plik do wgrania.' }
  if (!plik.ok) return { ok: false, komunikat: plik.message.slice(0, 300) }
  const r = await dodajPlik(ctx.db, { productId, fileName: plik.file.fileName, mime: plik.file.mime, bytes: plik.file.content, actorId: ctx.user.id })
  if (!r.ok) return { ok: false, komunikat: r.message.slice(0, 300) }
  return { ok: true, komunikat: `Plik „${r.zasob.fileName}” dodany. Klient dostanie go w linku do pobrania.` }
}

/** `co` = wgraj | link | usun. */
export async function akcjaPlikow(_prev: StanPlikow, form: FormData): Promise<StanPlikow> {
  const ctx = await requirePermission('produkty.dodawanie')
  const productId = String(form.get('produkt') ?? '')
  if (!ID_PRODUKTU.test(productId)) return { ok: false, komunikat: 'Nie ma takiego produktu.' }
  const co = String(form.get('co') ?? '')
  let stan: StanPlikow
  if (co === 'wgraj') stan = await wgraj(ctx, productId, form)
  else if (co === 'link') {
    const r = await dodajLink(ctx.db, { productId, url: String(form.get('adres') ?? '').slice(0, 4000), nazwa: String(form.get('nazwa') ?? '').slice(0, 400), actorId: ctx.user.id })
    stan = r.ok ? { ok: true, komunikat: `Link „${r.zasob.fileName}” dodany.` } : { ok: false, komunikat: r.message }
  } else if (co === 'usun') {
    const zasob = String(form.get('zasob') ?? '')
    // zasób spoza tego produktu (np. podmieniony identyfikator) traktujemy jak brak
    const jest = ID_ZASOBU.test(zasob) && !!(await ctx.db.digitalAsset.findFirst({ where: { id: zasob, productId }, select: { id: true } }))
    stan = jest && (await archiwizuj(ctx.db, zasob, ctx.user.id))
      ? { ok: true, komunikat: 'Usunięte z produktu: klienci już go nie dostaną (kopia zostaje w archiwum).' }
      : { ok: false, komunikat: 'Tego pliku albo linku już nie ma w produkcie (odśwież stronę).' }
  } else return { ok: false, komunikat: 'Nieznana akcja.' }
  if (stan.ok) revalidatePath(`/produkty/${productId}`)
  return stan
}
