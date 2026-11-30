// Ustawienia → Poczta → Wiadomości do klienta: szablony wiadomości, które osoba wybiera na karcie zamówienia
// („Napisz do klienta”). Lista z kolejnością i włączeniem, edytor (nazwa, temat, treść ze zmiennymi), tabela zmiennych
// i podgląd z danymi fikcyjnymi. Kasowania nie ma: szablon się wyłącza. Tylko z uprawnieniem `ustawienia`.
import { Baner, Karta, NaglowekStrony, Odznaka, PoleTekstowe, PoleWielowierszowe, Przycisk, PrzyciskLink, Tabela } from '@/app/ui'
import { KONTEKST_PRZYKLADOWY } from '@/lib/maile/przyklady'
import { requirePermission } from '@/lib/panel/kontekst'
import { mailZTresci } from '@/lib/wiadomosci/kanaly'
import { WARTOSCI_PRZYKLADOWE } from '@/lib/wiadomosci/dane'
import { szablonyWiadomosci } from '@/lib/wiadomosci/szablony'
import { MAKS_NAZWY, MAKS_TEMATU, MAKS_TRESCI, wypelnijSzablon, ZMIENNE_WIADOMOSCI } from '@/lib/wiadomosci/zmienne'
import { ToastZAdresu } from '../../kanaly/toast-z-adresu'
import { przesunSzablonWiadomosci, wlaczSzablonWiadomosci, zapiszSzablonWiadomosciAkcja } from './akcje'

export const metadata = { title: 'Wiadomości do klienta' }

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
const DT = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Warsaw' })
const PATH = '/ustawienia/poczta/wiadomosci'

