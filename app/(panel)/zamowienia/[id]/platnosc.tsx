// Sekcja „Płatność” karty zamówienia (jedyne miejsce płatności na karcie): stan, sposób
// płatności słowami, „Zapłacono X z Y” jak w BL, różnica („Do dopłaty” albo „Do zwrotu”), termin zwolnienia towaru,
// przypomnienie, wpisy płatności i akcje (tylko konto w PRACA). Bez połączenia z bankiem; wpłaty przez „Link do płatności”
// (PayU, A-572) zapisują się same z powiadomienia operatora.
// „Zwrot różnicy” po opłaceniu w sklepie przy dopłacie z karty: ostrzeżenie i pole „Sprawdziłem wyciąg”.
// „Oznacz jako opłacone” przy bramce online nieudanej albo niepotwierdzonej w sklepie: formularz wpłaty
// z ostrzeżeniem i polem „Sprawdziłem wpłatę…” zamiast jednego kliknięcia (lib/karta/bramka-online.ts).
// akcje płatności są zawsze widoczne, gdy pasują do stanu zamówienia; konto poza trybem PRACA albo osoba bez
// uprawnienia widzi je nieaktywne z jednym powodem pod grupą (bramki serwera w akcje-platnosc.ts bez zmian).
// nagłówek sekcji w pasku (app/ui/sekcja.tsx); sposób płatności słowem jest w karcie „Szczegóły zamówienia”.
// Zmiana płatności (lib/karta/pobranie.ts): „Zmień na pobranie” albo „Zmień na nieopłacone”, zawsze widoczna, nieaktywna
// z powodem, gdy nie pasuje do zamówienia. Pobranie bez zapisanej wpłaty to „Do zapłaty przy odbiorze”, nie „Zapłacono”.
// „Link do płatności” (A-572): przycisk przy włączonym module PayU firmy, ukryty dla Allegro, anulowanych i walut innych
// niż PLN (lib/karta/link-platnosci-widok.ts; przy pobraniu tylko „Ponowna wysyłka”); bez uprawnienia albo w podglądzie
// nieaktywny z powodem jak inne akcje sekcji. Ponowna wysyłka (cz. 2c): wiersz z zamówieniem ponownej wysyłki i jego linkiem
// („Kopiuj”, „Wyślij mailem” na karcie tamtego zamówienia), a na karcie nowego zamówienia odnośnik do zamówienia źródłowego. Aktywny link: kwota, tytuł, daty, otwarcia, „Kopiuj”, „Wyślij mailem” (formularz „Napisz do klienta”),
// „Anuluj link” i ostrzeżenie, gdy kwota linku różni się od kwoty do zapłaty. Wcześniejsze linki zwinięte.
import { Baner, klasyPrzycisku, Odznaka, PoleTekstowe, Przycisk, PrzyciskPotwierdz, Sekcja, Wybor, StanPlatnosci } from '@/app/ui'
import type { DaneKarty } from '@/lib/karta/dane'
import type { PonownaWysylkaNaKarcie } from '@/lib/karta/link-platnosci-widok'
import type { LinkNaKarcie } from '@/lib/platnosci-online/link'
import { POWODY_ZMIANY_PLATNOSCI } from '@/lib/karta/pobranie'
import { bramkaOnline, ostrzezenieBramki, POLE_POTWIERDZENIA_BRAMKI } from '@/lib/karta/bramka-online'
import { anulowaneZaBrakWplaty, METODY_PLATNOSCI, opisPrzywrocenia, OSTRZEZENIE_NADPLATY, POWOD_POBRANIA_PRZY_PRZYWROCENIU, RODZAJ_LABEL, STATUS_W_SKLEPIE, wpisyPokrywajace } from '@/lib/karta/platnosci'
import { jednostkaWaluty, money, when } from '@/lib/panel/format'
import { toWarsaw } from '@/lib/rdzen/kalendarz'
import { anulujLinkPlatnosciKarta, oznaczOplaconeKarta, zapiszDoplateKarta, zmienPlatnoscKarta, zwrotRoznicyKarta } from './akcje-platnosc'
import { KopiujAdresLinku, LinkPlatnosciPrzycisk } from './link-platnosci'
import { NapiszPrzycisk } from './napisz-przycisk'

