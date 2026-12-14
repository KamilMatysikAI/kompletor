'use client'
// Formularz „Napisz do klienta”: wybór szablonu (wypełniony danymi zamówienia na serwerze) albo „bez szablonu”,
// temat i treść do edycji, podgląd maila (serwer składa ten sam układ co wysyłka) i wysyłka. Przycisk wysyłki blokuje
// się po pierwszym kliknięciu, a serwer i tak przyjmuje jeden raz każdy klucz formularza. Kanał do wyboru: e-mail albo
// wiadomość w kanale sprzedaży (sam tekst, bez nagłówka i stopki; temat zostaje w historii Kompletora).
import { useState, useTransition } from 'react'
import { useFormStatus } from 'react-dom'
import { Baner, PoleTekstowe, PoleWielowierszowe, Przycisk, Wybor } from '@/app/ui'
import { podgladWiadomosciKarta, wyslijWiadomoscKarta, type StanPodgladu } from './akcje-wiadomosci'

export interface KanalFormularza {
  kod: 'EMAIL' | 'ALLEGRO'
  nazwa: string
  /** null = kanał gotowy; tekst = dlaczego teraz nie wyjdzie. */
  powod: string | null
  maks: number
  html: boolean
}

export interface SzablonFormularza {
  id: string
  nazwa: string
  temat: string
  tresc: string
  /** zmienne bez wartości w tym zamówieniu (w treści „[uzupełnij: …]”). */
  braki: string[]
}

function Wyslij({ powod }: { powod: string | null }) {
  const { pending } = useFormStatus()
  return (
    <Przycisk type="submit" wariant="glowny" ladowanie={pending} powodWylaczenia={powod ?? undefined}>
      {pending ? 'Wysyłanie…' : 'Wyślij do klienta'}
    </Przycisk>
  )
}

