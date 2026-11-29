'use client'
// pasek filtrów listy. Formularz GET (filtry w adresie), jedno pole wyszukiwania (Enter), filtry
// (`<select>`, pola) stosowane od razu po zmianie, bez przycisku „Pokaż”. Na ≤ 900 px pod wyszukiwarką zostaje jeden
// przycisk „Filtry (n)”, który rozwija resztę, żeby lista zaczynała się na pierwszym ekranie telefonu. Z
// `zwijane` tak samo na każdej szerokości (jak w BL: filtry pod przyciskiem, domyślnie zwinięte), stan zapamiętany
// w przeglądarce per lista. Z `naWierzchu` odwrotnie: pola filtrów widać od razu na każdej szerokości, bez przycisku
// (na telefonie zawijają się po dwa w rzędzie), a liczba ustawionych filtrów stoi przy „Wyczyść filtry”.
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'

export function PasekFiltrow({
  akcja,
  szukaj,
  aktywne = 0,
  wyczysc,
  children,
  zachowaj,
  zwijane = false,
  naWierzchu = false,
  tajne,
}: {
  /** ścieżka listy, np. '/zamowienia' */
  akcja: string
  /** pole wyszukiwania; `nazwa` = parametr adresu */
  szukaj?: { nazwa: string; wartosc?: string; etykieta: string; podpowiedz?: string }
  /** liczba aktywnych filtrów (bez wyszukiwania), do „Filtry (n)” */
  aktywne?: number
  /** adres bez filtrów; pokazuje „Wyczyść”, gdy cokolwiek jest ustawione */
  wyczysc?: string
  /** pola filtrów: `<select name>`, `<input name>`; zmiana od razu przeładowuje listę */
  children?: ReactNode
  /** parametry do zachowania przy wysłaniu (np. bieżąca zakładka), jako ukryte pola */
  zachowaj?: Record<string, string | undefined>
  /** filtry pod przyciskiem „Filtry (n)” także na szerokim ekranie (domyślnie zwinięte, stan w przeglądarce) */
  zwijane?: boolean
  /** filtry zawsze rozwinięte, bez przycisku „Filtry” (także na telefonie); wyklucza `zwijane` */
  naWierzchu?: boolean
  /**
   * pole z danymi osobowymi (np. nazwisko nabywcy): przy wysłaniu wartość idzie do akcji serwera, a w adresie strony
   * zostaje `parametr` z tokenem, który zwróci (null = pole pominięte). Bez JavaScriptu formularz wysyła pole jawnie,
   * a strona przekierowuje na adres z tokenem.
   */
  tajne?: { pole: string; parametr: string; zapieczetuj: (fraza: string) => Promise<string | null> }
}) {
  const router = useRouter()
  const ref = useRef<HTMLFormElement>(null)
  const [otwarteStan, setOtwarte] = useState(false)
  const otwarte = naWierzchu || otwarteStan
  const kluczStanu = `kompletor-filtry:${akcja}`
  useEffect(() => {
    if (!zwijane || naWierzchu) return
    try {
      if (localStorage.getItem(kluczStanu) === 'tak') setOtwarte(true)
    } catch {
      // bez localStorage: zostają zwinięte
    }
  }, [zwijane, naWierzchu, kluczStanu])
  const przelacz = () =>
    setOtwarte((o) => {
      if (zwijane) {
        try {
          localStorage.setItem(kluczStanu, o ? 'nie' : 'tak')
        } catch {
          // jw.
        }
      }
      return !o
    })
  const idPol = `${useId()}-pola` // dwa paski na jednym ekranie nie dzielą jednego id
  const wyslij = async (e?: FormEvent) => {
    e?.preventDefault()
    const f = ref.current
    if (!f) return
    const q = new URLSearchParams()
    const wpisy: [string, string][] = []
    new FormData(f).forEach((v, k) => {
      if (typeof v === 'string' && v.trim() !== '') wpisy.push([k, v.trim()])
    })
    for (const [k, v] of wpisy) {
      if (tajne && k === tajne.pole) {
        // fraza z danymi osobowymi idzie do serwera w treści żądania, a w adresie zostaje tylko token
        const token = await tajne.zapieczetuj(v)
        if (token) q.append(tajne.parametr, token)
      } else q.append(k, v)
    }
    const s = q.toString()
    router.push(s ? `${akcja}?${s}` : akcja) // strona wraca na 1 (parametru `strona` nie ma w formularzu)
  }
  const ustawione = aktywne > 0 || !!szukaj?.wartosc
  return (
    <form ref={ref} className="ui-filtry" data-zwijane={zwijane && !naWierzchu ? 'tak' : undefined} data-na-wierzchu={naWierzchu ? 'tak' : undefined} role="search" action={akcja} method="get" onSubmit={wyslij} onChange={(e) => {
        // wyszukiwarka czeka na Enter, reszta filtrów działa od razu
        if ((e.target as unknown as HTMLInputElement).type !== 'search') void wyslij()
      }}>
      {zachowaj && Object.entries(zachowaj).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      {szukaj && (
        <div className="ui-filtry-szukaj">
          <label className="sr" htmlFor={`f-${szukaj.nazwa}`}>
            {szukaj.etykieta}
          </label>
          <input id={`f-${szukaj.nazwa}`} className="input" type="search" name={szukaj.nazwa} defaultValue={szukaj.wartosc} placeholder={szukaj.podpowiedz ?? szukaj.etykieta} enterKeyHint="search" />
          <button className="btn" type="submit">
            Szukaj
          </button>
        </div>
      )}
      {children && !naWierzchu && (
        <button className="btn ui-filtry-przelacz" type="button" aria-expanded={otwarte} aria-controls={idPol} onClick={przelacz}>
          Filtry{aktywne > 0 ? ` (${aktywne})` : ''}
        </button>
      )}
      {children && (
        <div className="ui-filtry-pola" id={idPol} data-otwarte={otwarte ? 'tak' : 'nie'}>
          {children}
        </div>
      )}
      {wyczysc && ustawione && (
        <Link className="btn ghost small ui-filtry-wyczysc" href={wyczysc}>
          {/* sam pasek szukania (np. Pomoc) nie ma filtrów do wyczyszczenia */}
          {children ? `Wyczyść filtry${naWierzchu && aktywne > 0 ? ` (${aktywne})` : ''}` : 'Wyczyść'}
        </Link>
      )}
    </form>
  )
}
