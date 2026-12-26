'use server'
// Karta produktu → „Pliki do druku”: wgranie PDF-u wybranego rodzaju (trasa /api/wgraj/produkt-plik-druku woła tę
// akcję; nowy plik tego samego rodzaju odkłada poprzedni do archiwum) i „Usuń” (archiwum: bajty zostają w magazynie,
// plik przestaje się drukować). Uprawnienie jak przy zdjęciach produktu (`produkty.dodawanie`), klient bazy firmy
// z sesji (RLS). Typ pliku sprawdza osłona uploadu po treści (tylko PDF), nie po nazwie.
// „Wygeneruj i przypnij” (co=generuj) tworzy etykietę z szablonu rodzaju dla tego jednego produktu z podaną datą
// (lib/produkty/pliki-druku-szablon.ts); wynik przypina się jak wgrany plik, poprzedni idzie do archiwum.
import { revalidatePath } from 'next/cache'
import { PLIK_DRUKU_POLICY, readUpload } from '@/lib/files/upload-guard'
import { requirePermission } from '@/lib/panel/kontekst'
import { archiwizuj, dodajPlik } from '@/lib/produkty/pliki-druku'
import { generujZSzablonu, type PoprzedniPlik } from '@/lib/produkty/pliki-druku-szablon'

/** S1 przeglądu r1: co dalej się drukuje, gdy nowa etykieta nie powstała. */
function dalejDrukuje(p: PoprzedniPlik): string {
  if (!p) return ''
  if (p.data) return ` Dalej drukuje się POPRZEDNI plik z datą ${p.data}.`
  return p.wgranyRecznie ? ' Dalej drukuje się POPRZEDNI plik wgrany ręcznie (bez daty).' : ' Dalej drukuje się POPRZEDNI plik bez daty.'
}

/** Stan sekcji: komunikat po akcji, bez parametrów w adresie (jak „Pliki dla klienta”). */
export interface StanPlikowDruku {
  ok: boolean
  komunikat: string | null
}

const ID_PRODUKTU = /^[a-z0-9]{1,40}$/i
const ID_RODZAJU = /^[a-z0-9]{1,40}$/i
const ID_PLIKU = /^[0-9a-f-]{36}$/i

type Kontekst = Awaited<ReturnType<typeof requirePermission>>

async function wgraj(ctx: Kontekst, productId: string, form: FormData): Promise<StanPlikowDruku> {
  const kindId = String(form.get('rodzaj') ?? '')
  if (!ID_RODZAJU.test(kindId)) return { ok: false, komunikat: 'Wybierz rodzaj pliku z listy (ustawienia plików do druku).' }
  const plik = await readUpload(form.get('plik'), PLIK_DRUKU_POLICY, { fallbackName: 'plik' })
  if (!plik) return { ok: false, komunikat: 'Wybierz plik PDF do wgrania.' }
  if (!plik.ok) return { ok: false, komunikat: plik.message.slice(0, 300) }
  const r = await dodajPlik(ctx.db, { productId, kindId, fileName: plik.file.fileName, bytes: plik.file.content, actorId: ctx.user.id })
  if (!r.ok) return { ok: false, komunikat: r.message.slice(0, 300) }
  return {
    ok: true,
    komunikat: r.zarchiwizowany
      ? `Plik „${r.plik.fileName}” podmieniony (rodzaj „${r.plik.kind.name}”). Poprzedni jest w archiwum.`
      : `Plik „${r.plik.fileName}” dodany (rodzaj „${r.plik.kind.name}”).`,
  }
}

async function generuj(ctx: Kontekst, productId: string, form: FormData): Promise<StanPlikowDruku> {
  const kindId = String(form.get('rodzaj') ?? '')
  if (!ID_RODZAJU.test(kindId)) return { ok: false, komunikat: 'Wybierz rodzaj pliku z listy (ustawienia plików do druku).' }
  const r = await generujZSzablonu(ctx.db, {
    kindId,
    zakres: { productIds: [productId] },
    data: String(form.get('data') ?? ''),
    partia: form.has('partia') ? String(form.get('partia')) : null,
    actorId: ctx.user.id,
  })
  if (!r.ok) return { ok: false, komunikat: r.message.slice(0, 300) }
  const w = r.wyniki[0]
  if (!w) return { ok: false, komunikat: 'Nie udało się wygenerować etykiety.' }
  if (w.status === 'blad') return { ok: false, komunikat: `${w.message.slice(0, 300)}${dalejDrukuje(w.poprzedniPlik)}` }
  if (w.status === 'pominieto') return { ok: false, komunikat: `${`Nie wygenerowano: ${w.powod}.`.replace(/\.\.$/, '.')}${dalejDrukuje(w.poprzedniPlik)}` }
  const archiwum = w.zarchiwizowany ? ' Poprzedni plik jest w archiwum.' : ''
  const miesiac = /^\d{2}\.\d{4}$/.test(r.data)
  const blisko = !r.ostrzezenie ? '' : miesiac ? ' Uwaga: data na etykiecie to bieżący albo następny miesiąc.' : ' Uwaga: do daty na etykiecie zostało mniej niż 30 dni.'
  // S4/S5: mała czcionka i słowo podzielone po literach nie blokują, ale idą do komunikatu
  const uwagi = w.ostrzezenia.length ? ` Uwaga: ${w.ostrzezenia.join(' ')}` : ''
  return { ok: true, komunikat: `Etykieta z datą ${r.data}${r.partia ? ` (partia ${r.partia})` : ''} wygenerowana i przypięta do produktu.${archiwum}${blisko}${uwagi}` }
}

/** `co` = wgraj (pola: produkt, rodzaj, plik) | usun (pola: produkt, plik-id) | generuj (pola: produkt, rodzaj, data, partia). */
export async function akcjaPlikowDruku(_prev: StanPlikowDruku, form: FormData): Promise<StanPlikowDruku> {
  const ctx = await requirePermission('produkty.dodawanie')
  const productId = String(form.get('produkt') ?? '')
  if (!ID_PRODUKTU.test(productId)) return { ok: false, komunikat: 'Nie ma takiego produktu.' }
  const co = String(form.get('co') ?? '')
  let stan: StanPlikowDruku
  if (co === 'wgraj') stan = await wgraj(ctx, productId, form)
  else if (co === 'generuj') stan = await generuj(ctx, productId, form)
  else if (co === 'usun') {
    const fileId = String(form.get('plik-id') ?? '')
    // plik spoza tego produktu (np. podmieniony identyfikator) traktujemy jak brak
    const jest = ID_PLIKU.test(fileId) && !!(await ctx.db.productPrintFile.findFirst({ where: { id: fileId, productId, active: true }, select: { id: true } }))
    stan = jest && (await archiwizuj(ctx.db, fileId, ctx.user.id))
      ? { ok: true, komunikat: 'Plik usunięty z produktu: nie będzie się drukować (kopia zostaje w archiwum).' }
      : { ok: false, komunikat: 'Tego pliku już nie ma w produkcie (odśwież stronę).' }
  } else return { ok: false, komunikat: 'Nieznana akcja.' }
  if (stan.ok) revalidatePath(`/produkty/${productId}`)
  return stan
}
