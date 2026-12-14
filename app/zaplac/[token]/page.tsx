// Strona linku do płatności z maila do klienta (publiczna, bez konta i sesji; nagłówki no-referrer, noindex i no-store
// z proxy.ts). Pokazuje sprzedawcę, numer zamówienia, tytuł i kwotę, bez danych osobowych klienta. „Zapłać przez PayU”
// to formularz POST na /api/zaplac/[token] (nowa próba u operatora i przekierowanie do bramki), bo GET z maila
// (podgląd linku w poczcie) nie może zakładać płatności. Link nieznany i link nieaktualny dają ten sam komunikat, ale
// przy istniejącym nieaktualnym linku strona pokazuje jeszcze nazwę sprzedawcy i adres kontaktowy, żeby klient wiedział,
// do kogo napisać po nowy link (inaczej niż /pobierz; token ma 256 bitów, więc to nie ułatwia zgadywania). Firma
// nieaktywna albo z zamkniętym kontem: jak link nieznany. Wygląd jak /pobierz i /nowe-haslo.
import { headers } from 'next/headers'
import { Baner, klasyPrzycisku } from '@/app/ui'
import { clientIp } from '@/lib/auth/limiter'
import { money } from '@/lib/panel/format'
import { ipZablokowane, MSG_BRAMKA_NIEDOSTEPNA, MSG_LINK_NIEAKTUALNY, MSG_ZA_DUZO_PROB, stronaLinku, zapiszNieudane, type WynikStrony } from '@/lib/platnosci-online/link'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Płatność', robots: { index: false, follow: false } }

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }

const data = (d: Date) => d.toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: 'numeric', month: 'long', year: 'numeric' })

const BLEDY: Record<string, string> = { bramka: MSG_BRAMKA_NIEDOSTEPNA, limit: MSG_ZA_DUZO_PROB, nieaktualny: MSG_LINK_NIEAKTUALNY }

export default async function Zaplac({ params, searchParams }: Props) {
  const { token } = await params
  const sp = await searchParams
  const blad = typeof sp['blad'] === 'string' ? BLEDY[sp['blad']] : undefined
  const powrot = sp['powrot'] === '1'
  const ip = clientIp(await headers())
  let w: WynikStrony = { ok: false }
  if (!ipZablokowane(ip)) {
    try {
      w = await stronaLinku(token)
    } catch {
      // baza nie odpowiada: ten sam komunikat; awaria to nie nieudana próba, więc limitu adresu nie nabija
      w = { ok: false }
    }
    // limit prób liczy tylko tokeny, których nie ma w bazie (zgadywanie), nie nieaktualne linki klientów
    if (!w.ok && w.zgadywanie) zapiszNieudane(ip)
  }
  if (!w.ok || w.stan === 'NIEAKTUALNY')
    return (
      <main className="login">
        <div className="login-box">
          {w.ok && w.sprzedawca && (
            <div className="brand login-brand">
              <b>{w.sprzedawca}</b>
            </div>
          )}
          <h1>Płatność</h1>
          <Baner ton="blad">{MSG_LINK_NIEAKTUALNY}</Baner>
          {w.ok && w.kontakt && (
            <p className="muted small zaplac-kontakt">
              Kontakt ze sklepem: <a href={`mailto:${w.kontakt}`}>{w.kontakt}</a>
            </p>
          )}
        </div>
      </main>
    )
  return (
    <main className="login">
      <div className="login-box">
        {w.sprzedawca && (
          <div className="brand login-brand">
            <b>{w.sprzedawca}</b>
          </div>
        )}
        <h1>{w.stan === 'OPLACONY' ? 'Dziękujemy, wpłata zapisana' : 'Płatność za zamówienie'}</h1>
        <dl className="zaplac-dane">
          {w.numer && (
            <>
              <dt>Zamówienie</dt>
              <dd>{w.numer}</dd>
            </>
          )}
          <dt>Tytuł</dt>
          <dd>{w.tytul}</dd>
          <dt>Kwota</dt>
          <dd className="zaplac-kwota">{money(w.kwotaGr / 100, w.waluta)}</dd>
        </dl>
        {w.stan === 'OPLACONY' ? (
          <p className="muted small">Sklep widzi już Twoją wpłatę. Nic więcej nie musisz robić.</p>
        ) : (
          <>
            {blad && <Baner ton="blad">{blad}</Baner>}
            {powrot && !blad && (
              <Baner ton="info" rola="status">
                Jeśli płatność się udała, potwierdzenie pojawi się tu za chwilę. Odśwież stronę za minutę.
              </Baner>
            )}
            <form method="post" action={`/api/zaplac/${encodeURIComponent(token)}`} className="login-form">
              <button type="submit" className={klasyPrzycisku('glowny', 'lg', 'login-submit')}>
                Zapłać przez PayU
              </button>
            </form>
            <p className="muted small zaplac-kontakt">Link ważny do {data(w.expiresAt)}. Płatność obsługuje PayU: karta, BLIK albo przelew online.</p>
          </>
        )}
        {w.kontakt && (
          <p className="muted small zaplac-kontakt">
            Pytania? Napisz: <a href={`mailto:${w.kontakt}`}>{w.kontakt}</a>
          </p>
        )}
      </div>
    </main>
  )
}
