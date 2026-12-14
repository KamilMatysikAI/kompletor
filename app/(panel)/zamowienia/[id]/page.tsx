// Karta zamówienia (wcześniej układ wzorem karty BL układ niżej): każda informacja
// w jednym miejscu. Nagłówek: numer, status, klient, kwota, „Co dalej”, menu „Wydruki” i „Więcej”. Pod nim stany trwałe
// (banery). Wynik akcji to toast (`?ok=<klucz>` / `?blad=<kod>` z przekierowania akcji serwera; treść błędu z zapisu
// w ciasteczku szczegółów).
// Dane przez lib/karta/dane.ts (bloki przesyłki i KSeF czytają swoje jak dotąd). Przyciski zmian tylko na koncie
// w trybie PRACA; w podglądzie status, podglądy i historia z banerem „Tylko podgląd”.
// Sekcje
// w odczycie, „Edytuj” w pasku nagłówka sekcji włącza edycję przez adres (`?edytuj=pozycje|klient|kupujacy|faktura`, lib/karta/uklad.ts);
// akcje zapisu przekierowują na kartę bez parametru, więc zapis wraca do odczytu. Błąd zapisu zostaje banerem nad
// sekcjami do następnego wejścia, toast jak dotąd.
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { Baner } from '@/app/ui'
import { CZEKA_NA_KSEF } from '@/lib/fakturownia/oczekiwanie-ksef'
import { daneKarty } from '@/lib/karta/dane'
import { komunikatZAdresu } from '@/lib/karta/komunikaty'
import { powodSciezki, szczegolyBledu } from '@/lib/karta/komunikaty-serwer'
import { PotwierdzenieSciezki } from './potwierdz-sciezke'
import { potrzebnyPodzialRekordu } from '@/lib/klienci/adres-ai'
import { daneKlienta, powodBrakuKlienta, type DaneKlienta, type PowodBraku } from '@/lib/klienci/odczyt'
import { imieNazwiskoMiasto, skrotTekst } from '@/lib/klienci/rekord'
import { requireSession } from '@/lib/panel/kontekst'
import { flagsOf, trybPrzedsprzedazy } from '@/lib/rdzen/rezerwacja'
import { zmienTrybPrzedsprzedazy } from './akcje-przedsprzedaz'
import { sekcjaEdycji } from '@/lib/karta/uklad'
import { informacjaOOtwarciu } from '@/lib/stanowisko/otwarcie'
import { Dostawa } from './dostawa'
import { Faktura } from './faktura'
import { Historia } from './historia'
import { KartyKlienta } from './klient'
import { Naglowek } from './naglowek'
import { etykietaStatusuFirmy } from '@/lib/panel/statusy'
import { statusyFirmy } from '@/lib/panel/statusy-firmy-dane'
import { Notatki } from './notatki'
import { Platnosc } from './platnosc'
import { Pozycje } from './pozycje'
import { stanSposobuNowejPaczki } from '@/lib/wysylka/zmiana-sposobu'
import { Szczegoly } from './szczegoly'
import { ToastZAdresu } from './toast-z-adresu'
import './karta.css'
import { Zwroty } from './zwroty'
import { ID_NAPISZ, powodNapisz, Wiadomosci } from './wiadomosci'
import { PrzyciskiRegul } from './przyciski-regul'
import { TowarUzupelniony } from './towar-uzupelniony'
import { OdswiezajFakture } from './odswiezaj-fakture'
import { stanSprawdzenia } from '@/lib/karta/towar-uzupelniony'
import { ZLECENIE_WAZNE_MS } from '@/lib/rdzen/towar-uzupelniony'
import { zrodloStanu } from '@/lib/rdzen/zrodlo-stanu'
import { stanFakturowni } from '@/lib/fakturownia/zrodlo-stanu'
import { stanObieguZk } from '@/lib/fakturownia/obieg-zk'