const ZMIANA = {
  NA_POBRANIE: {
    etykieta: 'Zmień na pobranie',
    potwierdz: 'Zmienić płatność na pobranie? Kurier pobierze od klienta kwotę zamówienia, zamówienie przejdzie do realizacji, a przypomnienie o płatności i termin anulowania znikną. W sklepie płatność zostaje bez zmian.',
    przycisk: 'Tak, zmień na pobranie',
  },
  NA_NIEOPLACONE: {
    etykieta: 'Zmień na nieopłacone (przelew)',
    potwierdz: 'Zmienić pobranie na nieopłacone? Zamówienie wróci do „Nowe” i poczeka na wpłatę; przypomnienie o płatności i termin anulowania liczą się od teraz. W sklepie płatność zostaje bez zmian.',
    przycisk: 'Tak, zmień na nieopłacone',
  },
} as const

/** Zmiana płatności z potwierdzeniem (rozwijane jak formularz wpłaty). */
function ZmianaPlatnosci({ orderId, kierunek }: { orderId: string; kierunek: keyof typeof ZMIANA }) {
  const t = ZMIANA[kierunek]
  return (
    <details className="kz-dodaj">
      <summary className="btn">{t.etykieta}</summary>
      <form action={zmienPlatnoscKarta} className="kz-zmien-pola">
        <input type="hidden" name="zamowienie" value={orderId} />
        <input type="hidden" name="kierunek" value={kierunek} />
        <p className="small kz-bez-marginesu">{t.potwierdz}</p>
        <div>
          <Przycisk type="submit" wariant="glowny">
            {t.przycisk}
          </Przycisk>
        </div>
      </form>
    </details>
  )
}

/** Tekst ostrzeżenia z kwotą z serwera (`ostrzezenieNadplatyGr`): której części „Do zwrotu” dotyczy potwierdzenie. */
function ostrzezenieNadplaty(podejrzaneGr: number, zwrotMaxGr: number, waluta?: string): string {
  const wolne = zwrotMaxGr - podejrzaneGr
  const ile = `Dotyczy ${money(podejrzaneGr / 100, waluta)} z kwoty „Do zwrotu”.`
  return `${OSTRZEZENIE_NADPLATY} ${ile}${wolne > 0 ? ` Zwrot do ${money(wolne / 100, waluta)} zapiszesz bez zaznaczania.` : ''}`
}

function FormularzWplaty({ orderId, akcja, etykieta, kwota, potwierdz, ostrzezenie, klucz, waluta }: { orderId: string; akcja: (f: FormData) => Promise<void>; etykieta: string; kwota: number; potwierdz?: string; ostrzezenie?: string; klucz: string; waluta?: string }) {
  const dzis = toWarsaw(new Date()).day
  return (
    <details className="kz-dodaj">
      <summary className="btn">{etykieta}</summary>
      <form action={akcja} className="kz-zmien-pola">
        <input type="hidden" name="zamowienie" value={orderId} />
        <PoleTekstowe id={`${klucz}-kwota`} etykieta={`Kwota (${jednostkaWaluty(waluta)})`} name="kwota" inputMode="decimal" required defaultValue={kwota > 0 ? (kwota / 100).toFixed(2).replace('.', ',') : ''} pattern="[0-9]+([,.][0-9]{1,2})?" />
        <PoleTekstowe id={`${klucz}-data`} etykieta="Data" name="data" type="date" defaultValue={dzis} max={dzis} />
        <Wybor id={`${klucz}-metoda`} etykieta="Metoda" name="metoda" defaultValue="przelew" opcje={METODY_PLATNOSCI.map((m) => ({ wartosc: m, etykieta: m }))} />
        {potwierdz && <p className="small kz-bez-marginesu">{potwierdz}</p>}
        {ostrzezenie && (
          <div role="alert" className="banner amber">
            <div>
              <p className="kz-bez-marginesu">
                <b>{ostrzezenie}</b>
              </p>
              <label>
                <input type="checkbox" name="potwierdzenie" value="tak" /> Sprawdziłem wyciąg: klient naprawdę zapłacił dwa razy
              </label>
            </div>
          </div>
        )}
        <div>
          <Przycisk type="submit" wariant="glowny">
            {potwierdz ? `Tak, ${etykieta.toLowerCase()}` : 'Zapisz'}
          </Przycisk>
        </div>
      </form>
    </details>
  )
}

