// Ustawienia → Komunikacja i poczta → Produkty cyfrowe: włącznik wysyłki plików produktów bez stanu (e-book, materiały)
// po opłaceniu zamówienia, ważność linku do pobrania, limit pobrań i znak wodny na PDF-ach przy pobraniu
// (lib/cyfrowe/znak-wodny.ts). Tylko z uprawnieniem `ustawienia`.
// Pod formularzem warunki, bez których mail z linkiem nie wyjdzie (te same bramki co w lib/poczta/wysylka.ts): wysyłka
// maili na instalacji, poczta firmy włączona i konto sklepu w trybie aktywnym. Stan każdego warunku z bazy i env.
import Link from 'next/link'
import { Baner, Karta, NaglowekStrony, Odznaka, PasekZapisu, PoleLiczbowe, Przelacznik, ToastZAdresuZapisu } from '@/app/ui'
import { ustawieniaFirmy } from '@/lib/cyfrowe/dostarczenia'
import { LIMIT_POBRAN_ZAKRES, WAZNOSC_DNI_ZAKRES } from '@/lib/cyfrowe/ustawienia'
import { ZNAK_MAX_BAJTOW } from '@/lib/cyfrowe/znak-wodny'
import { requirePermission } from '@/lib/panel/kontekst'
import { wysylkaPocztyZEnv } from '@/lib/poczta/ustawienia'
import { zapiszProduktyCyfrowe } from './akcje'

export const metadata = { title: 'Produkty cyfrowe' }

const ZNAK_MAX_MB = Math.round(ZNAK_MAX_BAJTOW / 1024 / 1024)

const WYNIK = { '1': 'Zapisano.', 'bez-zmian': 'Nic się nie zmieniło.' }

function instancjaWysyla(): boolean {
  try {
    return wysylkaPocztyZEnv(process.env)
  } catch {
    return false
  }
}

