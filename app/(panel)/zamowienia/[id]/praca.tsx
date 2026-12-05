// Przyciski „Co dalej” na karcie zamówienia (tryb PRACA): przejścia statusu z listy `dostepnePrzejscia`
// (`stanCoDalej`, lib/praca/dane.ts). Karta osadza je w nagłówku (główne) i w menu „Więcej” (reszta) przez
// `<PrzyciskiCoDalej>`. Widoczne tylko dla konta kanału w PRACA na instancji z EKRANY_PRACA=1.
// na komponentach app/ui. Niedostępny przycisk jest widoczny i nieaktywny, z powodem pod spodem; anulowanie
// i „Wyślij bez faktury” pytają oknem potwierdzenia (`PrzyciskPotwierdz`), bez JavaScriptu formularz wysyła się od razu
// (rdzeń i tak sprawdza przejście). Stara sekcja „Co dalej” z osobną kartą zniknęła: nie była już nigdzie
// osadzona, przyciski są w nagłówku karty.
// konto poza trybem PRACA dostaje te same przyciski nieaktywne (`wspolnyPowod`): jeden powód pod całą grupą
// zamiast tego samego zdania pod każdym przyciskiem.
import { POZYCJA_MENU, Przelacznik, Przycisk, PrzyciskPotwierdz, PoleTekstowe, Wybor } from '@/app/ui'
import type { StanCoDalej } from '@/lib/praca/dane'
import type { Przycisk as PrzyciskPracy } from '@/lib/praca/przejscia-ekran'
import { przejdz } from './akcje-praca'

function Ukryte({ orderId, akcja }: { orderId: string; akcja: string }) {
  return (
    <>
      <input type="hidden" name="zamowienie" value={orderId} />
      <input type="hidden" name="akcja" value={akcja} />
    </>
  )
}

function Akcja({ orderId, p, przewoznicy, przesylka, wymagaPrzewoznika = false, wMenu, idWspolnegoPowodu }: { orderId: string; p: PrzyciskPracy; przewoznicy: { carrier: string; nazwa: string }[]; przesylka?: StanCoDalej['przesylka']; wymagaPrzewoznika?: boolean; wMenu: boolean; idWspolnegoPowodu?: string }) {
  const przewoznicyNadania = przewoznicy.filter((x) => x.carrier !== 'ALLEGRO')
  const wariant = p.akcja === 'anuluj' ? 'niebezpieczny' : p.glowny && !wMenu ? 'glowny' : wMenu ? 'cichy' : 'drugorzedny'
  const klasa = wMenu ? POZYCJA_MENU : undefined
  const powod = p.powod ?? (p.wyborPrzewoznika && !przewoznicy.length ? 'Firma nie ma reguł przewoźników: dodaj je w Ustawienia → Wysyłka i druk → Przewoźnicy.' : null)
  if (powod && idWspolnegoPowodu) {
    return (
      <Przycisk wariant={wariant} className={klasa} powodWylaczenia={powod} aria-describedby={idWspolnegoPowodu}>
        {p.etykieta}
      </Przycisk>
    )
  }
  if (powod) {
    return (
      <div className="ui-akcja">
        <Przycisk wariant={wariant} className={klasa} powodWylaczenia={powod} aria-describedby={`cd-${p.akcja}`}>
          {p.etykieta}
        </Przycisk>
        <p id={`cd-${p.akcja}`} className="ui-akcja-powod">
          {powod}
        </p>
      </div>
    )
  }
  if (p.potwierdz) {
    return (
      <form action={przejdz} className="ui-akcja">
        <Ukryte orderId={orderId} akcja={p.akcja} />
        <PrzyciskPotwierdz
          wariant={wariant}
          className={klasa}
          data-zostaw-menu=""
          tytul={`${p.etykieta}?`}
          pytanie={p.potwierdz}
          tak={`Tak, ${p.etykieta.toLowerCase()}`}
          wariantTak={p.akcja === 'anuluj' ? 'niebezpieczny' : 'glowny'}
        >
          {p.etykieta}
        </PrzyciskPotwierdz>
      </form>
    )
  }
  return (
    <form action={przejdz} className="ui-akcja">
      <Ukryte orderId={orderId} akcja={p.akcja} />
      {p.numerNadania && !przesylka && <PoleTekstowe id={`cd-nadanie-${orderId}`} etykieta="Numer nadania" opcjonalne name="nadanie" maxLength={40} autoComplete="off" spellCheck={false} pattern="[A-Za-z0-9\- ]*" />}
      {p.numerNadania && !przesylka && (
        // link śledzenia w mailu do klienta tylko dla przewoźnika, którym paczka naprawdę wyszła; bez wyboru sam numer,
        // a do sklepu przewoźnik zamówienia; „Allegro” nie jest przewoźnikiem paczki nadanej poza Allegro
        <Wybor
          id={`cd-przewoznik-nadania-${orderId}`}
          etykieta="Przewoźnik paczki (do linku śledzenia w mailu i w bloku „Przesyłka”)"
          name="przewoznikNadania"
          defaultValue=""
          pomoc={wymagaPrzewoznika ? 'Wysyłka „Wysyłam z Allegro”: z numerem wybierz przewoźnika, którym paczka faktycznie wyszła, inaczej Allegro nie przyjmie numeru.' : undefined}
          opcje={
            wymagaPrzewoznika
              ? [{ wartosc: '', etykieta: 'wybierz, jeśli wpisujesz numer…' }, ...przewoznicyNadania.map((x) => ({ wartosc: x.carrier, etykieta: x.nazwa })), { wartosc: 'BRAK', etykieta: 'inny przewoźnik (sam numer, bez linku)' }]
              : [{ wartosc: '', etykieta: 'nie wiem albo inny (sam numer, bez linku)' }, ...przewoznicyNadania.map((x) => ({ wartosc: x.carrier, etykieta: x.nazwa }))]
          }
        />
      )}
      {p.numerNadania && !przesylka && <Przelacznik id={`cd-wspolna-${orderId}`} etykieta="Wspólna paczka z innym zamówieniem (ten sam numer nadania)" name="wspolnaPaczka" />}
      {p.wyborPrzewoznika && (
        <Wybor
          id={`cd-przewoznik-${orderId}`}
          etykieta="W zamówieniu jest teraz towar do wysłania: wybierz przewoźnika"
          name="przewoznik"
          required
          defaultValue=""
          opcje={[{ wartosc: '', etykieta: 'wybierz…', wylaczona: true }, ...przewoznicy.map((x) => ({ wartosc: x.carrier, etykieta: x.nazwa }))]}
        />
      )}
      <Przycisk type="submit" wariant={wariant} className={klasa}>
        {p.etykieta}
      </Przycisk>
      {/* przesyłka już jest (z modułu albo wpisana ręcznie): jej numer zamiast pola, pod przyciskiem (jak powód przy nieaktywnym przycisku), żeby długie zdanie nie rozciągało przycisku; drugi numer dopiero po wycofaniu pierwszej */}
      {p.numerNadania && przesylka && (
        <p className="ui-akcja-powod" id={`cd-nadanie-${orderId}`}>
          Numer nadania: <span className="mono">{przesylka.numer ?? '—'}</span> ({przesylka.przewoznik}
          {przesylka.reczna ? ', nadana poza Kompletorem' : ''}).{' '}
          {przesylka.wTrakcie ? 'Przesyłka jest w trakcie tworzenia albo do sprawdzenia: rozstrzygnij ją w bloku „Przesyłka”.' : 'Inny numer wpiszesz po wycofaniu tej przesyłki w bloku „Przesyłka”.'}
        </p>
      )}
    </form>
  )
}

