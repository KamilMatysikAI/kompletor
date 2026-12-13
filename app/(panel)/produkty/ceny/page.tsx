// Produkty → „Ceny w kanałach” (docs/ceny.md): jaka cena powinna być w każdej ofercie, skąd ją bierzemy i kiedy
// odświeżona, a gdzie kanał ma inną. Karta „Wysyłka cen do kanałów”: stan wyłączników kont, próg zmiany, „Podgląd
// wysyłki cen” (plan bez żądań do kanałów), „Potwierdź” i „Wyślij ceny teraz” (zlecenie workera). Ekran dla `panel.podglad`,
// ustawienia (cenniki, źródło ceny konta, ceny ręczne) dla `produkty.dodawanie`. Kontrolki z `@/app/ui`, jak
// sąsiednie ekrany produktów i raportów.
import Link from 'next/link'
import { Baner, Karta, klasyPrzycisku, Paginacja, PoleTekstowe, Przycisk, PrzyciskLink, PrzyciskPotwierdz, PustyStan, ToastZAdresuZapisu, Wybor } from '@/app/ui'
import { requirePermission } from '@/lib/panel/kontekst'
import { firmaMaWfirme } from '@/lib/kanaly/firma'
import { int, money, when } from '@/lib/panel/format'
import { stronaZ } from '@/lib/panel/tabela'
import { raportCen, type CennikInfo, type WierszRaportu } from '@/lib/ceny/raport'
import { STATUS_OPIS, STATUSY, type StatusCeny } from '@/lib/ceny/cena'
import { loadChannelAccounts } from '@/lib/adaptery/konta'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { accountKey } from '@/lib/panel/dane'
import { planCen, powodKonta, stanKontCen, ustawieniaCen, wstrzymanieCen, type PlanCen } from '@/lib/ceny/zapis'
import { dodajCennik, odswiezZWfirmy, potwierdzCene, usunCennikAkcja, wyslijCenyTeraz, zapiszCeneOferty, zapiszCeneWCenniku, zapiszProgCen, zapiszRegulaKonta, zmienCennikAkcja } from './akcje'
import './ceny.css'

export const metadata = { title: 'Ceny w kanałach' }
export const dynamic = 'force-dynamic'

const ADRES = '/produkty/ceny'
const KOMUNIKATY = {
  cennik: 'Cennik dodany.',
  'cennik-zmiana': 'Cennik zapisany.',
  'cennik-usuniety': 'Cennik usunięty.',
  konto: 'Źródło ceny konta zapisane.',
  cena: 'Cena w cenniku zapisana.',
  oferta: 'Cena ręczna oferty zapisana.',
  odswiezanie: 'Zlecone. Ceny z wFirmy dojdą z najbliższym odczytem (do kilku minut).',
  prog: 'Próg zmiany ceny zapisany.',
  potwierdzone: 'Potwierdzone. Ta cena pójdzie przy najbliższej wysyłce.',
  wysylka: 'Zlecone. Ceny pójdą do kanałów z wyłącznikiem cen w ciągu minuty; wynik pokaże „Podgląd wysyłki cen”.',
}

/** Ile pozycji planu pokazujemy na ekranie (reszta w liczbach podsumowania). */
const PLAN_NA_EKRANIE = 200
const DECYZJA_OPIS = { WYSLIJ: 'do wysłania', DO_POTWIERDZENIA: 'czeka na potwierdzenie', POMIN: 'pominięta' } as const
const DECYZJA_TON = { WYSLIJ: 'chip leaf', DO_POTWIERDZENIA: 'chip amber', POMIN: 'chip' } as const

function SumaZmian({ plan }: { plan: PlanCen }) {
  const wpisy = Object.entries(plan.sumaZmianGr)
  if (!wpisy.length) return <>0</>
  return <>{wpisy.map(([w, gr]) => `${gr > 0 ? '+' : ''}${money(gr / 100, w)}`).join(', ')}</>
}

const zl = (gr: number | null) => (gr === null ? '—' : money(gr / 100))
const sp = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''
const TON: Partial<Record<StatusCeny, string>> = { ROZNICA: 'chip red', ZGODNA: 'chip leaf', CENA_NIEAKTUALNA: 'chip amber', INNA_WALUTA: 'chip violet' }

