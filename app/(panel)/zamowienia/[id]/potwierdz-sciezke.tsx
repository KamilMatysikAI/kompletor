// okno potwierdzenia „Zmień status” z całą ścieżką (np. ze „Zbierania” od razu „Do wysłania”). Pokazuje
// listę kroków, które się wykonają (lib/praca/status-sciezka.ts `podgladSciezki`, kroki z `planSciezki`), uwagi,
// które mogą zatrzymać ścieżkę w połowie, i wymaga zaznaczenia „Rozumiem”. Bez JavaScriptu (zwykły formularz).
// Pewna odmowa (braki przed spakowaniem, „Do wyjaśnienia”, nieopłacone, anulowanie w toku, konto poza trybem pracy)
// pokazuje sam powód i przycisk, od którego zacząć, bez formularza z „Wykonaj”.
// Widoczne tylko z oboma uprawnieniami, przy funkcji włączonej w firmie; serwer sprawdza wszystko jeszcze raz.
import { Baner, Karta, Przycisk, PrzyciskLink, PoleWielowierszowe } from '@/app/ui'
import { STATUS_LABEL } from '@/lib/panel/format'
import { requireSession } from '@/lib/panel/kontekst'
import { POWOD_MAX, POWOD_MIN } from '@/lib/praca/status-dowolny'
import { wczytajZamowienieEkranu } from '@/lib/praca/dane'
import { celeDoPrzodu, celZWartosci, kontoWPracy, podgladSciezki, UPRAWNIENIE_SCIEZKI } from '@/lib/praca/status-sciezka'
import { zmienStatusKarta } from './akcje-status'

export async function PotwierdzenieSciezki({ orderId, wartosc, powod }: { orderId: string; wartosc: string; powod: string }) {
  const ctx = await requireSession()
  if (!ctx.permissions.has(UPRAWNIENIE_SCIEZKI) || !ctx.permissions.has('zamowienia.status_dowolny')) return null
  const o = await ctx.db.order.findUnique({ where: { id: orderId }, select: { carrier: true } })
  if (!o) return null
  const c = await celZWartosci(ctx.db, wartosc, o.carrier)
  if (!c) return null
  const anuluj = (
    <PrzyciskLink href={`/zamowienia/${orderId}`} wariant="cichy">
      Anuluj
    </PrzyciskLink>
  )
  if ('blad' in c)
    return (
      <Baner ton="blad" rola="alert" akcja={anuluj}>
        {c.blad}
      </Baner>
    )
  if (!(await celeDoPrzodu(ctx.db)).includes(c.cel)) return null
  const zam = await wczytajZamowienieEkranu(ctx.db, orderId)
  if (!zam) return null
  if (!(await kontoWPracy(ctx.db, zam)))
    return (
      <Baner ton="blad" rola="alert" akcja={anuluj}>
        Zmiana statusu z całą ścieżką działa tylko dla kont w trybie PRACA na instancji z włączonymi ekranami trybu PRACA.
      </Baner>
    )
  const p = await podgladSciezki(ctx.db, orderId, c.cel)
  if (!p) return null
  const nazwaCelu = c.firmy?.name ?? STATUS_LABEL[c.cel]
  return (
    <Karta id="sciezka" className="kz-sciezka" tytul={`Zmiana statusu z całą ścieżką: „${STATUS_LABEL[p.z]}” → „${nazwaCelu}”`} opis="Kompletor wykona po kolei te same kroki co przy zwykłej pracy. Sprawdź listę, zanim potwierdzisz.">
      {p.odmowa ? (
        <Baner
          ton="blad"
          rola="alert"
          akcja={
            p.akcja ? (
              <PrzyciskLink href={`/zamowienia/${orderId}`} wariant="glowny">
                Przejdź do „{p.akcja.etykieta}”
              </PrzyciskLink>
            ) : (
              anuluj
            )
          }
        >
          Ścieżki nie da się wykonać: {p.odmowa}
          {p.akcja && <> Przycisk „{p.akcja.etykieta}” jest w nagłówku karty, w „Co dalej”.</>}
        </Baner>
      ) : (
        <form action={zmienStatusKarta} className="stack">
          <input type="hidden" name="zamowienie" value={orderId} />
          <input type="hidden" name="status" value={wartosc} />
          <input type="hidden" name="potwierdz" value="tak" />
          <ol className="kz-sciezka-kroki">
            {p.kroki.map((k, i) => (
              <li key={`${k.krok}-${i}`}>
                <b>{STATUS_LABEL[k.na]}</b>: {k.opis}
              </li>
            ))}
          </ol>
          {p.uwagi.map((u) => (
            <Baner key={u} ton="ostrzezenie">
              {u}
            </Baner>
          ))}
          <p className="small muted">Gdy któryś krok odmówi (brak towaru, błąd faktury, zamówienie do wyjaśnienia), zamówienie zostanie na ostatnim udanym kroku, a powód zobaczysz w historii. Wykonanych kroków nic nie cofa samo.</p>
          <PoleWielowierszowe id="sc-powod" etykieta="Powód (zostanie w historii zamówienia)" name="powod" required minLength={POWOD_MIN} maxLength={POWOD_MAX} rows={2} defaultValue={powod} />
          <label className="kz-sciezka-zgoda">
            <input type="checkbox" name="rozumiem" value="tak" required />
            <span>Rozumiem: te kroki wykonają się naprawdę.</span>
          </label>
          <div className="actions">
            {anuluj}
            <Przycisk type="submit" wariant="glowny">
              Wykonaj {p.kroki.length === 1 ? 'krok' : `${p.kroki.length} ${p.kroki.length <= 4 ? 'kroki' : 'kroków'}`}
            </Przycisk>
          </div>
        </form>
      )}
    </Karta>
  )
}