export default async function WiadomosciDoKlienta({ searchParams }: Props) {
  const ctx = await requirePermission('ustawienia')
  const sp = await searchParams
  const szablony = await szablonyWiadomosci(ctx.db)
  const nowy = one(sp.nowy) === '1'
  const wybrany = nowy ? null : (szablony.find((s) => s.id === one(sp.id)) ?? szablony[0] ?? null)
  const blad = one(sp.blad)?.slice(0, 500)
  const sukces = one(sp.zapisano) === '1' ? 'Zapisano.' : null
  const pg = wybrany ? podglad(wybrany) : null
  return (
    <>
      <ToastZAdresu sukces={sukces} blad={blad} zostaw={wybrany ? { id: wybrany.id } : nowy ? { nowy: '1' } : {}} />
      <NaglowekStrony
        tytul="Wiadomości do klienta"
        podtytul="Szablony wiadomości, które biuro wysyła z karty zamówienia („Napisz do klienta”): wybór szablonu wstawia dane zamówienia, a treść da się poprawić przed wysyłką. Można też napisać własną treść bez szablonu. Wiadomość wychodzi pocztą firmy, odpowiedź klienta przychodzi na skrzynkę firmy."
        akcje={
          <>
            <PrzyciskLink href={`${PATH}?nowy=1#edytor`}>Dodaj szablon</PrzyciskLink>
            <PrzyciskLink href="/ustawienia/poczta" wariant="cichy">
              Poczta
            </PrzyciskLink>
          </>
        }
      />
      <div className="stack">
        <Karta tytul="Szablony" id="lista" opis="Kolejność jak na liście wyboru na karcie zamówienia. Wyłączony szablon znika z karty, wysłane wiadomości zostają w historii.">
          <Tabela
            id="wiadomosci-szablony"
            etykieta="Szablony wiadomości do klienta"
            kolumny={[
              { klucz: 'nazwa', etykieta: 'Nazwa' },
              { klucz: 'stan', etykieta: 'Na karcie' },
              { klucz: 'kolejnosc', etykieta: 'Kolejność' },
              { klucz: 'akcje', etykieta: 'Akcje' },
            ]}
            wiersze={szablony.map((s, i) => ({
              id: s.id,
              komorki: {
                nazwa: <a href={`${PATH}?id=${s.id}#edytor`}>{s.nazwa}</a>,
                stan: s.wlaczony ? <Odznaka ton="sukces">włączony</Odznaka> : <Odznaka>wyłączony</Odznaka>,
                kolejnosc: (
                  <span className="actions">
                    <form action={przesunSzablonWiadomosci}>
                      <input type="hidden" name="id" value={s.id} />
                      <input type="hidden" name="kierunek" value="gora" />
                      <Przycisk type="submit" rozmiar="sm" disabled={i === 0} aria-label={`Przesuń „${s.nazwa}” w górę`}>
                        ↑
                      </Przycisk>
                    </form>
                    <form action={przesunSzablonWiadomosci}>
                      <input type="hidden" name="id" value={s.id} />
                      <input type="hidden" name="kierunek" value="dol" />
                      <Przycisk type="submit" rozmiar="sm" disabled={i === szablony.length - 1} aria-label={`Przesuń „${s.nazwa}” w dół`}>
                        ↓
                      </Przycisk>
                    </form>
                  </span>
                ),
                akcje: (
                  <form action={wlaczSzablonWiadomosci}>
                    <input type="hidden" name="id" value={s.id} />
                    <input type="hidden" name="wlaczony" value={s.wlaczony ? 'nie' : 'tak'} />
                    <Przycisk type="submit" rozmiar="sm">
                      {s.wlaczony ? 'Wyłącz' : 'Włącz'}
                    </Przycisk>
                  </form>
                ),
              },
            }))}
          />
        </Karta>

        <form action={zapiszSzablonWiadomosciAkcja} className="stack" aria-label={wybrany ? `Szablon ${wybrany.nazwa}` : 'Nowy szablon'}>
          {wybrany && <input type="hidden" name="id" value={wybrany.id} />}
          <Karta
            tytul={wybrany ? wybrany.nazwa : 'Nowy szablon'}
            id="edytor"
            opis={wybrany ? `${wybrany.wlaczony ? 'Włączony' : 'Wyłączony'} · zmieniony ${DT.format(wybrany.zmienionyKiedy)}${wybrany.key ? ' · szablon startowy' : ''}` : 'Uzupełnij nazwę, temat i treść.'}
            stopka={
              <Przycisk wariant="glowny" type="submit">
                Zapisz szablon
              </Przycisk>
            }
          >
            <PoleTekstowe id="w-nazwa" name="nazwa" etykieta="Nazwa (widać ją na karcie i w historii zamówienia)" defaultValue={wybrany?.nazwa ?? ''} maxLength={MAKS_NAZWY} required />
            <PoleTekstowe id="w-temat" name="temat" etykieta="Temat" pomoc="Bez danych osobowych: temat widać w historii zamówienia." defaultValue={wybrany?.temat ?? ''} maxLength={MAKS_TEMATU} required />
            <PoleWielowierszowe id="w-tresc" name="tresc" etykieta="Treść" pomoc="Pusta linia zaczyna nowy akapit. Nazwę sklepu w podpisie wstaw zmienną {{nazwaSklepu}}." rows={12} defaultValue={wybrany?.tresc ?? ''} maxLength={MAKS_TRESCI} required />
          </Karta>
        </form>

        <Karta tytul="Zmienne" id="zmienne" opis={`Wstawiasz je w podwójnych nawiasach, np. {{numerZamowienia}}. Tekst tylko wtedy, gdy wartość jest: {{#nazwa}}…{{/nazwa}}; gdy jej brak: {{^nazwa}}…{{/nazwa}}. Zmienna bez wartości w zamówieniu daje w treści „[uzupełnij: …]” i ostrzeżenie: wiadomość nie wyjdzie, dopóki osoba tego nie poprawi.`}>
          <Tabela
            id="wiadomosci-zmienne"
            etykieta="Zmienne wiadomości do klienta"
            kolumny={[
              { klucz: 'zmienna', etykieta: 'Zmienna' },
              { klucz: 'opis', etykieta: 'Co to' },
              { klucz: 'temat', etykieta: 'W temacie' },
            ]}
            wiersze={Object.entries(ZMIENNE_WIADOMOSCI).map(([n, o]) => ({ id: n, komorki: { zmienna: <span className="mono">{`{{${n}}}`}</span>, opis: o.opis, temat: o.osobowa || ('lista' in o && o.lista) ? 'nie' : 'tak' } }))}
          />
        </Karta>

        {wybrany && (
          <Karta tytul="Podgląd" id="podglad" opis="Dane fikcyjne (sklep „Żółwik”, klient Jan). Zapisana treść.">
            {pg?.ok ? (
              <>
                <p>
                  <b>Temat:</b> {pg.temat}
                </p>
                <iframe title={`Podgląd wiadomości ${wybrany.nazwa}`} sandbox="" srcDoc={pg.html} width="100%" height="560" />
              </>
            ) : (
              <Baner ton="ostrzezenie">Podgląd niedostępny: popraw treść szablonu.</Baner>
            )}
          </Karta>
        )}
      </div>
    </>
  )
}

function podglad(s: { temat: string; tresc: string }): { ok: true; temat: string; html: string } | { ok: false } {
  try {
    const w = wypelnijSzablon(s, WARTOSCI_PRZYKLADOWE)
    const m = mailZTresci({ temat: w.temat, tresc: w.tresc }, KONTEKST_PRZYKLADOWY)
    return { ok: true, temat: m.temat, html: m.html }
  } catch {
    return { ok: false }
  }
}