/**
 * „Oznacz jako opłacone” przy bramce online w sklepie: zamiast jednego kliknięcia formularz wpłaty jak
 * „Zwrot różnicy” (kwota, data, metoda) z ostrzeżeniem o stanie płatności w sklepie i obowiązkowym potwierdzeniem.
 * Zapis tworzy wpis „wpłata” w sekcji. Przelew tradycyjny i pobranie zostają przy zwykłym przycisku.
 */
function FormularzOplaceniaBramki({ orderId, etykieta, kwota, ostrzezenie, waluta }: { orderId: string; etykieta: string; kwota: number; ostrzezenie: string; waluta?: string }) {
  const dzis = toWarsaw(new Date()).day
  return (
    <details className="kz-dodaj">
      <summary className="btn">{etykieta}</summary>
      <form action={oznaczOplaconeKarta} className="kz-zmien-pola">
        <input type="hidden" name="zamowienie" value={orderId} />
        <div role="alert" className="banner amber">
          <div>
            <p className="kz-bez-marginesu">
              <b>{ostrzezenie}</b>
            </p>
          </div>
        </div>
        <PoleTekstowe id="ob-kwota" etykieta={`Kwota wpłaty (${jednostkaWaluty(waluta)})`} name="kwota" inputMode="decimal" required defaultValue={kwota > 0 ? (kwota / 100).toFixed(2).replace('.', ',') : ''} pattern="[0-9]+([,.][0-9]{1,2})?" />
        <PoleTekstowe id="ob-data" etykieta="Data wpłaty" name="data" type="date" defaultValue={dzis} max={dzis} />
        <Wybor id="ob-metoda" etykieta="Metoda" name="metoda" defaultValue="przelew" opcje={METODY_PLATNOSCI.map((m) => ({ wartosc: m, etykieta: m }))} />
        <label>
          <input type="checkbox" name="potwierdzenie" value="tak" required /> {POLE_POTWIERDZENIA_BRAMKI}
        </label>
        <div>
          <Przycisk type="submit" wariant="glowny">
            Zapisz wpłatę i oznacz jako opłacone
          </Przycisk>
        </div>
      </form>
    </details>
  )
}

const BEZ_OPLACONE = 'Nie masz uprawnienia „Ręczne «Oznacz jako opłacone»” (Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia).'
const BEZ_ZWROTOW = 'Nie masz uprawnienia „Zwroty pieniędzy” (Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia).'

/** Nieaktywny przycisk akcji płatności (konto w podglądzie albo brak uprawnienia); powód pod grupą, w tytule i dla czytnika. */
function Nieaktywny({ etykieta, powod }: { etykieta: string; powod: string }) {
  return (
    <Przycisk powodWylaczenia={powod} aria-describedby="plat-powod">
      {etykieta}
    </Przycisk>
  )
}

const POWOD_LINKU: Record<LinkNaKarcie['powod'], string> = { DOPLATA: 'dopłata', CALOSC: 'cała kwota', WYSYLKA: 'ponowna wysyłka' }