export const metadata = { title: 'Zamówienie' }

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function Zamowienie({ params, searchParams }: Props) {
  const ctx = await requireSession()
  const { id } = await params
  const sp = await searchParams
  const tylkoLudzie = sp.historia === 'ludzie'
  const edytuj = sekcjaEdycji(sp.edytuj)
  const d = await daneKarty(ctx.db, id, { userId: ctx.user.id, uprawnienia: ctx.permissions }, { tylkoLudzie })
  if (!d) notFound()
  const { o } = d
  const rezerwacjaFakturowni = await ctx.db.fakturowniaRezerwacja.findFirst({
    where: { orderId: o.id, stan: 'AKTYWNA' }, select: { providerAccountKey: true, lastError: true },
  })
  const etapFakturowni = await ctx.db.fakturowniaDokument.findFirst({ where: { orderId: o.id, packageNo: o.packageNo }, select: { state: true, deliveryError: true, invoiceAttempt: { select: { number: true } }, pdfSavedAt: true } })
  const zk = !etapFakturowni && !['WYSLANE', 'ODEBRANE'].includes(o.status) ? await stanObieguZk(ctx.db, o.id) : null
  const flags = flagsOf(o)
  // status firmy w nagłówku (firma bez statusów własnych = nazwa rdzenia)
  const sf = await statusyFirmy(ctx.db)
  const statusFirmy = sf.statusy.length ? etykietaStatusuFirmy(sf.statusy, o) : null
  // jeden odczyt danych klienta na wyświetlenie karty (jeden wpis w dzienniku podglądów), wspólny dla
  // nagłówka i kart „Wysyłka” i „Dane do faktury”. Bez uprawnienia do danych klienta odczytu nie ma wcale.
  const pelne = ctx.permissions.has('klienci.dane')
  const klient: DaneKlienta | null =
    pelne || ctx.permissions.has('klienci.skrot') ? await daneKlienta(ctx.db, o.id, { actorId: ctx.user.id, zakres: pelne ? 'PELNY' : 'SKROT', cel: 'PODGLAD' }) : null
  const powod: PowodBraku | null = klient?.stan === 'BRAK' ? await powodBrakuKlienta(ctx.db, o.id) : null
  const klientNaglowek = klient?.stan === 'PELNY' ? naglowekKlienta(klient.rekord) : klient?.stan === 'SKROT' && klient.skrot ? skrotTekst(klient.skrot) : null
  // w adresie tylko kody; treść błędu z zapisu z ciasteczka szczegółów (lib/karta/komunikaty-serwer.ts)
  const szczegoly = typeof sp.blad === 'string' ? await szczegolyBledu() : null
  const komunikat = komunikatZAdresu({ get: (k) => (typeof sp[k] === 'string' ? (sp[k] as string) : null) }, szczegoly)
  // karta otwarta skanem, wklejeniem albo z „Szukaj” mówi, po czym ją otwarto
  const otwarte = informacjaOOtwarciu((k) => (typeof sp[k] === 'string' ? (sp[k] as string) : null))
  // same braki z przedsprzedaży (bez zgłoszeń ze stanowiska) czekają na dostawę, nie na decyzję: ramka informacyjna
  const otwarteBraki = o.shortages.filter((s) => s.state === 'OPEN' || s.state === 'SHIP_LATER')
  const tylkoPrzedsprzedaz = otwarteBraki.length > 0 && otwarteBraki.every((s) => s.presale) && o.fixes.length === 0
  const braki = !tylkoPrzedsprzedaz && (o.shortages.some((s) => s.state === 'OPEN') || o.fixes.length > 0)
  // „Towar uzupełniony”: przy otwartym braku (także „dośle później” czekające na towar), z uprawnieniem do decyzji o brakach
  const brakDoSprawdzenia = o.shortages.some((s) => s.state === 'OPEN' || s.state === 'SHIP_LATER')
  const sprawdzenie = brakDoSprawdzenia ? await stanSprawdzenia(ctx.db, o.id) : null
  const zWfirmy = brakDoSprawdzenia && (await zrodloStanu(ctx.db)) === 'WFIRMA'
  const mozeSprawdzic = brakDoSprawdzenia && ctx.permissions.has('braki.decyzje')
  // tryb przedsprzedaży zamówienia głównego przed zbieraniem z otwartym brakiem z przedsprzedaży (ramka braków)
  const przedsprzedazTryb =
    o.parentOrderId === null && (o.status === 'NOWE' || o.status === 'DO_REALIZACJI') && o.shortages.some((s) => s.presale && s.state === 'OPEN')
      ? await trybPrzedsprzedazy(ctx.db, o)
      : null
  const mozeZmienicTryb = przedsprzedazTryb !== null && d.praca && ctx.permissions.has('braki.decyzje')
  // „Napisz do klienta”: jeden powód nieaktywności dla przycisku w nagłówku i wysyłki w formularzu
  const mozeNapisac = ctx.permissions.has('zamowienia.wiadomosci')
  // wybór przewoźnika nowej paczki (dosyłka, podział): te same uprawnienia co „Zmień sposób wysyłki” (dane klienta
  // i nadawanie), tylko konto w pracy (w podglądzie rdzeń paczki nie tworzy)
  const sposobNowejPaczki =
    d.praca && ctx.permissions.has('klienci.dane') && ctx.permissions.has('pakowanie.stanowisko') && (ctx.permissions.has('braki.decyzje') || ctx.permissions.has('zamowienia.podzial'))
      ? await stanSposobuNowejPaczki(ctx.db, o.id)
      : null
  const napiszStan = mozeNapisac ? await powodNapisz(ctx.db, d, klient) : null
  const powodWiadomosci = napiszStan?.powod ?? null
  return (
    <>
      <Naglowek d={d} uprawnienia={ctx.permissions} klient={klientNaglowek} statusFirmy={statusFirmy} napisz={{ cel: ID_NAPISZ, powod: powodWiadomosci }} />
      {/* okno potwierdzenia zmiany statusu z całą ścieżką (lista kroków przed zapisem) */}
      {typeof sp.sciezka === 'string' && <PotwierdzenieSciezki orderId={o.id} wartosc={sp.sciezka} powod={await powodSciezki()} />}
      {/* przyciski automatycznych akcji firmy (Ustawienia → Automatyczne akcje) */}
      <PrzyciskiRegul db={ctx.db} orderId={o.id} mozna={ctx.permissions.has('zamowienia.przejscia')} />
      <Suspense fallback={null}>
        <ToastZAdresu szczegoly={szczegoly} />
      </Suspense>
      {komunikat && komunikat.rodzaj !== 'blad' && (
        <noscript>
          <Baner ton={komunikat.rodzaj} rola="status">
            {komunikat.tresc}
          </Baner>
        </noscript>
      )}

      <div className="kz-banery">
        {/* błąd zapisu zostaje na karcie (toast znika po kilku sekundach); także bez JavaScriptu */}
        {komunikat?.rodzaj === 'blad' && (
          <Baner ton="blad" rola="alert" tytul="Nie zapisano.">
            {komunikat.tresc}
          </Baner>
        )}
        {otwarte && (
          <Baner
            ton="info"
            rola="status"
            akcja={
              otwarte.wyniki && (
                <Link href={otwarte.wyniki} prefetch={false}>
                  Pokaż wyniki dla »{otwarte.trafienie}«
                </Link>
              )
            }
          >
            {otwarte.tekst}
          </Baner>
        )}
        {d.cien && <Baner ton="info">{d.cien}</Baner>}
        {zk?.stan === 'OCZEKUJE' && <Baner ton="uwaga" tytul="ZK · oczekuje na RES">{zk.powod}</Baner>}
        {zk?.stan === 'POTWIERDZONA' && (rezerwacjaFakturowni?.lastError
          ? <Baner ton="uwaga" tytul="ZK · sprawdź przesyłkę">{rezerwacjaFakturowni.lastError}</Baner>
          : <Baner ton="info" tytul="ZK · RES potwierdzona">Fakturownia potwierdziła rezerwację całego towaru.</Baner>)}
        {zk?.stan === 'ANULOWANA' && zk.powod && <Baner ton="uwaga" tytul="ZK · anulowane">{zk.powod}</Baner>}
        {etapFakturowni?.deliveryError === CZEKA_NA_KSEF ? (
          <Baner ton="info" tytul="Oczekiwanie na KSeF">{CZEKA_NA_KSEF}</Baner>
        ) : etapFakturowni?.deliveryError ? (
          <Baner ton="uwaga" tytul={etapFakturowni.pdfSavedAt ? 'PDF zapisany. Zamówienie czeka na zakończenie wysyłki.' : 'Generowanie dokumentu wstrzymane.'}>
            {etapFakturowni.deliveryError}
          </Baner>
        ) : etapFakturowni?.state === 'OCZEKUJE_NA_WZ' && (
          <p className="small muted">Generowanie dokumentu: oczekuje na potwierdzenie WZ w Fakturowni.</p>
        )}
        {rezerwacjaFakturowni && !rezerwacjaFakturowni.providerAccountKey && (
          <Baner ton="uwaga" tytul="Generowanie dokumentu wstrzymane.">
            Rezerwacja powstała bez zapisanej tożsamości konta Fakturowni. Nie można jej bezpiecznie powiązać z dokumentem sprzedaży.
          </Baner>
        )}
        {o.status === 'DO_WYJASNIENIA' && (
          <Baner ton="uwaga" tytul="Do wyjaśnienia.">
            {flags.doWyjasnienia ?? 'System nie rozstrzygnął zamówienia sam.'}
          </Baner>
        )}
        {(braki || tylkoPrzedsprzedaz || (brakDoSprawdzenia && mozeSprawdzic)) && (
          // sam „dośle później” (decyzja już podjęta) albo sama przedsprzedaż: spokojniejsza ramka informacyjna
          <Baner
            ton={braki ? 'blad' : 'info'}
            rola="note"
            tytul={braki ? 'Brakuje towaru.' : tylkoPrzedsprzedaz ? 'Czeka na towar z przedsprzedaży.' : 'Paczka czeka na towar.'}
            akcja={mozeSprawdzic ? <TowarUzupelniony orderId={o.id} trwa={!!sprawdzenie?.trwa} zWfirmy={zWfirmy} /> : undefined}
          >
            {braki
              ? 'Decyzję dla każdej brakującej pozycji wybierasz w kolumnie „Decyzja o braku” w pozycjach (bez wchodzenia w edycję); reszta zamówienia może iść dalej.'
              : tylkoPrzedsprzedaz
                ? przedsprzedazTryb === 'SPLIT'
                  ? 'Dostępna część zamówienia wyjdzie od razu, gdy tylko da się wydzielić dosyłkę; inaczej całe zamówienie pójdzie do pakowania, gdy towar wejdzie na stan.'
                  : 'Zamówienie pójdzie do pakowania samo, gdy towar wejdzie na stan.'
                : 'Brakujące pozycje mają decyzję „dośle później”: wyjdą osobną paczką, gdy towar wróci.'}
            {przedsprzedazTryb && (
              // tryb przedsprzedaży: opis, powód czekania i jeden przycisk na drugi tryb (lib/rdzen/przedsprzedaz-split.ts)
              <span className="kz-towar-wynik">
                <span className="kz-towar-linia">
                  <b>Tryb:</b> {przedsprzedazTryb === 'SPLIT' ? 'wyślij dostępne od razu, przedsprzedaż osobną paczką' : 'czeka całe zamówienie'}
                </span>
                {przedsprzedazTryb === 'SPLIT' && flags.przedsprzedazPowod && <span className="kz-towar-linia">Dlaczego czeka: {flags.przedsprzedazPowod}</span>}
                {mozeZmienicTryb && (
                  <form action={zmienTrybPrzedsprzedazy} className="kz-przedsprzedaz-tryb">
                    <input type="hidden" name="zamowienie" value={o.id} />
                    <input type="hidden" name="trybZamowienia" value={przedsprzedazTryb === 'SPLIT' ? 'WAIT_ALL' : 'SPLIT'} />
                    <button className="btn" type="submit">
                      {przedsprzedazTryb === 'SPLIT' ? 'Niech czeka całe' : 'Wyślij od razu to, co jest'}
                    </button>
                    {przedsprzedazTryb !== 'SPLIT' && <small className="kz-towar-linia">Druga paczka to dodatkowy koszt wysyłki po stronie firmy.</small>}
                  </form>
                )}
              </span>
            )}
            {mozeSprawdzic && (zWfirmy ? ' Brakujący towar już jest i jest przyjęty w wFirmie? Kliknij „Towar uzupełniony”: system od razu odczyta stan i przydzieli towar.' : ' Brakujący towar już jest na stanie? Kliknij „Towar uzupełniony”: system od razu przydzieli towar.')}
            {sprawdzenie?.trwa && (
              <>
                {' '}
                <span role="status">Sprawdzam stan w wFirmie…</span>
                <OdswiezajFakture najdluzejMs={ZLECENIE_WAZNE_MS} />
              </>
            )}
            {sprawdzenie && !sprawdzenie.trwa && sprawdzenie.wnioski.length > 0 && (
              // wynik osobnym blokiem: pierwsze zdanie, potem po jednej linii na produkt
              <span className="kz-towar-wynik" role="status">
                <b>Ostatnie sprawdzenie ({sprawdzenie.kiedy.toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' })}):</b> {sprawdzenie.wnioski[0]}
                {sprawdzenie.wnioski.slice(1).map((w, i) => (
                  <span key={i} className="kz-towar-linia">
                    {w}
                  </span>
                ))}
              </span>
            )}
          </Baner>
        )}
        {d.coDalej?.bezPaczki && (
          <Baner ton="info" tytul="Bez paczki.">
            Zostaje sama usługa (np. e-book), towaru nie ma albo odrzucono go w całości. Po spakowaniu idzie faktura, potem „Odebrane”.
          </Baner>
        )}
      </div>

      {/* najpierw co jest w paczce, potem dla kogo (uwaga z 09.11) */}
      <Pozycje d={d} stanZewnetrzny={await stanFakturowni(ctx.db)} obiegZk={!!(zk || etapFakturowni)} uprawnienia={ctx.permissions} edytuj={edytuj === 'pozycje'} sposobNowejPaczki={sposobNowejPaczki} />
      <div className="card kz-dwie kz-informacje">
        <Szczegoly d={d} />
        <Platnosc d={d} uprawnienia={ctx.permissions} napisz={mozeNapisac ? { cel: ID_NAPISZ, powod: powodWiadomosci } : undefined} />
      </div>
      <div className="kz-dane">
        <KartyKlienta d={d} klient={klient} powod={powod} pelne={pelne} edytuj={edytuj === 'klient' || edytuj === 'kupujacy' || edytuj === 'faktura' ? edytuj : null} />
      </div>
      <Dostawa d={d} ctx={ctx} podzialAdresu={klient?.stan === 'PELNY' && potrzebnyPodzialRekordu(klient.rekord)} telefonOdbiorcy={klient?.stan === 'PELNY' ? { telefon: klient.rekord.telefon, kraj: klient.rekord.dostawa?.kraj ?? null } : undefined} />
      <div className="kz-dwie">
        <Faktura d={d} ctx={ctx} zk={etapFakturowni || zk ? { numer: etapFakturowni?.invoiceAttempt?.number, pdf: !!etapFakturowni?.pdfSavedAt } : undefined} />
        <div className="kz-kolumna">
          <Zwroty d={d} />
          {/* wiadomości nad notatkami (uwaga z 27.11: przycisk trudno było znaleźć); skrót też w nagłówku */}
          <Wiadomosci db={ctx.db} d={d} klient={klient} uprawnienia={ctx.permissions} napisz={napiszStan} />
          <Notatki d={d} uprawnienia={ctx.permissions} />
        </div>
      </div>
      <Historia d={d} tylkoLudzie={tylkoLudzie} otwarta={typeof sp.historia === 'string'} />
      {d.praca && (
        <p className="muted small kz-stopka">
          Zmiany z karty są tylko w Kompletorze: nic nie idzie do kanału sprzedaży, banku ani KSeF. <Link href="/pomoc/karta-zamowienia">Jak działa karta</Link>
        </p>
      )}
    </>
  )
}

/** Klient w nagłówku: imię i nazwisko (albo firma) z pełnego rekordu, bez adresu. */
function naglowekKlienta(r: Parameters<typeof imieNazwiskoMiasto>[0]): string | null {
  const p = imieNazwiskoMiasto(r)
  if (!p) return null
  return [p.imie, p.nazwisko].filter(Boolean).join(' ') || null
}
