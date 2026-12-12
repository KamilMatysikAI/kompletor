// Ustawienia → Dokumenty sprzedaży: kto prowadzi stan magazynu, program do faktur
// (dostawca dokumentów sprzedaży), kiedy wystawiać dokument, seria numeracji dla KSeF i pozycja wysyłki. Tylko
// z uprawnieniem `ustawienia`. Bez programu do faktur zamówienie zamyka się po wysyłce bez dokumentu.
// ekran na klockach fundamentu UI, wynik zapisu jako toast; numeracja i pola KSeF zwinięte, gdy
// program to nie KSeF; pozycja wysyłki osobno, bo czyta ją każdy program.
// cały ekran to jeden formularz z jednym PasekZapisu (źródło stanu razem z dokumentami), wynik jako toast.
import { Karta, NaglowekStrony, PasekZapisu, ToastZAdresuZapisu } from '@/app/ui'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { ETYKIETA_MOMENTU, ETYKIETA_PROGRAMU, MOMENTY_WYSTAWIENIA } from '@/lib/dokumenty/ustawienia'
import { programyDoWyboru, widokDokumentow } from '@/lib/dokumenty/zapis'
import { FAKTUROWNIA_KEY, parseUstawieniaFakturowni, SEKRET_DOMENA, SEKRET_TOKEN, SEKRETY_FAKTUROWNI } from '@/lib/fakturownia/ustawienia'
import { produkcjaOtwarta } from '@/lib/ksef/api/bramka'
import { ETYKIETA_SRODOWISKA, SRODOWISKA_FIRMY, parseKonfiguracjaKsef } from '@/lib/ksef/konfiguracja'
import { OKRESY_RESETU } from '@/lib/ksef/numeracja'
import { KSEF_TOKEN } from '@/lib/ksef/wysylka'
import { requirePermission } from '@/lib/panel/kontekst'
import { ETYKIETA_ZRODLA } from '@/lib/rdzen/zrodlo-stanu'
import { zapiszDokumenty } from './akcje'
import { PolaFakturowni } from './fakturownia'

export const metadata = { title: 'Dokumenty sprzedaży' }

const WYNIK = { '1': 'Zapisano.', zrodlo: 'Zapisano. Zmieniło się też to, kto prowadzi stan magazynu.', 'bez-zmian': 'Nic się nie zmieniło.' }

const RESET = { ROK: 'co rok', MIESIAC: 'co miesiąc', NIGDY: 'nigdy' } as const