/** Stan linku słowem (historia): aktywny po terminie to „po terminie”, zanim worker zmieni status. */
function stanLinku(l: LinkNaKarcie, now: Date): { tekst: string; ton: 'sukces' | 'neutralny' | 'info' } {
  if (l.status === 'OPLACONY') return { tekst: 'opłacony', ton: 'sukces' }
  if (l.status === 'ANULOWANY') return { tekst: 'anulowany', ton: 'neutralny' }
  if (l.status === 'WYGASL' || l.expiresAt <= now) return { tekst: 'po terminie', ton: 'neutralny' }
  return { tekst: 'aktywny', ton: 'info' }
}

/** Aktywny link zamówienia w sekcji „Płatność”. */
function AktywnyLink({ d, l, napisz, powod }: { d: DaneKarty; l: LinkNaKarcie; napisz?: { cel: string; powod: string | null }; powod: string | null }) {
  const now = new Date()
  const roznicaGr = d.platnosc.roznicaGr
  const inna = l.kwotaGr !== roznicaGr
  return (
    <div className="kz-link-platnosci kz-odstep-gora" aria-label="Aktywny link do płatności">
      <p className="kz-bez-marginesu">
        <b>Link do płatności</b> <Odznaka ton="info">aktywny</Odznaka>
      </p>
      <dl className="dl">
        <dt>Kwota</dt>
        <dd className="num">{money(l.kwotaGr / 100, l.waluta)}</dd>
        <dt>Tytuł</dt>
        <dd>{l.tytul}</dd>
        <dt>Utworzony</dt>
        <dd>{when(l.createdAt, now)}</dd>
        <dt>Ważny do</dt>
        <dd>{when(l.expiresAt, now)}</dd>
        <dt>Klient otwierał</dt>
        <dd>{l.openedAt ? `tak, ostatnio ${when(l.lastOpenedAt ?? l.openedAt, now)}` : 'jeszcze nie'}</dd>
      </dl>
      {inna && (
        <Baner ton="ostrzezenie" rola="status">
          Kwota linku inna niż do dopłaty ({roznicaGr > 0 ? `teraz ${money(roznicaGr / 100, d.waluta)}` : 'teraz nie ma nic do dopłaty'}). Jeśli klient ma zapłacić inną kwotę, utwórz nowy link: stary przestanie działać.
        </Baner>
      )}
      {l.adres ? (
        <KopiujAdresLinku adres={l.adres} id="link-platnosci-aktywny" />
      ) : (
        <p className="muted small kz-bez-marginesu">Adresu nie da się pokazać ponownie (serwer bez klucza szyfrowania albo adresu publicznego). Jeśli klient go nie ma, utwórz nowy link.</p>
      )}
      <div className="kz-poz-akcje">
        {napisz && <NapiszPrzycisk cel={napisz.cel} powod={napisz.powod} etykieta="Wyślij mailem" />}
        {powod ? (
          <Nieaktywny etykieta="Anuluj link" powod={powod} />
        ) : (
          <form action={anulujLinkPlatnosciKarta}>
            <input type="hidden" name="zamowienie" value={d.o.id} />
            <PrzyciskPotwierdz tytul="Anulować link do płatności?" pytanie="Klient, który otworzy link, zobaczy „Link nieaktualny”. Wpłata rozpoczęta wcześniej w PayU i tak się zapisze." tak="Tak, anuluj link">
              Anuluj link
            </PrzyciskPotwierdz>
          </form>
        )}
      </div>
    </div>
  )
}

