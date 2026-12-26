// Ustawienia → Wysyłka i druk → Pliki do druku: rodzaje plików PDF, które firma przypina do produktów (nazwa,
// domyślna liczba sztuk, drukarka, wymiar strony), jeden zapis całej listy. Pliki wgrywa się na karcie produktu,
// drukuje z karty produktu i z listy produktów. Tylko z uprawnieniem `ustawienia`.
import { NaglowekStrony, PrzyciskLink } from '@/app/ui'
import { requirePermission } from '@/lib/panel/kontekst'
import { brakiObrazowRodzajow } from '@/lib/produkty/pliki-druku-obrazy'
import { ustawieniaRodzajow } from '@/lib/produkty/pliki-druku-ustawienia'
import { FormularzRodzajow } from './formularz'

export const metadata = { title: 'Pliki do druku' }
export const dynamic = 'force-dynamic'

export default async function PlikiDoDruku() {
  const ctx = await requirePermission('ustawienia')
  const [{ rodzaje, drukarki }, { braki, nieSprawdzone }] = await Promise.all([ustawieniaRodzajow(ctx.db), brakiObrazowRodzajow(ctx.db)])
  return (
    <>
      <NaglowekStrony
        tytul="Pliki do druku"
        podtytul="Gotowe pliki PDF przy produktach (np. etykiety, instrukcje), drukowane w wybranej liczbie sztuk."
        akcje={
          <PrzyciskLink href="/ustawienia/druk" wariant="cichy">
            Druk
          </PrzyciskLink>
        }
      />
      <FormularzRodzajow rodzaje={rodzaje} drukarki={drukarki} braki={braki} nieSprawdzone={nieSprawdzone} />
    </>
  )
}
