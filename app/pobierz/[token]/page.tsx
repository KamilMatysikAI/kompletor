// Strona linku do pobrania treści cyfrowej z maila do klienta (publiczna, bez konta i sesji; nagłówki no-referrer,
// noindex i no-store z proxy.ts). Wejście GET niczego nie zmienia i nie zjada pobrań: licznik rośnie dopiero przy
// pobraniu pliku (trasa /api/pobierz/[token]/[assetId]). Każdy powód niedziałania linku (zły, wygasły, unieważniony,
// wyczerpany) daje ten sam komunikat, bez nazwy sklepu: strona nie zdradza, czy token istniał. Wygląd jak /nowe-haslo.
import { headers } from 'next/headers'
import { Baner, klasyPrzycisku } from '@/app/ui'
import { clientIp } from '@/lib/auth/limiter'
import { ipZablokowane, MSG_LINK_NIE_DZIALA, sprawdzToken, zapiszNieudane, type WynikSprawdzenia } from '@/lib/cyfrowe/pobranie'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Pobieranie', robots: { index: false, follow: false } }

type Props = { params: Promise<{ token: string }> }

const data = (d: Date) => d.toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })

function rozmiar(b: number | null): string | null {
  if (b === null) return null
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024)).toLocaleString('pl-PL')} KB`
  return `${(b / 1024 / 1024).toLocaleString('pl-PL', { maximumFractionDigits: 1 })} MB`
}

const pobran = (n: number) => (n === 1 ? 'pobranie' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'pobrania' : 'pobrań')
// „Zostały 4 pobrania”, ale „Zostało 1 pobranie” i „Zostało 5 pobrań”
const zostalo = (n: number) => (pobran(n) === 'pobrania' ? 'Zostały' : 'Zostało')

export default async function Pobierz({ params }: Props) {
  const { token } = await params
  const ip = clientIp(await headers())
  let w: WynikSprawdzenia = { ok: false }
  if (!ipZablokowane(ip)) {
    try {
      w = await sprawdzToken(token)
    } catch {
      // baza nie odpowiada: ten sam komunikat (klient i tak nie zrobi nic innego niż napisać do sklepu); awaria to nie
      // nieudana próba, więc limitu adresu nie nabija
      w = { ok: false }
    }
    // limit prób liczy tylko tokeny, których nie ma w bazie (zgadywanie), nie wygasłe linki klientów
    if (!w.ok && w.zgadywanie) zapiszNieudane(ip)
  }
  return (
    <main className="login">
      <div className="login-box">
        {w.ok ? (
          <>
            <div className="brand login-brand">
              <b>{w.sklep}</b>
            </div>
            <h1>Twoje pliki</h1>
            <p className="muted small">
              Link ważny do {data(w.expiresAt)}. {zostalo(w.pozostalo)} {w.pozostalo} {pobran(w.pozostalo)}: każde kliknięcie „Pobierz” to jedno pobranie.
            </p>
            <ul className="pobierz-lista">
              {w.pliki.map((p) => (
                <li key={p.id} className="pobierz-plik">
                  <span className="pobierz-nazwa">
                    {p.nazwa}
                    {rozmiar(p.rozmiar) && <span className="muted small"> · {rozmiar(p.rozmiar)}</span>}
                  </span>
                  <a className={klasyPrzycisku('glowny', 'lg', 'pobierz-przycisk')} href={`/api/pobierz/${encodeURIComponent(token)}/${encodeURIComponent(p.id)}`} rel="nofollow noreferrer">
                    {p.rodzaj === 'LINK' ? 'Otwórz' : 'Pobierz'}
                  </a>
                </li>
              ))}
            </ul>
            {w.kontakt && (
              <p className="muted small">
                Problem z plikiem? Napisz: <a href={`mailto:${w.kontakt}`}>{w.kontakt}</a>
              </p>
            )}
          </>
        ) : (
          <>
            <h1>Pobieranie</h1>
            <Baner ton="blad">{MSG_LINK_NIE_DZIALA}</Baner>
          </>
        )}
      </div>
    </main>
  )
}