/** Zamówienie ponownej wysyłki założone z tej karty: numer z odnośnikiem, link i jego stan, „Kopiuj” i „Wyślij mailem”. */
function PonownaWysylka({ p, cel }: { p: PonownaWysylkaNaKarcie; cel: string | null }) {
  const now = new Date()
  const s = p.link ? stanLinku(p.link, now) : null
  // zamówienie ponownej wysyłki anulowane (ręcznie albo za brak wpłaty): link nie działa i nie wróci po przywróceniu
  if (p.status === 'ANULOWANE')
    return (
      <div className="kz-link-platnosci kz-odstep-gora" aria-label={`Ponowna wysyłka: zamówienie ${p.numer}`}>
        <p className="kz-bez-marginesu">
          <b>Ponowna wysyłka:</b> zamówienie <a href={`/zamowienia/${p.id}`}>{p.numer}</a>{' '}
          <Odznaka ton="neutralny" rozmiar="sm">
            zamówienie anulowane
          </Odznaka>
        </p>
        <p className="muted small kz-bez-marginesu">Link do płatności nie działa. Gdy klient dalej chce paczkę, załóż nową ponowną wysyłkę: „Link do płatności” → „Ponowna wysyłka”.</p>
      </div>
    )
  return (
    <div className="kz-link-platnosci kz-odstep-gora" aria-label={`Ponowna wysyłka: zamówienie ${p.numer}`}>
      <p className="kz-bez-marginesu">
        <b>Ponowna wysyłka:</b> zamówienie <a href={`/zamowienia/${p.id}`}>{p.numer}</a>
        {p.link ? (
          <>
            , link na <span className="num">{money(p.link.kwotaGr / 100, p.link.waluta)}</span>{' '}
            <Odznaka ton={s!.ton} rozmiar="sm">
              {s!.tekst}
            </Odznaka>
          </>
        ) : (
          <>
            {' '}
            <Odznaka ton="ostrzezenie" rozmiar="sm">
              bez linku
            </Odznaka>
          </>
        )}
      </p>
      {p.link?.status === 'AKTYWNY' && p.link.adres ? <KopiujAdresLinku adres={p.link.adres} id={`link-ponowna-${p.id}`} /> : null}
      {!p.link && <p className="muted small kz-bez-marginesu">Link utworzysz na karcie tego zamówienia: „Link do płatności” → „Cała kwota”.</p>}
      {p.link && (p.link.status === 'WYGASL' || p.link.status === 'ANULOWANY') && p.paymentState !== 'PAID' && p.paymentState !== 'COD' && (
        <p className="muted small kz-bez-marginesu">Nowy link utworzysz na karcie tego zamówienia: „Link do płatności” → „Cała kwota”.</p>
      )}
      {p.link?.status === 'AKTYWNY' && cel && (
        <div className="kz-poz-akcje">
          <a className={klasyPrzycisku('drugorzedny')} href={`/zamowienia/${p.id}#${cel}`}>
            Wyślij mailem
          </a>
        </div>
      )}
    </div>
  )
}

/** Wcześniejsze linki zamówienia, zwinięte. */
function HistoriaLinkow({ linki, waluta }: { linki: LinkNaKarcie[]; waluta: string }) {
  const now = new Date()
  return (
    <details className="kz-odstep-gora kz-historia-linkow">
      <summary className="small">Wcześniejsze linki do płatności ({linki.length})</summary>
      <ul className="timeline">
        {linki.map((l) => {
          const s = stanLinku(l, now)
          return (
            <li key={l.id}>
              <span className="mono small muted">{when(l.createdAt, now)}</span> {money(l.kwotaGr / 100, l.waluta || waluta)} <span className="muted small">· {POWOD_LINKU[l.powod]}</span>{' '}
              <Odznaka ton={s.ton} rozmiar="sm">
                {s.tekst}
              </Odznaka>
            </li>
          )
        })}
      </ul>
    </details>
  )
}

const tryb0 = (d: DaneKarty): string | null => (d.praca ? null : (d.podglad?.powody.platnosc ?? d.cien ?? 'Konto sklepu jest w trybie „Tylko podgląd”.'))

