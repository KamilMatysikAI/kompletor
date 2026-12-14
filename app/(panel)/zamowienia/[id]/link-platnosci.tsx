'use client'
// „Link do płatności” w sekcji „Płatność” karty (A-572): okno z trzema wyborami („Do dopłaty”, „Cała kwota”, „Ponowna
// wysyłka”), tytułem płatności i polem kosztu przy ponownej wysyłce. „Ponowna wysyłka” (cz. 2c) zakłada osobne zamówienie
// na koszt nadania zwróconej paczki i link na nim; klucz okna (losowy przy otwarciu) chroni przed drugim zamówieniem. Po utworzeniu okno pokazuje adres z „Kopiuj”, karta
// odświeża się z akcji serwera (revalidatePath). Kwotę „Do dopłaty” i „Cała kwota” liczy serwer; okno wysyła kwotę,
// którą osoba widziała, żeby serwer odmówił, gdy w międzyczasie się zmieniła. Wzór okna: app/ui/modal.tsx, pola jak
// reszta karty (app/ui), radia z klasami `ui-radio` jak WyborJednej (tu sterowane, bo tytuł zmienia się z wyborem).
import { useState, useTransition } from 'react'
import { Baner, Modal, PoleTekstowe, Przycisk, useToast } from '@/app/ui'
import { tytulDomyslny, type KwotyLinku, type WyborLinku, type WynikLinkuKarty } from '@/lib/karta/link-platnosci-widok'
import { utworzLinkPlatnosciKarta } from './akcje-platnosc'

const zl = (gr: number) => `${(gr / 100).toFixed(2).replace('.', ',')} zł`

/** Adres linku tylko do odczytu z przyciskiem „Kopiuj” (okno po utworzeniu i aktywny link w sekcji). */
export function KopiujAdresLinku({ adres, id }: { adres: string; id: string }) {
  const toast = useToast()
  return (
    <div className="kz-link-adres">
      <input id={id} aria-label="Adres linku do płatności" className="input mono" readOnly value={adres} onFocus={(e) => e.currentTarget.select()} />
      <Przycisk
        rozmiar="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(adres)
            toast.sukces('Skopiowano adres linku.')
          } catch {
            toast.blad('Przeglądarka nie pozwoliła skopiować. Zaznacz adres i skopiuj go ręcznie.')
          }
        }}
      >
        Kopiuj
      </Przycisk>
    </div>
  )
}

const nowyKlucz = () => globalThis.crypto.randomUUID().replace(/-/g, '')