/**
 * Przyciski „Co dalej” wg filtra: `glowne` = najwyżej 3 główne (nagłówek karty), `pozostale` = reszta (menu „Więcej”).
 * `wspolnyPowod` (konto poza trybem PRACA): wszystkie nieaktywne, powód raz pod grupą.
 */
export function PrzyciskiCoDalej({ orderId, stan, filtr, wspolnyPowod }: { orderId: string; stan: StanCoDalej; filtr: 'glowne' | 'pozostale'; wspolnyPowod?: string }) {
  const glowne = stan.przyciski.filter((p) => p.glowny).slice(0, 3)
  const lista = filtr === 'glowne' ? glowne : stan.przyciski.filter((p) => !glowne.includes(p))
  if (!lista.length) return null
  if (wspolnyPowod) {
    const id = `cd-podglad-${filtr}`
    // w podglądzie powody są jednakowe (tryb konta albo brak uprawnienia do przejść): ten z przycisków ma pierwszeństwo
    const tekst = lista[0]!.powod && lista.every((p) => p.powod === lista[0]!.powod) ? lista[0]!.powod : wspolnyPowod
    return (
      <div className="ui-akcja">
        <div className="ui-akcje-lista">
          {lista.map((p) => (
            <Akcja key={p.akcja} orderId={orderId} p={{ ...p, powod: p.powod ?? wspolnyPowod }} przewoznicy={stan.przewoznicy} przesylka={stan.przesylka} wymagaPrzewoznika={stan.wymagaPrzewoznikaNadania} wMenu={filtr === 'pozostale'} idWspolnegoPowodu={id} />
          ))}
        </div>
        <p id={id} className="ui-akcja-powod">
          {tekst}
        </p>
      </div>
    )
  }
  return (
    <div className="ui-akcje-lista">
      {lista.map((p) => (
        <Akcja key={p.akcja} orderId={orderId} p={p} przewoznicy={stan.przewoznicy} przesylka={stan.przesylka} wymagaPrzewoznika={stan.wymagaPrzewoznikaNadania} wMenu={filtr === 'pozostale'} />
      ))}
    </div>
  )
}