export default async function ProduktyCyfrowe() {
  const ctx = await requirePermission('ustawienia')
  const [u, poczta, konta, zPlikami] = await Promise.all([
    ustawieniaFirmy(ctx.db),
    ctx.db.mailSettings.findFirst({ select: { enabled: true } }),
    ctx.db.channelConfig.findMany({ select: { channel: true, channelAccountId: true, name: true, statusMode: true }, orderBy: [{ channel: 'asc' }, { channelAccountId: 'asc' }] }),
    ctx.db.product.count({ where: { kind: 'DIGITAL', digitalAssets: { some: { active: true } } } }),
  ])
  const instancja = instancjaWysyla()
  const pocztaWlaczona = !!poczta?.enabled
  const aktywne = konta.filter((k) => k.statusMode === 'PRACA')
  return (
    <>
      <ToastZAdresuZapisu komunikaty={WYNIK} />
      <NaglowekStrony
        tytul="Produkty cyfrowe"
        podtytul="E-booki i inne pliki produktów bez stanu: po opłaceniu zamówienia Kompletor sam wysyła klientowi mail z linkiem do pobrania. Pliki dodajesz na karcie produktu, w sekcji „Pliki dla klienta”."
      />
      <div className="stack">
        <form action={zapiszProduktyCyfrowe} className="stack" aria-label="Produkty cyfrowe">
          <Karta tytul="Wysyłka plików" akcje={<Odznaka ton={u.wlaczone ? 'sukces' : 'neutralny'}>{u.wlaczone ? 'włączona' : 'wyłączona'}</Odznaka>}>
            <Przelacznik
              id="c-wlaczone"
              name="wlaczone"
              value="on"
              defaultChecked={u.wlaczone}
              etykieta="Wysyłaj klientom pliki po opłaceniu zamówienia"
              pomoc="Wyłączenie nie gasi linków już wysłanych: działają do swojego terminu. Link gaśnie sam, gdy zamówienie zostanie anulowane."
            />
            <div className="notif-grid">
              <PoleLiczbowe
                id="c-dni"
                name="waznoscDni"
                etykieta="Ważność linku"
                jednostka="dni"
                inputMode="numeric"
                min={WAZNOSC_DNI_ZAKRES.min}
                max={WAZNOSC_DNI_ZAKRES.max}
                step={1}
                required
                defaultValue={u.waznoscDni}
                pomoc={`Od chwili utworzenia linku, od ${WAZNOSC_DNI_ZAKRES.min} do ${WAZNOSC_DNI_ZAKRES.max} dni. Tyle też dodaje „Przedłuż” na karcie zamówienia.`}
              />
              <PoleLiczbowe
                id="c-limit"
                name="limitPobran"
                etykieta="Limit pobrań"
                jednostka="pobrań"
                inputMode="numeric"
                min={LIMIT_POBRAN_ZAKRES.min}
                max={LIMIT_POBRAN_ZAKRES.max}
                step={1}
                required
                defaultValue={u.limitPobran}
                pomoc={`Jeden plik = jedno pobranie, od ${LIMIT_POBRAN_ZAKRES.min} do ${LIMIT_POBRAN_ZAKRES.max}. „Wyślij ponownie” na karcie zamówienia liczy pobrania od zera.`}
              />
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              Linki idą do zamówień złożonych po włączeniu wysyłki i po dodaniu pliku do produktu; wcześniejszym zamówieniom wyślesz link ręcznie. Zmiana ważności i limitu dotyczy nowych linków; linki już wysłane zostają przy swoich wartościach.
            </p>
            <Przelacznik
              id="c-znak"
              name="znakWodny"
              value="on"
              defaultChecked={u.znakWodny}
              etykieta="Oznaczaj pliki PDF danymi kupującego"
              pomoc={`Przy pobraniu na dole każdej strony PDF-a pojawia się drobna stopka z adresem e-mail kupującego i numerem zamówienia; oryginał pliku się nie zmienia. Dotyczy tylko PDF-ów: EPUB, MOBI, ZIP i linki idą bez zmian. Pliku zaszyfrowanego, uszkodzonego albo bardzo dużego (ponad ${ZNAK_MAX_MB} MB albo bardzo złożony: wiele stron lub grafik) nie da się oznaczyć: klient dostaje wtedy oryginał, a biuro powiadomienie. Oznaczenie unieważnia podpis cyfrowy PDF-a, jeśli plik go ma.`}
            />
          </Karta>
          <PasekZapisu />
        </form>

        <Karta tytul="Kiedy mail z linkiem wychodzi" opis="Mail z linkiem idzie tą samą pocztą co inne maile do klientów. Wszystkie warunki muszą być spełnione; jeśli któregoś brakuje, link czeka, a karta zamówienia pokazuje powód. Gdy mail nie wyjdzie przez 7 dni (albo link powstał ponad dobę przed włączeniem poczty firmy), sam już nie wyjdzie: biuro dostaje alert „Plik niedostarczony”, a karta zamówienia przycisk „Wyślij ponownie”.">
          <ul className="plain">
            <li>
              <Odznaka ton={u.wlaczone ? 'sukces' : 'ostrzezenie'} rozmiar="sm">
                {u.wlaczone ? 'spełnione' : 'brak'}
              </Odznaka>{' '}
              Wysyłka plików włączona (wyżej).
            </li>
            <li>
              <Odznaka ton={instancja ? 'sukces' : 'ostrzezenie'} rozmiar="sm">
                {instancja ? 'spełnione' : 'brak'}
              </Odznaka>{' '}
              Wysyłka maili włączona na tej instalacji{instancja ? '.' : ': to ustawienie administratora instalacji.'}
            </li>
            <li>
              <Odznaka ton={pocztaWlaczona ? 'sukces' : 'ostrzezenie'} rozmiar="sm">
                {pocztaWlaczona ? 'poczta: włączona' : 'poczta: wyłączona'}
              </Odznaka>{' '}
              Poczta firmy w <Link href="/ustawienia/poczta">Ustawienia → Komunikacja i poczta → Poczta</Link>.
            </li>
            <li>
              <Odznaka ton={aktywne.length ? 'sukces' : 'ostrzezenie'} rozmiar="sm">
                {aktywne.length ? `aktywne konta: ${aktywne.length} z ${konta.length}` : 'brak aktywnych kont'}
              </Odznaka>{' '}
              Konto sklepu, z którego przyszło zamówienie, w trybie aktywnym (w <Link href="/ustawienia/kanaly">Kanały sprzedaży</Link>). Konto w trybie podglądu tylko pokazuje, co by wysłało.
              {konta.length > 0 && aktywne.length < konta.length && (
                <span className="muted small"> Tylko podgląd: {konta.filter((k) => k.statusMode !== 'PRACA').map((k) => k.name ?? k.channelAccountId).join(', ')}.</span>
              )}
            </li>
          </ul>
        </Karta>

        {u.wlaczone && zPlikami === 0 && (
          <Baner ton="info" rola="status">
            Żaden produkt nie ma jeszcze pliku dla klienta. Dodasz go na karcie produktu bez stanu (rodzaj „bez stanu (e-book, usługa)”), w sekcji „Pliki dla klienta”.
          </Baner>
        )}
        {zPlikami > 0 && (
          <p className="muted small" style={{ margin: 0 }}>
            Produkty z plikami dla klienta: <b>{zPlikami}</b>.
          </p>
        )}
      </div>
    </>
  )
}
