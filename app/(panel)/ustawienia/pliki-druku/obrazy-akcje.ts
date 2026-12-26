'use server'
// Ustawienia → Wysyłka i druk → Pliki do druku: logo i tło etykiety kolorowej przy rodzaju z szablonu
// (lib/produkty/pliki-druku-obrazy.ts). Wgranie idzie trasą /api/wgraj/rodzaj-obraz (limit treści przed wczytaniem
// bajtów, potem osłona uploadu po treści: PNG albo JPG do 2 MB), „Odepnij” wprost tą akcją (mała treść). Formularz
// ekranu woła obie poza akcją formularza, więc niezapisane zmiany w innych polach zostają. Tylko z uprawnieniem
// `ustawienia`, klient bazy firmy z sesji (RLS): rodzaj innej firmy = „nie ma takiego rodzaju”.
import { readUpload } from '@/lib/files/upload-guard'
import { requirePermission } from '@/lib/panel/kontekst'
import { OBRAZ_RODZAJU_POLICY, usunObrazRodzaju, zapiszObrazRodzaju, type KtoryObraz } from '@/lib/produkty/pliki-druku-obrazy'

export interface StanObrazuRodzaju {
  ok: boolean
  komunikat: string | null
  rodzaj?: string
  ktory?: KtoryObraz
  /** po akcji: czy rodzaj ma ten plik przypięty */
  ma?: boolean
  /** skrót nowego pliku (zmienia adres miniatury) */
  wersja?: string | null
}

const ID_RODZAJU = /^[a-z0-9]{1,40}$/i
const NAZWA: Record<KtoryObraz, string> = { logo: 'Logo', tlo: 'Tło' }
const czyKtory = (v: unknown): v is KtoryObraz => v === 'logo' || v === 'tlo'

/** `co` = wgraj (pola: rodzaj, ktory = logo|tlo, plik) | odepnij (pola: rodzaj, ktory). */
export async function akcjaObrazuRodzaju(_prev: StanObrazuRodzaju, form: FormData): Promise<StanObrazuRodzaju> {
  const ctx = await requirePermission('ustawienia')
  const rodzaj = String(form.get('rodzaj') ?? '')
  const ktory = String(form.get('ktory') ?? '')
  if (!ID_RODZAJU.test(rodzaj)) return { ok: false, komunikat: 'Najpierw zapisz rodzaj, potem dodaj logo i tło.' }
  if (!czyKtory(ktory)) return { ok: false, komunikat: 'Wybierz logo albo tło.' }
  const co = String(form.get('co') ?? '')
  try {
    if (co === 'wgraj') {
      const plik = await readUpload(form.get('plik'), OBRAZ_RODZAJU_POLICY, { fallbackName: ktory })
      if (!plik) return { ok: false, komunikat: `${NAZWA[ktory]}: wybierz plik PNG albo JPG.`, rodzaj, ktory }
      if (!plik.ok) return { ok: false, komunikat: `${NAZWA[ktory]}: ${plik.message.slice(0, 300)}`, rodzaj, ktory }
      const r = await zapiszObrazRodzaju(ctx.db, { kindId: rodzaj, ktory, bytes: plik.file.content, actorId: ctx.user.id })
      if (!r.ok) return { ok: false, komunikat: r.message.slice(0, 300), rodzaj, ktory }
      return {
        ok: true,
        komunikat: `${NAZWA[ktory]} zapisane${r.zastapiony ? ' (poprzedni plik jest w archiwum)' : ''}. Etykiety tego rodzaju trzeba wygenerować od nowa.`,
        rodzaj,
        ktory,
        ma: true,
        wersja: r.skrot.slice(0, 16),
      }
    }
    if (co === 'odepnij') {
      const r = await usunObrazRodzaju(ctx.db, { kindId: rodzaj, ktory, actorId: ctx.user.id })
      if (!r.ok) return { ok: false, komunikat: r.message, rodzaj, ktory }
      return {
        ok: true,
        komunikat: r.odpiety ? `${NAZWA[ktory]} odpięte (plik zostaje w archiwum).` : `${NAZWA[ktory]}: rodzaj nie ma już tego pliku.`,
        rodzaj,
        ktory,
        ma: false,
        wersja: null,
      }
    }
  } catch {
    return { ok: false, komunikat: 'Nie udało się zapisać, spróbuj ponownie.', rodzaj, ktory }
  }
  return { ok: false, komunikat: 'Nieznana akcja.' }
}