export default async function DokumentySprzedazy() {
  const ctx = await requirePermission('ustawienia')
  const v = await widokDokumentow(ctx.db)
  const programy = programyDoWyboru(defaultRegistry().list())
  const u = v.ustawienia
  const ksef = u.program === 'ksef' || u.program === 'ksef.fa3.v1'
  const fakturownia = u.program === FAKTUROWNIA_KEY
  const wFirma = u.program === 'wfirma'
  const lustroWfirmy = v.zrodloStanu === 'WFIRMA'
  // token KSeF tylko jako informacja „zapisany / brak” (wartości nie czytamy), produkcja z bramki serwera
  const maToken = (await ctx.db.integrationSecret.count({ where: { name: KSEF_TOKEN, channel: null, channelAccountId: null } })) > 0
  const settings = (await ctx.db.organization.findFirst({ select: { settings: true } }))?.settings ?? null
  const zapisane = await ctx.db.integrationSecret.findMany({ where: { channel: null, channelAccountId: null, name: { in: [...SEKRETY_FAKTUROWNI] } }, select: { name: true } })
  const cenniki = await ctx.db.priceList.findMany({ where: { currency: 'PLN', source: 'KOMPLETOR' }, orderBy: { name: 'asc' }, select: { key: true, name: true } })
  const nip = parseKonfiguracjaKsef(settings).sprzedawca?.nip ?? null
  const prod = produkcjaOtwarta(nip)
  return (
    <>
      <NaglowekStrony
        tytul="Dokumenty sprzedaży"
        podtytul="Kto prowadzi stan magazynu, w jakim programie powstają faktury i kiedy. Dane sprzedawcy na fakturze bierzemy z Ustawienia → Dokumenty i faktury → Dane firmy."
      />
      <ToastZAdresuZapisu komunikaty={WYNIK} />

      <form action={zapiszDokumenty} className="stack" aria-label="Dokumenty sprzedaży">
        <Karta id="zrodlo-stanu" tytul="Kto prowadzi stan magazynu" akcje={<span className="chip">{ETYKIETA_ZRODLA[v.zrodloStanu]}</span>}>
          {lustroWfirmy && (
            <>
              <label className="checkrow">
                <input type="checkbox" name="zrodlo" value="KOMPLETOR" disabled={!!v.zmianaZrodlaZablokowana} />
                <span>Przełącz prowadzenie stanu na Kompletor</span>
              </label>
              <p className="small muted">{v.zmianaZrodlaZablokowana ?? 'Aby przejść na inny program do faktur, zaznacz to pole i od razu wybierz nowy program.'}</p>
            </>
          )}
        </Karta>

        <Karta id="program-do-faktur" tytul="Program do faktur" opis={!wFirma && v.programWywnioskowany ? 'Ustawione automatycznie na podstawie magazynu; zapisz, żeby potwierdzić' : undefined}>
          {wFirma && <p className="small muted">Dotychczasowy program: wFirma. Aby zmienić ustawienia dokumentów, wybierz nowy program.</p>}
          <fieldset className="plain">
            <legend className="sr">Program do faktur</legend>
            {programy.map((p) => (
              <label key={p.program} className="checkrow">
                <input type="radio" name="program" value={p.program} defaultChecked={u.program === p.program} required />
                <span>
                  <b>{p.nazwa}</b>
                  <span className="sub">{p.opis}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </Karta>

        <PolaFakturowni u={parseUstawieniaFakturowni(settings)} wybrana={u.program === FAKTUROWNIA_KEY} cenniki={cenniki}
          subdomena={zapisane.some((s) => s.name === SEKRET_DOMENA)} token={zapisane.some((s) => s.name === SEKRET_TOKEN)} />

        <Karta
          tytul="Wystawianie z Kompletora"
          opis={fakturownia ? 'Automatyczne wystawianie ustaw w sekcji obiegu ZK powyżej.' : u.fakturyWlaczone && u.fakturyWlaczoneOd ? `Włączone od ${new Date(u.fakturyWlaczoneOd).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' })}` : undefined}
        >
          <input type="hidden" name="fakturyWlaczonePole" value="tak" />
          <label className="checkrow">
            <input type="checkbox" name="fakturyWlaczone" value="tak" defaultChecked={u.fakturyWlaczone} disabled={fakturownia || wFirma} />
            <span>
              Wystawiaj faktury z Kompletora
              <span className="sub">
                {fakturownia ? 'PDF wcześniej wystawionego dokumentu nadal otworzysz przy zamówieniu i na liście faktur.' : wFirma ? 'Dotychczasowe ustawienie wFirmy.' : 'Kompletor wystawia fakturę bezpośrednio w KSeF. Numer i PDF pojawiają się przy zamówieniu. Zamówienia kont w trybie „Tylko podgląd” nie dostają dokumentu z Kompletora.'}
              </span>
            </span>
          </label>
          {!fakturownia && !!v.spakowaneBezFaktury && (
            <p className="muted small" role="note">
              Spakowane zamówienia bez faktury: {v.spakowaneBezFaktury}. Po włączeniu zostaną bez faktury z Kompletora (Kompletor wystawia tylko dla zamówień spakowanych po włączeniu): wystaw je jak dotąd i kliknij na karcie „Wyślij bez faktury”.
            </p>
          )}
        </Karta>

        <Karta tytul="Kiedy wystawiać" opis={v.zrodloStanu === 'WFIRMA' ? 'Przy stanie z wFirmy faktura zdejmuje towar, więc powstaje zawsze po spakowaniu, dla każdego zamówienia' : undefined}>
          <div className="grid g2">
            <div className="field">
              <label htmlFor="d-kiedy">Dokument powstaje</label>
              {fakturownia && <input type="hidden" name="wystawiajPrzy" value="WYSLANE" />}
              <select className="input" id="d-kiedy" name="wystawiajPrzy" defaultValue={u.wystawiajPrzy} disabled={fakturownia}>
                {fakturownia ? <option value="WYSLANE">Po pobraniu etykiety i numeru przesyłki w obiegu ZK</option> : MOMENTY_WYSTAWIENIA.map((m) =>
                  // „po opłaceniu” tylko przy programie wbudowanym (zapis i odczyt i tak zamieniają je na „po spakowaniu” przy innym)
                  m === 'OPLACONE' && !ksef ? (
                    <option key={m} value={m} disabled>
                      {ETYKIETA_MOMENTU[m]}: tylko z programem {ETYKIETA_PROGRAMU.ksef}
                    </option>
                  ) : (
                    <option key={m} value={m}>
                      {ETYKIETA_MOMENTU[m]}
                    </option>
                  ),
                )}
              </select>
              {ksef && <span className="small muted">„Po opłaceniu (od razu)”: faktura powstaje zaraz po zaksięgowaniu płatności, bez czekania na pakowanie (przedsprzedaż, produkty cyfrowe). Nie dotyczy pobrania ani zamówień nieopłaconych; zamówienie dostaje jedną fakturę, a mail „Faktura” wychodzi zaraz po jej wystawieniu. Po wystawieniu pozycji zamówienia nie zmienisz ani go nie podzielisz. Gdy przy pakowaniu wyjdzie brak rozliczony zwrotem pieniędzy albo zamówienie zostanie anulowane, faktura dostaje znacznik „Do korekty” (lista faktur, karta zamówienia, alert dla biura): korektę wystawiasz ręcznie.</span>}
            </div>
            <div className="field">
              <label htmlFor="d-rodzaj">Rodzaj dokumentu</label>
              {fakturownia && <input type="hidden" name="rodzaj" value="faktura" />}
              <select className="input" id="d-rodzaj" name="rodzaj" defaultValue={fakturownia ? 'faktura' : u.rodzaj} disabled={fakturownia}>
                <option value="faktura">{fakturownia ? 'Paragon lub faktura według danych zamówienia' : 'faktura'}</option>
                {!fakturownia && <option value="paragon" disabled>paragon (wystawianie niedostępne)</option>}
              </select>
            </div>
          </div>
          <label className="checkrow">
            <input type="checkbox" name="tylkoNaZadanie" value="tak" defaultChecked={!fakturownia && u.tylkoNaZadanie} disabled={fakturownia} />
            <span>Tylko gdy klient prosi o fakturę (np. podał NIP)</span>
          </label>
          <label className="checkrow">
            <input type="checkbox" name="przedWysylka" value="tak" defaultChecked={u.przedWysylka} disabled={fakturownia || wFirma} />
            <span>
              Dokument przed wysyłką
              <span className="sub">{fakturownia ? 'W obiegu ZK zamówienie przechodzi do Wysłanych po zapisaniu PDF i przekazaniu dokumentu do Allegro, jeśli dotyczy.' : 'Towar nie wyjdzie, dopóki dokument nie jest wystawiony. Wymaga programu do faktur.'}</span>
            </span>
          </label>
          {wFirma && (
            <p className="small muted">
              Dotychczas w wFirmie: WZ bez faktury {v.wzBezFaktury ? 'włączone' : 'wyłączone'}, korekty przy zwrotach {v.korektyWlaczone ? 'włączone' : 'wyłączone'}, faktury w walucie zamówienia {v.walutaZamowienia ? 'włączone' : 'wyłączone'}.
            </p>
          )}
          {fakturownia && <p className="small muted">W obiegu ZK zamówienia w walucie obcej otrzymują fakturę w walucie zamówienia.</p>}
        </Karta>

        <Karta tytul="Pozycja wysyłki na dokumencie" opis={fakturownia ? 'W obiegu ZK nazwa dostawy pochodzi z karty usługi w Fakturowni. Stawkę VAT wybierzesz poniżej.' : 'Nazwa i stawka VAT kosztu wysyłki na fakturze'}>
          <div className="grid g2">
            <div className="field">
              <label htmlFor="d-wys">Nazwa pozycji wysyłki</label>
              <input className="input" id="d-wys" name="wysylkaNazwa" defaultValue={v.wysylka.nazwa} maxLength={100} />
            </div>
            <div className="field">
              <label htmlFor="d-wys-vat">VAT wysyłki</label>
              <select className="input" id="d-wys-vat" name="wysylkaStawka" defaultValue={v.wysylka.stawkaVat}>
                {['23', '8', '5', '0', 'zw'].map((s) => (
                  <option key={s} value={s}>
                    {s === 'zw' ? 'zw' : `${s}%`}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </Karta>

        <Karta
          zwijana
          otwarta={ksef}
          tytul="Numeracja i KSeF (tylko Faktury Kompletora + KSeF)"
          opis={ksef ? 'Używane przy programie Faktury Kompletora + KSeF' : 'Rozwiń, gdy wybierasz Faktury Kompletora + KSeF'}
        >
          <div className="grid g3">
            <div className="field">
              <label htmlFor="d-kod">Kod serii</label>
              <input className="input" id="d-kod" name="seriaKod" defaultValue={v.seria?.kod ?? ''} maxLength={40} placeholder="FV" />
            </div>
            <div className="field">
              <label htmlFor="d-wzor">Wzór numeru</label>
              <input className="input" id="d-wzor" name="seriaWzor" defaultValue={v.seria?.wzor ?? 'FV/{NR}/{MM}/{RRRR}'} maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="d-reset">Numeracja od nowa</label>
              <select className="input" id="d-reset" name="seriaReset" defaultValue={v.seria?.reset ?? 'ROK'}>
                {OKRESY_RESETU.map((r) => (
                  <option key={r} value={r}>
                    {RESET[r]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="d-zw">Podstawa zwolnienia (dla „zw”)</label>
              <input className="input" id="d-zw" name="podstawaZwolnienia" defaultValue={v.podstawaZwolnienia ?? ''} maxLength={256} />
            </div>
          </div>
          <p className="small muted">
            Wzór: %N albo {'{NR}'} numer (obowiązkowy), %D dzień, %M miesiąc, %Y rok (np. %N/%M/%Y). Numer przydziela się dopiero przy wysyłce faktury, nigdy w szkicu, i nigdy się nie powtarza.
          </p>
          <div className="grid g3">
            <div className="field">
              <label htmlFor="d-kkod">Kod serii korekt</label>
              <input className="input" id="d-kkod" name="seriaKorektKod" defaultValue={v.seriaKorekt?.kod ?? ''} maxLength={40} placeholder="KOR" />
            </div>
            <div className="field">
              <label htmlFor="d-kwzor">Wzór numeru korekty</label>
              <input className="input" id="d-kwzor" name="seriaKorektWzor" defaultValue={v.seriaKorekt?.wzor ?? '%N/%M/%Y/K'} maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="d-kreset">Numeracja korekt od nowa</label>
              <select className="input" id="d-kreset" name="seriaKorektReset" defaultValue={v.seriaKorekt?.reset ?? 'ROK'}>
                {OKRESY_RESETU.map((r) => (
                  <option key={r} value={r}>
                    {RESET[r]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid g2">
            <div className="field">
              <label htmlFor="d-srod">Środowisko KSeF</label>
              <select className="input" id="d-srod" name="srodowiskoKsef" defaultValue={v.srodowiskoKsef}>
                {SRODOWISKA_FIRMY.map((s) => (
                  <option key={s} value={s}>
                    {ETYKIETA_SRODOWISKA[s]}
                  </option>
                ))}
              </select>
              <span className="small muted">
                {v.srodowiskoKsef === 'PROD'
                  ? prod.otwarta
                    ? 'Faktury idą do prawdziwego KSeF.'
                    : `Wybrane produkcyjne, ale nic nie wyjdzie: ${prod.powod}`
                  : 'Testowe KSeF przyjmuje faktury bez skutków podatkowych. Produkcyjne otwiera dodatkowo operator serwera.'}
              </span>
            </div>
            <div className="field">
              <label htmlFor="d-token">Token KSeF firmy</label>
              <input className="input" id="d-token" name="ksefToken" type="password" autoComplete="off" placeholder={maToken ? 'zapisany (wpisz nowy, żeby zmienić)' : 'brak: wklej token z aplikacji KSeF'} maxLength={2000} />
              <span className="small muted">Zapisujemy go zaszyfrowany i nigdy nie pokazujemy. Token generujesz w Aplikacji Podatnika KSeF dla NIP-u firmy.</span>
            </div>
          </div>
          <label className="checkrow">
            <input type="checkbox" name="konsumenciDoKsef" value="tak" defaultChecked={v.konsumenciDoKsef} />
            <span>
              Faktury dla osób prywatnych (bez NIP) też do KSeF
              <span className="sub">
                Wyłączone (domyślnie): osoba prywatna dostaje fakturę imienną z numerem z tej samej serii, wystawioną w Kompletorze poza KSeF, z PDF do pobrania i do maila „Faktura”; korekta też poza KSeF. Włączone: te faktury idą dodatkowo do KSeF.
              </span>
            </span>
          </label>
          {wFirma && Object.keys(v.kodyVatWfirmy).length > 0 && (
            <p className="small muted">
              Kody VAT konta wFirmy: {Object.entries(v.kodyVatWfirmy).map(([s, id]) => `${s} → ${id}`).join(', ')} (ustawia konfiguracja firmy).
            </p>
          )}
        </Karta>
        <PasekZapisu />
      </form>
    </>
  )
}