export function Platnosc({ d, uprawnienia, napisz }: { d: DaneKarty; uprawnienia: ReadonlySet<string>; napisz?: { cel: string; powod: string | null } }) {
  const { o, platnosc: p } = d
  const now = new Date()
  const nieoplacone = o.paymentState === 'UNPAID' || o.paymentState === 'PARTIAL'
  const oplacone = p.zaplaconoGr >= p.zamowienieGr && p.zamowienieGr > 0
  // które akcje pasują do stanu zamówienia (bez trybu i uprawnień)
  // anulowane przez Kompletor za brak wpłaty w terminie: wpłata przywraca je do realizacji (lib/karta/platnosci.ts)
  const przywroc = nieoplacone && anulowaneZaBrakWplaty(o)
  const naOplacone = nieoplacone && (o.status !== 'ANULOWANE' || przywroc)
  const etykietaOplacone = przywroc ? 'Przywróć i oznacz jako opłacone' : 'Oznacz jako opłacone'
  // bramka online w sklepie nieudana albo niepotwierdzona: „opłacone” tylko z wpłatą i potwierdzeniem
  const stanBramki = bramkaOnline(o)
  // zapisane wpłaty/dopłaty pokrywają kwotę (np. PayU po anulowaniu, dopłaty z karty): bramka spełniona, bez formularza
  const pokryteGr = stanBramki ? wpisyPokrywajace(p, p.wpisy.map((w) => ({ kind: w.rodzaj }))) : 0
  const naDoplate = o.paymentState !== 'COD'
  const naZwrot = p.zwrotMaxGr > 0
  // anulowane z wpłatą klienta: wpłata jest do zwrotu, nie „do dopłaty”
  const wplataDoZwrotu = o.status === 'ANULOWANE' && p.zwrotWplaty && p.zaplaconoGr > 0
  // przy aktywnym „Przywróć i oznacz jako opłacone” ogólne „płatności anulowanego nie zmienisz” przeczyłoby przyciskowi:
  // powód zawężony do tego, czego naprawdę nie da się zrobić (pobranie); logika zmiany bez zmian
  const powodZmianyZPol = przywroc && p.zmiana.powod === POWODY_ZMIANY_PLATNOSCI.anulowane ? POWOD_POBRANIA_PRZY_PRZYWROCENIU : p.zmiana.powod
  const powodZmiany = tryb0(d) ?? (uprawnienia.has('zamowienia.oznacz_oplacone') ? null : BEZ_OPLACONE) ?? powodZmianyZPol
  const etykietaZmiany = ZMIANA[p.zmiana.kierunek].etykieta
  const doOdbioru = p.pobranie && p.zaplaconoGr === 0
  // powód nieaktywności (null = działa): tryb konta ma pierwszeństwo przed uprawnieniem
  const tryb = tryb0(d)
  const powodWplaty = tryb ?? (uprawnienia.has('zamowienia.oznacz_oplacone') ? null : BEZ_OPLACONE)
  // przywrócenie po wystawionej fakturze: sam przycisk przywrócenia nieaktywny (dopłata i reszta bez zmian)
  const powodOplacone = powodWplaty ?? (przywroc ? p.powodPrzywrocenia : null)
  const powodZwrotu = tryb ?? (uprawnienia.has('zwroty.pieniadze') ? null : BEZ_ZWROTOW)
  const lp = d.linkPlatnosci
  const naLink = lp.gotowy && lp.powodUkrycia === null
  const powody = [...new Set([naOplacone || naDoplate || naLink ? powodWplaty : null, naOplacone ? powodOplacone : null, naZwrot ? powodZwrotu : null, powodZmiany].filter((x): x is string => !!x))]
  return (
    <Sekcja id="platnosc" tytul="Płatność" akcje={<StanPlatnosci stan={o.paymentState} />}>
      {lp.zrodlo && (
        <Baner ton="info" rola="status">
          Ponowna wysyłka zamówienia <a href={`/zamowienia/${lp.zrodlo.orderId}`}>{lp.zrodlo.numer || 'źródłowego'}</a>. Zamówienie ma sam koszt wysyłki, bez towaru: po wpłacie pakujący nadaje ponownie zwróconą paczkę, a zamówienie dostaje własną fakturę i przesyłkę.
        </Baner>
      )}
      <dl className="dl">
        {doOdbioru ? (
          <>
            <dt>Do zapłaty przy odbiorze</dt>
            <dd className="num">{money(p.zamowienieGr / 100, d.waluta)}</dd>
          </>
        ) : (
          <>
            <dt>Zapłacono</dt>
            <dd className="num">
              <Odznaka ton={oplacone ? 'sukces' : 'neutralny'}>{money(p.zaplaconoGr / 100, d.waluta)}</Odznaka> z {money(p.zamowienieGr / 100, d.waluta)}
            </dd>
          </>
        )}
        {p.pokaz && (
          <>
            <dt>Różnica</dt>
            <dd className="num">
              {wplataDoZwrotu ? (
                <Odznaka ton="blad">Do zwrotu {money(p.zaplaconoGr / 100, d.waluta)}</Odznaka>
              ) : p.roznicaGr > 0 ? (
                <Odznaka ton="ostrzezenie">Do dopłaty {money(p.roznicaGr / 100, d.waluta)}</Odznaka>
              ) : p.roznicaGr < 0 ? (
                <Odznaka ton="blad">Do zwrotu {money(-p.roznicaGr / 100, d.waluta)}</Odznaka>
              ) : (
                <Odznaka ton="sukces">rozliczone</Odznaka>
              )}
            </dd>
          </>
        )}
        {o.stockReleaseAt && nieoplacone && (
          <>
            <dt>Towar wraca do sprzedaży</dt>
            <dd>
              {o.status === 'DO_WYJASNIENIA' && o.stockReleaseAt <= now ? 'po wyjaśnieniu' : when(o.stockReleaseAt, now)} (płatność online nieudana albo nieukończona)
            </dd>
          </>
        )}
        {o.stockReleasedAt && nieoplacone && (
          <>
            <dt>Towar zwolniony</dt>
            <dd>{when(o.stockReleasedAt, now)}: płatność online nieudana albo nieukończona, zamówienie czeka na płatność. Po wpłacie zarezerwujemy to, co będzie na stanie.</dd>
          </>
        )}
        {o.reservationDeadline && nieoplacone && (
          <>
            <dt>{o.stockReleaseAt || o.stockReleasedAt ? 'Anulowanie bez wpłaty' : 'Towar wraca na stan'}</dt>
            <dd>{when(o.reservationDeadline, now)}</dd>
          </>
        )}
        {o.remindAt && (
          <>
            <dt>Przypomnienie o płatności</dt>
            <dd>{o.reminderSentAt ? `wysłane ${when(o.reminderSentAt, now)}` : when(o.remindAt, now)}</dd>
          </>
        )}
      </dl>
      {p.wpisy.length > 0 && (
        <ul className="timeline kz-odstep-gora">
          {p.wpisy.map((w) => (
            <li key={w.id}>
              <span className="mono small muted">{when(w.kiedy, now)}</span> {RODZAJ_LABEL[w.rodzaj]} {money(w.kwota, d.waluta)}
              {w.metoda ? <span className="muted small"> · {w.metoda}</span> : null}
            </li>
          ))}
        </ul>
      )}
      {lp.aktywny && <AktywnyLink d={d} l={lp.aktywny} napisz={napisz} powod={powodWplaty} />}
      {lp.historia.length > 0 && <HistoriaLinkow linki={lp.historia} waluta={d.waluta} />}
      {lp.ponowne.map((pw) => (
        <PonownaWysylka key={pw.id} p={pw} cel={napisz?.cel ?? null} />
      ))}
      <div className="kz-poz-akcje kz-odstep-gora">
        {naLink && (powodWplaty ? <Nieaktywny etykieta="Link do płatności" powod={powodWplaty} /> : <LinkPlatnosciPrzycisk orderId={o.id} kwoty={lp.kwoty} numer={lp.numer} maAktywny={!!lp.aktywny} powodTylkoWysylka={lp.powodTylkoWysylka} powodBezWysylki={lp.powodBezWysylki} />)}
        {naOplacone &&
          (powodOplacone ? (
            <Nieaktywny etykieta={etykietaOplacone} powod={powodOplacone} />
          ) : pokryteGr > 0 ? (
            <form action={oznaczOplaconeKarta}>
              <input type="hidden" name="zamowienie" value={o.id} />
              <Przycisk type="submit">{etykietaOplacone}</Przycisk>
              <p className="muted small">Wpłaty zapisane na zamówieniu ({money(pokryteGr / 100, d.waluta)}) pokrywają jego kwotę: kolejnej wpłaty nie dopiszemy.</p>
            </form>
          ) : stanBramki ? (
            <FormularzOplaceniaBramki orderId={o.id} etykieta={etykietaOplacone} kwota={Math.max(0, p.roznicaGr)} ostrzezenie={ostrzezenieBramki(stanBramki, o.paymentMethod)} waluta={d.waluta} />
          ) : (
            <form action={oznaczOplaconeKarta}>
              <input type="hidden" name="zamowienie" value={o.id} />
              <Przycisk type="submit">{etykietaOplacone}</Przycisk>
            </form>
          ))}
        {naDoplate &&
          (powodWplaty ? <Nieaktywny etykieta="Zapisz dopłatę" powod={powodWplaty} /> : <FormularzWplaty klucz="dp" waluta={d.waluta} orderId={o.id} akcja={zapiszDoplateKarta} etykieta="Zapisz dopłatę" kwota={Math.max(0, p.roznicaGr)} />)}
        {naZwrot &&
          (powodZwrotu ? (
            <Nieaktywny etykieta={p.zwrotWplaty ? 'Zwrot wpłaty' : 'Zwrot różnicy'} powod={powodZwrotu} />
          ) : (
            <FormularzWplaty
              klucz="zr"
              waluta={d.waluta}
              orderId={o.id}
              akcja={zwrotRoznicyKarta}
              etykieta={p.zwrotWplaty ? 'Zwrot wpłaty' : 'Zwrot różnicy'}
              kwota={p.zwrotMaxGr}
              ostrzezenie={p.ostrzezenieNadplatyGr > 0 ? ostrzezenieNadplaty(p.ostrzezenieNadplatyGr, p.zwrotMaxGr, d.waluta) : undefined}
              potwierdz={`Zapisać ${p.zwrotWplaty ? 'zwrot wpłaty klienta' : 'zwrot różnicy'}? Przelew zrobisz w banku: Kompletor zapisuje zwrot i dokłada go do eksportu przelewów.`}
            />
          ))}
        {powodZmiany ? <Nieaktywny etykieta={etykietaZmiany} powod={powodZmiany} /> : <ZmianaPlatnosci orderId={o.id} kierunek={p.zmiana.kierunek} />}
      </div>
      {przywroc && !p.powodPrzywrocenia && <p className="muted small kz-odstep-gora">{opisPrzywrocenia(p.otworzySklep)}</p>}
      {p.otwarcieSklepu && p.alertySklepu.length === 0 && <p className="small kz-odstep-gora">{STATUS_W_SKLEPIE[p.otwarcieSklepu]}</p>}
      {p.alertySklepu.length > 0 && (
        <div className="kz-odstep-gora">
          <Baner ton="ostrzezenie" tytul="Zmień status w sklepie">
            {p.alertySklepu.map((a) => (
              <p key={a.id}>{a.message}</p>
            ))}
          </Baner>
        </div>
      )}
      {powody.length > 0 && (
        <div id="plat-powod">
          {powody.map((t) => (
            <p key={t} className="ui-akcja-powod kz-odstep-gora">
              {t}
            </p>
          ))}
        </div>
      )}
      {d.praca && (
        <p className="muted small kz-odstep-gora">
          {lp.gotowy
            ? 'Wpłata przez link do płatności (PayU) zapisze się sama. Pozostałe wpisy to zapis tylko w Kompletorze: karta nie łączy się z bankiem.'
            : 'Zapis tylko w Kompletorze: karta nie łączy się z bankiem. Linki do płatności PayU włączysz w Ustawienia → Integracje i agenci AI → Integracje → Płatności online.'}
        </p>
      )}
    </Sekcja>
  )
}