export function LinkPlatnosciPrzycisk({
  orderId,
  kwoty,
  numer,
  maAktywny,
  powodTylkoWysylka = null,
  powodBezWysylki = null,
}: {
  orderId: string
  kwoty: KwotyLinku
  numer: string | null
  maAktywny: boolean
  /** Pobranie: „Do dopłaty” i „Cała kwota” nieaktywne z tym powodem. */
  powodTylkoWysylka?: string | null
  /** „Ponowna wysyłka” nieaktywna z tym powodem (paczka jeszcze nie wyszła, odbiór osobisty). */
  powodBezWysylki?: string | null
}) {
  const [otwarty, setOtwarty] = useState(false)
  const [klucz, setKlucz] = useState('')
  const [wybor, setWybor] = useState<WyborLinku>(kwoty.domyslny)
  const [tytul, setTytul] = useState(tytulDomyslny(kwoty.domyslny, numer))
  const [tytulZmieniony, setTytulZmieniony] = useState(false)
  const [koszt, setKoszt] = useState('')
  const [wynik, setWynik] = useState<WynikLinkuKarty | null>(null)
  const [pending, start] = useTransition()

  const otworz = () => {
    setWybor(kwoty.domyslny)
    setTytul(tytulDomyslny(kwoty.domyslny, numer))
    setTytulZmieniony(false)
    setKoszt('')
    setWynik(null)
    setKlucz(nowyKlucz())
    setOtwarty(true)
  }
  const wybierz = (w: WyborLinku) => {
    setWybor(w)
    if (!tytulZmieniony) setTytul(tytulDomyslny(w, numer))
  }
  const wyslij = (form: FormData) =>
    start(async () => {
      try {
        setWynik(await utworzLinkPlatnosciKarta(form))
      } catch {
        setWynik({ ok: false, blad: 'Nie udało się utworzyć linku. Odśwież kartę i spróbuj jeszcze raz.' })
      }
    })

  const opcje: { w: WyborLinku; etykieta: string; opis: string; nieaktywna: string | null }[] = [
    {
      w: 'DOPLATA',
      etykieta: kwoty.doplataGr > 0 ? `Do dopłaty: ${zl(kwoty.doplataGr)}` : 'Do dopłaty',
      opis: 'Różnica po domówieniu towaru albo zmianie kwoty opłaconego zamówienia.',
      nieaktywna: powodTylkoWysylka ?? (kwoty.doplataGr > 0 ? null : 'Zamówienie nie ma kwoty do dopłaty.'),
    },
    {
      w: 'CALOSC',
      etykieta: kwoty.caloscGr > 0 ? `Cała kwota: ${zl(kwoty.caloscGr)}` : 'Cała kwota',
      opis: 'Klient jeszcze nie zapłacił (albo zapłacił część): kwota do zapłaty po odjęciu wpłat.',
      nieaktywna: powodTylkoWysylka ?? (kwoty.caloscGr > 0 ? null : 'Zamówienie jest opłacone albo nie ma kwoty do zapłaty.'),
    },
    {
      w: 'WYSYLKA',
      etykieta: 'Ponowna wysyłka',
      opis: 'Paczka wróciła i klient chce ją dostać jeszcze raz. Kompletor założy osobne zamówienie na koszt wysyłki z własną fakturą i przesyłką, a link będzie na to zamówienie.',
      nieaktywna: powodBezWysylki,
    },
  ]
  // wszystkie wybory nieaktywne (np. opłacone bez różnicy przed wysyłką): bez pola kosztu i bez „Utwórz link”, bo
  // przeglądarka nie wysyła wyłączonego wyboru, a serwer odpowiedziałby mylącym „Wybierz, za co klient ma zapłacić”
  const wybrana = opcje.find((o) => o.w === wybor && !o.nieaktywna) ?? opcje.find((o) => !o.nieaktywna) ?? null
  const kwotaBylo = wybrana?.w === 'DOPLATA' ? kwoty.doplataGr : wybrana?.w === 'CALOSC' ? kwoty.caloscGr : 0
  const zamknij = () => setOtwarty(false)
  const gotowe = wynik?.ok === true

  return (
    <>
      <Przycisk onClick={otworz}>Link do płatności</Przycisk>
      <Modal
        otwarty={otwarty}
        onZamknij={zamknij}
        tytul={gotowe ? 'Link do płatności gotowy' : 'Link do płatności'}
        stopka={
          gotowe ? (
            <Przycisk wariant="glowny" onClick={zamknij} data-fokus>
              Gotowe
            </Przycisk>
          ) : (
            <>
              <Przycisk onClick={zamknij}>Anuluj</Przycisk>
              <Przycisk type="submit" form="link-platnosci-form" wariant="glowny" disabled={pending || !wybrana}>
                {pending ? 'Tworzę link…' : 'Utwórz link'}
              </Przycisk>
            </>
          )
        }
      >
        {gotowe ? (
          <div className="stack">
            {wynik.ponowna && (
              <p className="kz-bez-marginesu">
                Założono zamówienie ponownej wysyłki{' '}
                <a href={`/zamowienia/${wynik.ponowna.orderId}`}>
                  <b>{wynik.ponowna.numer}</b>
                </a>
                . Po wpłacie trafi do pakowania jak każde opłacone zamówienie.
              </p>
            )}
            <p className="kz-bez-marginesu">
              Link na <b>{zl(wynik.kwotaGr)}</b>. Wyślij go klientowi mailem albo wklej do wiadomości. Wpłata zapisze się na zamówieniu{wynik.ponowna ? ' ponownej wysyłki' : ''} sama.
            </p>
            {wynik.adres ? (
              <KopiujAdresLinku adres={wynik.adres} id="link-platnosci-nowy" />
            ) : (
              <Baner ton="ostrzezenie" rola="status">
                Link powstał, ale serwer nie ma ustawionego adresu publicznego, więc nie da się go pokazać. Zgłoś to administratorowi.
              </Baner>
            )}
          </div>
        ) : (
          <form id="link-platnosci-form" className="stack" action={wyslij}>
            <input type="hidden" name="zamowienie" value={orderId} />
            <input type="hidden" name="kwota_bylo" value={kwotaBylo} />
            <input type="hidden" name="klucz" value={klucz} />
            <fieldset className="ui-pole ui-radio">
              <legend>Za co klient płaci</legend>
              {opcje.map((o) => (
                <label key={o.w} className="ui-radio-opcja" aria-disabled={o.nieaktywna ? true : undefined}>
                  <input type="radio" name="wybor" value={o.w} checked={wybrana?.w === o.w} disabled={!!o.nieaktywna} onChange={() => wybierz(o.w)} />
                  <span>
                    {o.etykieta}
                    <span className="ui-pomoc">{o.nieaktywna ?? o.opis}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {!wybrana && (
              <Baner ton="info" rola="status">
                Żaden wybór nie pasuje do tego zamówienia (powód przy każdym z nich). Link utworzysz, gdy pojawi się kwota do zapłaty albo paczka wróci.
              </Baner>
            )}
            {wybrana?.w === 'WYSYLKA' && (
              <PoleTekstowe
                id="link-koszt"
                name="kwota"
                etykieta="Koszt ponownej wysyłki (zł)"
                pomoc="Kwota nowego zamówienia ponownej wysyłki i linku. To zamówienie zostaje bez zmian."
                inputMode="decimal"
                pattern="[0-9]+([,.][0-9]{1,2})?"
                required
                autoComplete="off"
                value={koszt}
                onChange={(e) => setKoszt(e.target.value)}
              />
            )}
            <PoleTekstowe
              id="link-tytul"
              name="tytul"
              etykieta="Tytuł płatności"
              pomoc="Klient zobaczy go na stronie płatności i w PayU."
              required
              maxLength={200}
              value={tytul}
              onChange={(e) => {
                setTytul(e.target.value)
                setTytulZmieniony(true)
              }}
            />
            {maAktywny && <p className="small muted kz-bez-marginesu">Zamówienie ma już aktywny link: nowy go zastąpi, a stary przestanie działać.</p>}
            {wynik && !wynik.ok && (
              <Baner ton={wynik.ponowna ? 'ostrzezenie' : 'blad'} rola="alert">
                {wynik.blad}
                {wynik.ponowna && (
                  <>
                    {' '}
                    <a href={`/zamowienia/${wynik.ponowna.orderId}`}>Otwórz zamówienie {wynik.ponowna.numer}</a>
                  </>
                )}
              </Baner>
            )}
          </form>
        )}
      </Modal>
    </>
  )
}