function Status({ w }: { w: WierszRaportu }) {
  return (
    <span className="chips">
      <span className={TON[w.status] ?? 'chip'}>
        {STATUS_OPIS[w.status]}
        {w.status === 'INNA_WALUTA' && w.walutaKanalu ? ` (${w.walutaKanalu})` : ''}
      </span>
      {w.promocja && (
        <span className="chip amber" title="W kanale trwa promocja. Porównujemy cenę regularną, promocji Kompletor nie zmienia.">
          promocja {zl(w.promocjaGr)}
          {w.promocjaDo ? ` do ${w.promocjaDo.toISOString().slice(0, 10)}` : ''}
        </span>
      )}
    </span>
  )
}

function skadCeny(c: CennikInfo): string {
  return c.source === 'WFIRMA' ? `wFirma, grupa cen „${c.wfirmaPriceName}”` : `wpisane w Kompletorze${c.currency !== 'PLN' ? `, ${c.currency}` : ''}`
}

export default async function CenyWKanalach({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requirePermission('panel.podglad')
  const q = await searchParams
  const konto = sp(q.konto) || null
  // „roznice=1” ze starszych linków = filtr statusu „różnica”
  const filtr = sp(q.status) || (sp(q.roznice) === '1' ? 'ROZNICA' : '')
  const status = (STATUSY as string[]).includes(filtr) ? (filtr as StatusCeny) : null
  const tylkoReczne = filtr === 'reczne'
  const szukaj = sp(q.szukaj).slice(0, 100)
  const canEdit = ctx.permissions.has('produkty.dodawanie')
  // bezpieczniki wysyłki (próg, dolna granica) zmienia ten, kto może włączyć wysyłkę cen na koncie
  const canBezpieczniki = ctx.permissions.has('kanaly.tryb') && ctx.permissions.has('ustawienia')
  const podglad = sp(q.podglad) === '1'
  const registry = defaultRegistry()
  const [r, hasWfirma, stan, bladCen, kontaKanalow, wstrzymane, org, stanKont] = await Promise.all([
    raportCen(ctx.db, { konto, status, szukaj, tylkoReczne }),
    firmaMaWfirme(ctx.db).catch(() => false),
    ctx.db.wfirmaQueueState.findFirst({ select: { wfirmaPriceGroups: true } }),
    ctx.db.alert.count({ where: { kind: 'WFIRMA_CENY_BLAD', closedAt: null } }),
    loadChannelAccounts(ctx.db, { activeOnly: false }),
    wstrzymanieCen(ctx.db),
    ctx.db.organization.findFirst({ select: { settings: true } }),
    stanKontCen(ctx.db),
  ])
  // plan wysyłki tylko na żądanie („Podgląd wysyłki cen”): to drugi raport, a ekran ma się otwierać szybko
  const plan = podglad ? await planCen(ctx.db, { registry }) : null
  const ustCen = ustawieniaCen(org?.settings ?? null)
  const prog = ustCen.prog
  const wysylajace = kontaKanalow.filter((a) => a.channel !== 'RECZNE' && a.channel !== 'BL_INNE').map((a) => ({ key: accountKey(a.channel, a.channelAccountId), nazwa: a.name, powod: powodKonta(a, { registry }, stanKont) }))
  const ileWysyla = wysylajace.filter((k) => !k.powod).length
  const grupy = stan?.wfirmaPriceGroups ?? []
  const now = new Date()
  const filtry = { ...(konto ? { konto } : {}), ...(filtr ? { status: filtr } : {}), ...(szukaj ? { szukaj } : {}) }
  const eksport = `/api/produkty/ceny/eksport?${new URLSearchParams(filtry)}`
  const p = r.podsumowanie
  const { strona, ile, pomin } = stronaZ(q, 100)
  const naStronie = r.wiersze.slice(pomin, pomin + ile)
  const zmien = r.cenniki.find((c) => c.id === sp(q.zmien))
  const [ofKonto, ofNumer] = (() => {
    const v = sp(q.oferta)
    const i = v.lastIndexOf('|')
    return i > 0 ? [v.slice(0, i), v.slice(i + 1)] : [konto ?? '', '']
  })()
  const linkFiltru = (s: string) => `${ADRES}?${new URLSearchParams({ ...filtry, status: s })}#oferty`
  const cennikiBezLustra = r.cenniki.filter((c) => c.source === 'WFIRMA' && !hasWfirma)
  const pusteGrupy = r.cenniki.filter((c) => c.source === 'WFIRMA' && c.lastReadAt && c.cen === 0)

  return (
    <>
      <ToastZAdresuZapisu komunikaty={KOMUNIKATY} />
      <header className="page-head">
        <div>
          <h1>Ceny w kanałach</h1>
          <div className="sub">
            <Link href="/produkty">← Produkty</Link> · jaka cena powinna być w każdej ofercie i gdzie kanał ma inną. Ceny do kanału wysyłamy tylko na kontach z włączonym „Wysyłaj ceny z Kompletora”; promocji sklepu nie zmieniamy.
          </div>
        </div>
        <div className="np-head-actions">
          {canEdit && hasWfirma && (
            <form action={odswiezZWfirmy}>
              <Przycisk type="submit" title="Zleca odczyt stanów i cen z wFirmy teraz (ten sam co nocny); nowe ceny pojawią się w ciągu kilku minut">
                Odśwież z wFirmy
              </Przycisk>
            </form>
          )}
          <a className={klasyPrzycisku()} href={eksport} download>
            Pobierz XLSX
          </a>
        </div>
      </header>

      {bladCen > 0 && (
        <Baner ton="blad" tytul="Ceny z wFirmy nie zapisały się przy ostatnim odczycie.">
          Stany są aktualne, ale ceny, których odczyt nie potwierdził, mają status „cena nieaktualna”. Szczegóły w powiadomieniach; kolejny odczyt bez błędów zamknie powiadomienie.
        </Baner>
      )}
      {cennikiBezLustra.length > 0 && (
        <Baner ton="ostrzezenie" tytul="Ceny z wFirmy się nie odświeżą.">
          Cennik {cennikiBezLustra.map((c) => `„${c.name}”`).join(', ')} czyta grupę cen z wFirmy, a ta firma prowadzi stany w Kompletorze, więc pełnego odczytu z wFirmy nie ma i ceny zostają takie, jakie były. Załóż cennik „wpisane w Kompletorze” albo przełącz „Kto prowadzi stan magazynu” na lustro wFirmy (Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży).
        </Baner>
      )}

      <Karta tytul="Podsumowanie" akcje={<span className="muted small">{int(p.wszystkie)} aktywnych ofert{konto ? ' na wybranym koncie' : ''}</span>}>
        <ul className="chips cn-podsum">
          {STATUSY.filter((s) => p[s] > 0 || s === 'ROZNICA' || s === 'ZGODNA').map((s) => (
            <li key={s}>
              <Link className={TON[s] ?? 'chip'} href={linkFiltru(s)}>
                {STATUS_OPIS[s]}: {int(p[s])}
              </Link>
            </li>
          ))}
          {p.promocje > 0 && <li className="chip amber">promocja w kanale: {int(p.promocje)}</li>}
        </ul>
      </Karta>

      <Karta id="cenniki" tytul="Cenniki" opis="Firma może mieć kilka, np. detaliczny i hurtowy; każde konto kanału wskazuje swój." className="pr-mt">
        {r.cenniki.length === 0 ? (
          <PustyStan tytul="Brak cenników">{canEdit ? `Dodaj pierwszy niżej${hasWfirma ? ', np. „Detaliczny” z grupy cen „detaliczna” w wFirmie' : ''}.` : 'Cenniki zakłada osoba z uprawnieniem do dodawania produktów.'}</PustyStan>
        ) : (
          <table className="tbl cards">
            <thead>
              <tr>
                <th>Cennik</th>
                <th>Skąd ceny</th>
                <th>Cen</th>
                <th>Ostatni odczyt</th>
                {canEdit && <th aria-label="Akcje" />}
              </tr>
            </thead>
            <tbody>
              {r.cenniki.map((c) => (
                <tr key={c.id}>
                  <td data-label="Cennik">
                    {c.name} <span className="muted small mono">{c.key}</span>
                  </td>
                  <td data-label="Skąd ceny">{skadCeny(c)}</td>
                  <td data-label="Cen">{int(c.cen)}</td>
                  <td data-label="Ostatni odczyt">{c.source === 'WFIRMA' ? (c.lastReadAt ? when(c.lastReadAt, now) : 'jeszcze nie odczytany') : '—'}</td>
                  {canEdit && (
                    <td data-label="">
                      <PrzyciskLink href={`${ADRES}?zmien=${c.id}#cenniki`} rozmiar="sm" wariant="cichy">
                        Zmień
                      </PrzyciskLink>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {pusteGrupy.length > 0 && (
          <p className="muted small">
            Cennik {pusteGrupy.map((c) => `„${c.name}”`).join(', ')} po odczycie z wFirmy nie ma żadnej ceny: wFirma nie ma grupy cen o tej nazwie albo żaden towar nie ma w niej ceny. Popraw nazwę grupy przyciskiem „Zmień”.
          </p>
        )}
        {canEdit && zmien && (
          <div className="cn-panel">
            <h3>Zmień cennik „{zmien.name}”</h3>
            <form action={zmienCennikAkcja} className="filters cn-form">
              <input type="hidden" name="id" value={zmien.id} />
              <PoleTekstowe id="cn-z-nazwa" name="nazwa" etykieta="Nazwa" required maxLength={80} defaultValue={zmien.name} />
              {zmien.source === 'WFIRMA' ? (
                <PoleTekstowe id="cn-z-grupa" name="grupa" etykieta="Grupa cen w wFirmie" required maxLength={60} defaultValue={zmien.wfirmaPriceName ?? ''} list="cn-grupy" pomoc="Po zmianie grupy ceny są nieaktualne do kolejnego odczytu." />
              ) : (
                <PoleTekstowe id="cn-z-waluta" name="waluta" etykieta="Waluta" maxLength={3} defaultValue={zmien.currency} className="cn-waluta" />
              )}
              <Przycisk type="submit" wariant="glowny">
                Zapisz
              </Przycisk>
              <PrzyciskLink href={`${ADRES}#cenniki`} wariant="cichy">
                Anuluj
              </PrzyciskLink>
            </form>
            <form action={usunCennikAkcja} className="cn-usun">
              <input type="hidden" name="id" value={zmien.id} />
              <Przycisk type="submit" wariant="niebezpieczny" rozmiar="sm">
                Usuń cennik
              </Przycisk>
              <span className="muted small">razem z jego cenami ({int(zmien.cen)}); cennika wskazanego przez konto nie da się usunąć</span>
            </form>
          </div>
        )}
        {canEdit && (
          <div className="cn-panel">
            <h3>Nowy cennik</h3>
            <form action={dodajCennik} className="filters cn-form">
              <PoleTekstowe id="cn-nazwa" name="nazwa" etykieta="Nazwa" required maxLength={80} placeholder="Hurtowy" />
              <PoleTekstowe id="cn-klucz" name="klucz" etykieta="Klucz" required maxLength={40} pattern="[a-z0-9][a-z0-9\-]*" placeholder="hurtowy" />
              <Wybor
                id="cn-zrodlo"
                name="zrodlo"
                etykieta="Skąd ceny"
                defaultValue={hasWfirma ? 'WFIRMA' : 'KOMPLETOR'}
                opcje={[...(hasWfirma ? [{ wartosc: 'WFIRMA', etykieta: 'z wFirmy (grupa cen)' }] : []), { wartosc: 'KOMPLETOR', etykieta: 'wpisane w Kompletorze' }]}
              />
              {hasWfirma && <PoleTekstowe id="cn-grupa" name="grupa" etykieta="Grupa cen w wFirmie" maxLength={60} placeholder="hurtowa" list="cn-grupy" opcjonalne />}
              <PoleTekstowe id="cn-waluta" name="waluta" etykieta="Waluta" maxLength={3} placeholder="PLN" className="cn-waluta" opcjonalne />
              <Przycisk type="submit" wariant="glowny">
                Dodaj cennik
              </Przycisk>
            </form>
            <datalist id="cn-grupy">
              {grupy.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
            <p className="muted small cn-uwaga">
              {hasWfirma
                ? grupy.length
                  ? `Grupy cen z ostatniego odczytu wFirmy: ${grupy.join(', ')}. Cennik z wFirmy jest w PLN; waluta dotyczy cennika wpisanego w Kompletorze.`
                  : 'Nazwy grup cen z wFirmy pokażą się tu po pierwszym pełnym odczycie („Odśwież z wFirmy”). Cennik z wFirmy jest w PLN.'
                : 'Cennik z wFirmy jest niedostępny: ta firma prowadzi stany w Kompletorze, więc pełnego odczytu z wFirmy (a z nim cen) nie ma. Zostają ceny wpisane w Kompletorze.'}
            </p>
          </div>
        )}
      </Karta>

      <Karta tytul="Skąd cena w kanale" opis="Każde konto osobno; domyślnie kanał ma własne ceny." className="pr-mt">
        <table className="tbl cards">
          <thead>
            <tr>
              <th>Konto</th>
              <th>Źródło ceny</th>
              {canEdit && <th>Zmień</th>}
            </tr>
          </thead>
          <tbody>
            {r.konta.map((k, i) => (
              <tr key={k.key}>
                <td data-label="Konto">
                  {k.nazwa}
                  {k.waluty.some((w) => w !== 'PLN') && <div className="muted small">ceny w {k.waluty.join(', ')}</div>}
                </td>
                <td data-label="Źródło ceny">{k.opis}</td>
                {canEdit && (
                  <td data-label="Zmień">
                    <form action={zapiszRegulaKonta} className="filters cn-form cn-wiersz">
                      <input type="hidden" name="konto" value={k.key} />
                      <Wybor
                        id={`cn-k${i}-zrodlo`}
                        name="zrodlo"
                        etykieta="Źródło ceny"
                        defaultValue={k.priceListId ?? ''}
                        opcje={[{ wartosc: '', etykieta: 'nie ruszaj (kanał)' }, ...r.cenniki.map((c) => ({ wartosc: c.id, etykieta: `cennik ${c.name}${c.currency !== 'PLN' ? ` (${c.currency})` : ''}` }))]}
                      />
                      <PoleTekstowe id={`cn-k${i}-narzut`} name="narzut" etykieta="Narzut %" inputMode="decimal" placeholder="0" className="cn-narzut" defaultValue={k.regula.regula === 'NARZUT' && k.regula.narzutProc !== null ? String(k.regula.narzutProc).replace('.', ',') : ''} />
                      <Przycisk type="submit">Zapisz</Przycisk>
                    </form>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </Karta>

      <Karta
        id="wysylka"
        tytul="Wysyłka cen do kanałów"
        opis="Cena regularna ofert ze statusem „różnica” idzie do kanału sama po odczycie cen z wFirmy i po „Pobierz oferty”. Promocji nie zmieniamy."
        akcje={<span className="muted small">{ileWysyla ? `wysyła ${int(ileWysyla)} z ${int(wysylajace.length)} kont` : 'żadne konto nie wysyła cen'}</span>}
        className="pr-mt"
      >
        {wstrzymane && (
          <Baner ton="ostrzezenie" tytul="Wysyłka cen wstrzymana.">
            Powód: {wstrzymane}. Nic nie wyjdzie do kanałów, dopóki kolejny pełny odczyt z wFirmy nie zapisze cen bez błędu („Odśwież z wFirmy”).
          </Baner>
        )}
        <table className="tbl cards">
          <thead>
            <tr>
              <th>Konto</th>
              <th>Wysyłka cen</th>
            </tr>
          </thead>
          <tbody>
            {wysylajace.map((k) => (
              <tr key={k.key}>
                <td data-label="Konto">{k.nazwa}</td>
                <td data-label="Wysyłka cen">
                  <span className={k.powod ? 'chip' : 'chip leaf'}>{k.powod ? 'nie wysyła' : 'wysyła'}</span>
                  {k.powod && <span className="muted small"> · {k.powod}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small cn-uwaga">
          Wyłącznik „Wysyłaj ceny z Kompletora” jest na koncie: Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → konto → sekcja „Zapis do sklepu”. Zmiana o więcej niż {int(prog)}% ceny w kanale czeka na „Potwierdź”.
        </p>
        <div className="cn-panel">
          <div className="filters cn-form">
            <PrzyciskLink href={`${ADRES}?podglad=1#wysylka`} wariant={podglad ? 'cichy' : undefined}>
              {podglad ? 'Odśwież podgląd' : 'Podgląd wysyłki cen'}
            </PrzyciskLink>
            {canEdit && (
              <form action={wyslijCenyTeraz}>
                <PrzyciskPotwierdz
                  tytul="Wysłać ceny teraz?"
                  pytanie={`Ceny ofert „do wysłania” z podglądu pójdą do kanałów z włączonym wyłącznikiem cen (kont: ${int(ileWysyla)}). Zmiany ponad ${int(prog)}% bez potwierdzenia zostają.`}
                  tak="Wyślij ceny"
                  wariant="glowny"
                  powodWylaczenia={!ileWysyla ? 'Żadne konto nie ma włączonego „Wysyłaj ceny z Kompletora”' : wstrzymane ? 'Wysyłka cen jest wstrzymana' : undefined}
                >
                  Wyślij ceny teraz
                </PrzyciskPotwierdz>
              </form>
            )}
          </div>
          {canBezpieczniki && (
            <form action={zapiszProgCen} className="filters cn-form">
              <PoleTekstowe id="cn-prog" name="prog" etykieta="Próg zmiany ceny (%)" inputMode="numeric" defaultValue={String(prog)} className="cn-kwota" pomoc="Większa zmiana czeka na „Potwierdź” (1–100)." />
              <PoleTekstowe id="cn-dolna" name="dolna" etykieta="Dolna granica obniżki (%)" inputMode="numeric" defaultValue={String(ustCen.dolnaGranica)} className="cn-kwota" pomoc="Nowa cena niższa niż ten procent ceny w kanale zawsze czeka na „Potwierdź”." />
              <Przycisk type="submit">Zapisz</Przycisk>
            </form>
          )}
        </div>
        {plan && (
          <div className="cn-panel">
            <h3>Podgląd wysyłki cen</h3>
            <p className="small">
              Do wysłania: <b>{int(plan.doWyslania)}</b> ofert, suma zmian{' '}
              <b>
                <SumaZmian plan={plan} />
              </b>
              . Czeka na potwierdzenie: <b>{int(plan.doPotwierdzenia)}</b>. Pominięte: {int(plan.pozycje.filter((x) => x.decyzja === 'POMIN').length)}.
              {plan.wstrzymane ? ' Teraz nic nie wyjdzie: wysyłka wstrzymana.' : ''} Podgląd niczego nie wysyła.
            </p>
            {plan.pozycje.length === 0 ? (
              <PustyStan tytul="Nic do wysłania">{ileWysyla ? 'Ceny w kanałach zgadzają się z cennikami kont, które wysyłają ceny.' : 'Żadne konto nie wysyła cen.'}</PustyStan>
            ) : (
              <table className="tbl cards">
                <thead>
                  <tr>
                    <th>Oferta</th>
                    <th>Produkt</th>
                    <th>W kanale</th>
                    <th>Nowa cena</th>
                    <th>Zmiana</th>
                    <th>Decyzja</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.pozycje.slice(0, PLAN_NA_EKRANIE).map((x) => (
                    <tr key={`${x.konto}|${x.externalId}`} className={x.decyzja === 'DO_POTWIERDZENIA' ? 'row-warn' : undefined}>
                      <td data-label="Oferta">
                        {wysylajace.find((k) => k.key === x.konto)?.nazwa ?? x.konto} <span className="mono small">{x.externalId}</span>
                      </td>
                      <td data-label="Produkt">
                        <span className="mono">{x.sku}</span> · {x.produkt}
                      </td>
                      <td data-label="W kanale">{x.cenaKanaluGr === null ? '—' : money(x.cenaKanaluGr / 100, x.waluta)}</td>
                      <td data-label="Nowa cena">{money(x.nowaGr / 100, x.waluta)}</td>
                      <td data-label="Zmiana">{String(x.zmianaProc).replace('.', ',')}%</td>
                      <td data-label="Decyzja">
                        <span className={DECYZJA_TON[x.decyzja]}>{DECYZJA_OPIS[x.decyzja]}</span>
                        {x.powod && <div className="muted small">{x.powod}</div>}
                        {canEdit && x.decyzja === 'DO_POTWIERDZENIA' && (
                          <form action={potwierdzCene} className="cn-potwierdz">
                            <input type="hidden" name="konto" value={x.konto} />
                            <input type="hidden" name="numer" value={x.externalId} />
                            <input type="hidden" name="gr" value={x.nowaGr} />
                            <PrzyciskPotwierdz
                              tytul="Potwierdzić nową cenę?"
                              pytanie={`Oferta ${x.externalId}: ${x.cenaKanaluGr === null ? '—' : money(x.cenaKanaluGr / 100, x.waluta)} → ${money(x.nowaGr / 100, x.waluta)} (zmiana ${String(x.zmianaProc).replace('.', ',')}%). Cena pójdzie przy najbliższej wysyłce.`}
                              tak="Potwierdź"
                              rozmiar="sm"
                            >
                              Potwierdź
                            </PrzyciskPotwierdz>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {plan.pozycje.length > PLAN_NA_EKRANIE && <p className="muted small cn-uwaga">Pokazane pierwsze {int(PLAN_NA_EKRANIE)} z {int(plan.pozycje.length)} pozycji; liczby wyżej obejmują wszystkie.</p>}
            {plan.obcieto && <p className="muted small cn-uwaga">Raport ofert jest ucięty do limitu; reszta ofert pójdzie w kolejnych przebiegach.</p>}
          </div>
        )}
      </Karta>

      <Karta id="oferty" tytul="Oferty" akcje={<span className="muted small">{int(r.wiersze.length)}{r.obcieto ? ' · lista ucięta, wybierz konto' : ''}</span>} className="pr-mt">
        <form className="filters cn-form" method="get" action={`${ADRES}#oferty`}>
          <PoleTekstowe id="cn-szukaj" name="szukaj" etykieta="Szukaj" defaultValue={szukaj} placeholder="nazwa, SKU albo numer oferty" type="search" className="cn-szukaj" />
          <Wybor id="cn-f-konto" name="konto" etykieta="Konto" defaultValue={konto ?? ''} opcje={[{ wartosc: '', etykieta: 'wszystkie' }, ...r.konta.map((k) => ({ wartosc: k.key, etykieta: k.nazwa }))]} />
          <Wybor id="cn-f-status" name="status" etykieta="Status" defaultValue={filtr} opcje={[{ wartosc: '', etykieta: 'wszystkie' }, ...STATUSY.map((s) => ({ wartosc: s, etykieta: STATUS_OPIS[s] })), { wartosc: 'reczne', etykieta: 'tylko ceny ręczne' }]} />
          <Przycisk type="submit" wariant="glowny">
            Pokaż
          </Przycisk>
          {(konto || filtr || szukaj) && (
            <PrzyciskLink href={`${ADRES}#oferty`} wariant="cichy">
              Wyczyść
            </PrzyciskLink>
          )}
        </form>
        {r.wiersze.length === 0 ? (
          <PustyStan tytul="Brak ofert w tym widoku">Ceny w kanale pochodzą z „Pobierz oferty” w ustawieniach konta.</PustyStan>
        ) : (
          <>
            <table className="tbl cards">
              <thead>
                <tr>
                  <th>Oferta</th>
                  <th>Produkt</th>
                  <th>W kanale</th>
                  <th>Wg Kompletora</th>
                  <th>Różnica</th>
                  <th>Skąd cena</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {naStronie.map((w) => (
                  <tr key={w.offerId} className={w.status === 'ROZNICA' ? 'row-alert' : w.promocja ? 'row-warn' : undefined}>
                    <td data-label="Oferta">
                      {w.kontoNazwa} <span className="mono small">{w.externalId}</span>
                      {canEdit && (
                        <div>
                          <Link className="small cn-reczna" href={`${ADRES}?${new URLSearchParams({ ...filtry, oferta: `${w.konto}|${w.externalId}` })}#reczne`}>
                            cena ręczna
                          </Link>
                        </div>
                      )}
                    </td>
                    <td data-label="Produkt">
                      <span className="mono">{w.sku}</span> · <Link href={`/produkty/${w.productId}`}>{w.produkt}</Link>
                    </td>
                    <td data-label="W kanale">
                      {w.cenaKanaluGr === null ? '—' : money(w.cenaKanaluGr / 100, w.walutaKanalu)}
                      {w.kanalOdczytAt && <div className="muted small">odczyt {when(w.kanalOdczytAt, now)}</div>}
                    </td>
                    <td data-label="Wg Kompletora">{zl(w.oczekiwanaGr)}</td>
                    <td data-label="Różnica">{w.roznicaGr === null ? '—' : `${w.roznicaGr > 0 ? '+' : ''}${zl(w.roznicaGr)}${w.roznicaProc === null ? '' : ` (${String(w.roznicaProc).replace('.', ',')}%)`}`}</td>
                    <td data-label="Skąd cena">
                      {w.zrodloOpis}
                      {w.cenaOdczytAt && <div className="muted small">odświeżona {when(w.cenaOdczytAt, now)}</div>}
                    </td>
                    <td data-label="Status">
                      <Status w={w} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Paginacja strona={strona} ile={ile} razem={r.wiersze.length} adres={{ sciezka: ADRES, parametry: filtry }} />
          </>
        )}
      </Karta>

      {canEdit && (
        <Karta id="reczne" tytul="Ceny wpisane ręcznie" opis="Cena brutto większa od zera; pusta kwota usuwa cenę." className="pr-mt">
          {r.cenniki.some((c) => c.source === 'KOMPLETOR') && (
            <div className="cn-panel cn-panel-pierwszy">
              <h3>Cena produktu w cenniku</h3>
              <form action={zapiszCeneWCenniku} className="filters cn-form">
                <Wybor id="cn-r-cennik" name="cennik" etykieta="Cennik" opcje={r.cenniki.filter((c) => c.source === 'KOMPLETOR').map((c) => ({ wartosc: c.id, etykieta: c.name }))} />
                <PoleTekstowe id="cn-r-sku" name="sku" etykieta="SKU" required maxLength={100} />
                <PoleTekstowe id="cn-r-cena" name="cena" etykieta="Cena brutto" inputMode="decimal" placeholder="19,90" className="cn-kwota" />
                <Przycisk type="submit" wariant="glowny">
                  Zapisz cenę w cenniku
                </Przycisk>
              </form>
            </div>
          )}
          <div className="cn-panel">
            <h3>Cena ręczna oferty</h3>
            <form action={zapiszCeneOferty} className="filters cn-form">
              <Wybor id="cn-o-konto" name="konto" etykieta="Konto" required defaultValue={ofKonto} opcje={[{ wartosc: '', etykieta: 'wybierz konto' }, ...r.konta.map((k) => ({ wartosc: k.key, etykieta: k.nazwa }))]} />
              <PoleTekstowe id="cn-o-numer" name="numer" etykieta="Numer oferty" required maxLength={100} defaultValue={ofNumer} />
              <PoleTekstowe id="cn-o-cena" name="cena" etykieta="Cena brutto" inputMode="decimal" placeholder="19,90" className="cn-kwota" />
              <Przycisk type="submit" wariant="glowny">
                Zapisz cenę oferty
              </Przycisk>
            </form>
            <p className="muted small cn-uwaga">
              Cena ręczna oferty wygrywa z cennikiem konta (np. jedna oferta Allegro w innej cenie). Ustawione ceny ręczne: filtr statusu „tylko ceny ręczne”. Ceny z wFirmy zmieniasz w wFirmie.
            </p>
          </div>
        </Karta>
      )}
    </>
  )
}