export function NapiszDoKlienta(p: {
  orderId: string
  klucz: string
  szablony: SzablonFormularza[]
  adresat: string
  odpowiedzDo: string
  nazwaSklepu: string
  kanaly: KanalFormularza[]
  domyslny: KanalFormularza['kod']
  maks: { temat: number; tresc: number }
}) {
  const [kanal, setKanal] = useState(p.domyslny)
  const k = p.kanaly.find((x) => x.kod === kanal) ?? p.kanaly[0]!
  const [szablonId, setSzablonId] = useState('')
  const [temat, setTemat] = useState('')
  const [tresc, setTresc] = useState('')
  const [podglad, setPodglad] = useState<StanPodgladu>(null)
  const [ladujePodglad, startPodglad] = useTransition()
  // podgląd poza akcją formularza: akcja formularza po zakończeniu resetuje pola (lista szablonu wróciłaby na „bez szablonu”)
  const pokaz = () =>
    startPodglad(async () => {
      const f = new FormData()
      f.set('zamowienie', p.orderId)
      f.set('temat', temat)
      f.set('tresc', tresc)
      f.set('kanal', kanal)
      setPodglad(await podgladWiadomosciKarta(null, f))
    })
  const wybrany = p.szablony.find((s) => s.id === szablonId) ?? null
  const zmienSzablon = (id: string) => {
    setSzablonId(id)
    const s = p.szablony.find((x) => x.id === id)
    // „bez szablonu” czyści pola tylko wtedy, gdy były z szablonu (własnej treści nie kasujemy)
    if (s) {
      setTemat(s.temat)
      setTresc(s.tresc)
    } else if (wybrany && temat === wybrany.temat && tresc === wybrany.tresc) {
      setTemat('')
      setTresc('')
    }
  }
  return (
    <form action={wyslijWiadomoscKarta} className="kz-zmien-pola" aria-label="Wiadomość do klienta">
      <input type="hidden" name="zamowienie" value={p.orderId} />
      <input type="hidden" name="klucz" value={p.klucz} />
      {/* szablon ze stanu formularza, nie z pola wyboru (pole bez nazwy) */}
      <input type="hidden" name="szablon" value={szablonId} />
      <input type="hidden" name="kanal" value={k.kod} />
      {p.kanaly.length > 1 && (
        <Wybor
          id="wiad-kanal"
          etykieta="Wyślij jako"
          value={k.kod}
          onChange={(e) => {
            setKanal(e.target.value as KanalFormularza['kod'])
            setPodglad(null)
          }}
          opcje={p.kanaly.map((x) => ({ wartosc: x.kod, etykieta: x.powod ? `${x.nazwa} (niedostępna)` : x.nazwa }))}
        />
      )}
      <p className="small kz-bez-marginesu">
        {k.html ? (
          <>
            <b>Do:</b> {p.adresat} · <b>Od:</b> {p.nazwaSklepu} (poczta firmy)
          </>
        ) : (
          <>
            <b>Do:</b> kupujący, w Centrum wiadomości Allegro (wiadomość przypięta do zamówienia) · <b>Od:</b> konto Allegro sklepu
          </>
        )}
      </p>
      {k.powod && p.kanaly.length > 1 && (
        <Baner ton="ostrzezenie" rola="status">
          {k.powod}
        </Baner>
      )}
      <Wybor
        id="wiad-szablon"
        etykieta="Szablon"
        value={szablonId}
        onChange={(e) => zmienSzablon(e.target.value)}
        opcje={[{ wartosc: '', etykieta: 'Bez szablonu (własna treść)' }, ...p.szablony.map((s) => ({ wartosc: s.id, etykieta: s.nazwa }))]}
      />
      {wybrany && wybrany.braki.length > 0 && (
        <Baner ton="ostrzezenie" tytul="Brakuje danych w zamówieniu:">
          {wybrany.braki.join(', ')}. W treści jest „[uzupełnij: …]”: wpisz informację albo usuń to miejsce, inaczej wiadomość nie wyjdzie.
        </Baner>
      )}
      <PoleTekstowe id="wiad-temat" name="temat" etykieta="Temat" pomoc={k.html ? 'Bez danych klienta: temat widać w historii zamówienia.' : 'Temat zostaje tylko w historii zamówienia w Kompletorze; Allegro dostaje samą treść.'} value={temat} onChange={(e) => setTemat(e.target.value)} maxLength={p.maks.temat} required />
      <PoleWielowierszowe
        id="wiad-tresc"
        name="tresc"
        etykieta="Treść"
        pomoc={
          k.html
            ? 'Pusta linia zaczyna nowy akapit. Nagłówek z nazwą sklepu i stopkę z danymi firmy dokłada układ maila.'
            : `Do ${k.maks} znaków, sam tekst. Zasady Allegro: bez faktur, statusu wysyłki, próśb o ocenę i kierowania poza Allegro (adresy stron, e-maile).`
        }
        value={tresc}
        onChange={(e) => setTresc(e.target.value)}
        maxLength={k.maks}
        rows={10}
        required
      />
      <p className="muted small kz-bez-marginesu">
        {k.html
          ? `Odpowiedź klienta przyjdzie na skrzynkę firmy${p.odpowiedzDo.trim() ? ` (${p.odpowiedzDo.trim()})` : ''}, nie do Kompletora.`
          : 'Odpowiedź kupującego zobaczysz w Centrum wiadomości Allegro (jeszcze nie w Kompletorze).'}{' '}
        Wiadomość zostaje w historii zamówienia.
      </p>
      <div className="kz-wiad-przyciski">
        <Przycisk onClick={pokaz} ladowanie={ladujePodglad}>
          Podgląd
        </Przycisk>
        <Wyslij powod={k.powod} />
      </div>
      {podglad && !podglad.ok && (
        <Baner ton="ostrzezenie" rola="status">
          {podglad.blad}
        </Baner>
      )}
      {podglad?.ok && (
        <div className="kz-wiad-podglad">
          {podglad.ostrzezenie && (
            <Baner ton="ostrzezenie" rola="status">
              {podglad.ostrzezenie}
            </Baner>
          )}
          <p className="small kz-bez-marginesu">
            <b>Temat:</b> {podglad.temat}
          </p>
          {podglad.html ? (
            <iframe title="Podgląd wiadomości do klienta" sandbox="" srcDoc={podglad.html} width="100%" height="520" />
          ) : (
            <pre className="kz-wiad-tekst">{podglad.tekst}</pre>
          )}
        </div>
      )}
    </form>
  )
}
