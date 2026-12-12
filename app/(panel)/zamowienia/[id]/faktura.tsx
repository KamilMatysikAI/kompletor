import { FAKTUROWNIA_KEY } from '@/lib/fakturownia/ustawienia'
import Link from 'next/link'
import { BEZ_KOMPLETU_PO_FAKTURZE } from '@/lib/rdzen/komplet-po-fakturze'
import { Baner, ListaOpisowa, Odznaka, PrzyciskLink, Sekcja } from '@/app/ui'
import { ustawieniaDokumentowFirmy } from '@/lib/dokumenty/firma'
import { ETYKIETA_MOMENTU, momentDlaZrodla, walutaZamowieniaWlaczona } from '@/lib/dokumenty/ustawienia'
import type { DaneKarty } from '@/lib/karta/dane'
import { stanFaktury } from '@/lib/karta/stan-faktury'
import type { PanelContext } from '@/lib/panel/kontekst'
import { fakturaZBl } from '@/lib/rdzen/faktura-bl'
import { money } from '@/lib/panel/format'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { walutaCzekaNaPonowienie } from '@/lib/rdzen/waluta'
import { zrodloStanu } from '@/lib/rdzen/zrodlo-stanu'
import { DokumentWystawiony } from './dokument-wystawiony'
import { BlokFakturyKsef } from './faktura-ksef'
import { OdswiezajFakture } from './odswiezaj-fakture'

/** Ostatni błąd faktury bieżącej paczki dla obsługi (komunikat programu do faktur, bez danych klienta). */
function ostatniBlad(d: Pick<DaneKarty, 'o'>): string | null {
  const ost = d.o.invoices.filter((i) => i.packageNo === d.o.packageNo && i.state === 'FAILED').at(-1)
  return ost?.lastError ?? flagsOf(d.o).lastError ?? null
}

export async function Faktura({ d, ctx, zk }: { d: DaneKarty; ctx: PanelContext; zk?: { numer?: string | null; pdf: boolean } }) {
  if (zk) {
    const pokazPdf = zk.pdf && ctx.permissions.has('zamowienia.faktury') && ctx.permissions.has('klienci.dane')
    return (
      <Sekcja tytul="Dokument sprzedaży" id="dokument" akcje={pokazPdf ?
        <PrzyciskLink href={`/api/wydruki/faktura?z=${d.o.id}`} wariant="drugorzedny" rozmiar="sm" target="_blank" rel="noopener" prefetch={false}>PDF dokumentu</PrzyciskLink> : undefined}>
        <ListaOpisowa pozycje={[
          { etykieta: 'Fakturownia', wartosc: zk.numer ?? (d.o.status === 'ANULOWANE' ? 'Zamówienie anulowane' : 'Po spakowaniu całości i pobraniu etykiety z numerem przesyłki') },
          { etykieta: 'PDF', wartosc: zk.pdf ? 'Zapisany w zamówieniu' : 'Brak załącznika' },
        ]} />
      </Sekcja>
    )
  }
  const u = await ustawieniaDokumentowFirmy(ctx.db)
  const ost = d.o.invoices.filter((i) => i.packageNo === d.o.packageNo).at(-1)
  const historyczna = ost?.program === 'wfirma'
  const wycofana = u.program === 'wfirma'
  // firma bez programu do faktur — zamówienie zamyka się bez dokumentu, bez bloku wFirmy i KSeF
  if (u.program === 'brak' && !ost)
    return (
      <Sekcja tytul="Dokument sprzedaży" id="dokument">
        <p className="small">
          Ta firma nie wystawia faktur z Kompletora: zamówienie zamyka się po wysyłce bez dokumentu. Program do faktur wybierasz w <Link href="/ustawienia/dokumenty">Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży</Link>.
        </p>
        <ListaOpisowa pozycje={[{ etykieta: 'Faktura na firmę', wartosc: d.o.wantInvoiceNip ? 'tak (klient prosi o fakturę: wystaw ją poza Kompletorem)' : 'nie' }]} />
      </Sekcja>
    )
  const zrodlo = await zrodloStanu(ctx.db)
  const m = momentDlaZrodla(zrodlo, u)
  // ta sama bramka co kolejka — fakturuje tylko zamówienia spakowane po chwili włączenia
  const od = u.fakturyWlaczone && u.fakturyWlaczoneOd ? new Date(u.fakturyWlaczoneOd) : null
  const spakowanePrzedWlaczeniem = !!od && d.o.status === 'SPAKOWANE' && !(await ctx.db.orderEvent.count({ where: { orderId: d.o.id, kind: 'SPAKOWANE', createdAt: { gte: od } } }))
  // zamówienie w obcej walucie z dokumentem spoza Kompletora (faktura z BaseLinkera albo dokument potwierdzony
  // przez biuro po wysyłce) pokazuje stan jak przed zmianą, bez „wystaw fakturę ręcznie”
  const dokumentPoza =
    d.waluta !== 'PLN' &&
    ((await fakturaZBl(ctx.db, d.o)) !== null ||
      ((d.o.status === 'WYSLANE' || d.o.status === 'ODEBRANE') && (await ctx.db.orderEvent.count({ where: { orderId: d.o.id, kind: 'DOKUMENT_WYSTAWIONY_RECZNIE' } })) > 0))
  const settings = (await ctx.db.organization.findFirst({ select: { settings: true } }))?.settings ?? null
  // „Faktury w walucie zamówienia” włączone = obca waluta idzie zwykłą drogą (bez „wystaw ręcznie”); zamówienie
  // sprzed włączenia (ze śladem blokady albo bez, reguła w lib/rdzen/waluta.ts) czeka na „Ponów fakturę”
  const walutaWfirmy = d.waluta !== 'PLN' && walutaZamowieniaWlaczona(settings)
  const walutaZatrzymana = walutaWfirmy && (await walutaCzekaNaPonowienie(ctx.db, d.o))
  const s = stanFaktury(d, ETYKIETA_MOMENTU[m.wystawiajPrzy], m, {
    spakowanePrzedWlaczeniem,
    // ta sama bramka co kolejka: bez włączenia (i jego chwili) żadna faktura nie powstanie, a przy stanie w programie do
    // faktur faktura z rozchodem idzie tylko ze statusu „Spakowane”
    wystawianieWylaczone: !u.fakturyWlaczone || !u.fakturyWlaczoneOd,
    tylkoSpakowane: zrodlo === 'WFIRMA',
    ...(d.waluta !== 'PLN' ? (walutaWfirmy ? { dokumentPoza, ...(walutaZatrzymana ? { walutaZatrzymana: d.waluta } : {}) } : { obcaWaluta: d.waluta, dokumentPoza }) : {}),
  })
  const blad = s.blad ? ostatniBlad(d) : null
  const mozeFaktury = ctx.permissions.has('zamowienia.faktury')
  const pdf = s.wystawiona && ost?.wfirmaDocId && !historyczna
  // wysłane bez dokumentu (lustro wFirmy) — biuro potwierdza ręcznie wystawiony dokument; „Wyszedł komplet” po fakturze
  // ma własną drogę (dofakturowanie i „Poprawione w wFirmie”), więc tu go nie ma
  const ruchyBez = await ctx.db.pendingMovement.findMany({ where: { orderId: d.o.id, type: 'ISSUED_WITHOUT_DOCUMENT', state: 'MANUAL', ...BEZ_KOMPLETU_PO_FAKTURZE }, select: { sentAt: true, idempotencyKey: true } })
  const bezDokumentu = ruchyBez.length
  const alertyWz = bezDokumentu
    ? await ctx.db.alert.findMany({ where: { ref: d.o.id, closedAt: null, kind: { in: ['WZ_BLAD', 'WZ_NIEWIADOMA'] } }, orderBy: { createdAt: 'desc' }, take: 3, select: { id: true, kind: true, message: true } })
    : []
  const akcje = (
    <>
      {pdf ? (
        mozeFaktury && ctx.permissions.has('klienci.dane') ? (
          <PrzyciskLink href={`/api/wydruki/faktura?z=${d.o.id}`} wariant="drugorzedny" rozmiar="sm" target="_blank" rel="noopener" prefetch={false}>
            {ost?.program === FAKTUROWNIA_KEY ? 'PDF dokumentu' : 'PDF faktury'}
          </PrzyciskLink>
        ) : (
          <span className="muted small">PDF: brak uprawnienia do faktur i danych klienta</span>
        )
      ) : null}
      {bezDokumentu ? <DokumentWystawiony orderId={d.o.id} powodWylaczenia={!mozeFaktury ? 'Brak uprawnienia „Faktura na karcie zamówienia”' : null} /> : null}
    </>
  )
  // kwota, waluta i kurs faktury z odczytu wFirmy po wystawieniu (ślad FAKTURA_WALUTA z adaptera zapisu)
  const sladWaluty =
    historyczna && d.waluta !== 'PLN' && s.wystawiona && ost?.wfirmaDocId
      ? ((await ctx.db.orderEvent.findFirst({ where: { orderId: d.o.id, kind: 'FAKTURA_WALUTA', data: { path: ['docId'], equals: ost.wfirmaDocId } }, orderBy: { createdAt: 'desc' }, select: { data: true } }))?.data as { waluta?: string; bruttoGr?: number | null; kurs?: number | null; dataKursu?: string | null; tabela?: string | null } | null | undefined)
      : null
  const walutaFaktury = historyczna && d.waluta !== 'PLN'
    ? sladWaluty && typeof sladWaluty.bruttoGr === 'number'
      ? `${money(sladWaluty.bruttoGr / 100, sladWaluty.waluta ?? d.waluta)}${sladWaluty.kurs ? `, kurs NBP ${String(sladWaluty.kurs).replace('.', ',')} zł${sladWaluty.dataKursu ? ` z ${sladWaluty.dataKursu}` : ''}${sladWaluty.tabela ? ` (tabela ${sladWaluty.tabela})` : ''}` : ''}`
      : `${d.waluta}, kurs średni NBP dobiera wFirma${s.wystawiona ? ' (sprawdź na fakturze w wFirmie)' : ''}`
    : null
  const pozycje = [
    {
      etykieta: 'Faktura',
      wartosc: (
        <>
          <Odznaka ton={s.ton} className="kz-zawijaj">
            {wycofana && !s.wystawiona ? 'wFirma wycofana' : s.tekst}
          </Odznaka>
          {ost && ost.attemptNo > 1 ? <span className="muted small"> · próba {ost.attemptNo}</span> : null}
        </>
      ),
    },
    ...(blad ? [{ etykieta: 'Powód', wartosc: <span className="small">{blad}</span> }] : []),
    ...(s.numer ? [{ etykieta: 'Numer', wartosc: <span className="mono">{s.numer}</span> }] : []),
    ...(historyczna && s.wystawiona ? [{ etykieta: 'PDF', wartosc: 'Oryginał w archiwum wFirmy' }] : []),
    ...(walutaFaktury ? [{ etykieta: s.wystawiona && sladWaluty ? 'Kwota faktury' : 'Waluta faktury', wartosc: <span className="small">{walutaFaktury}</span> }] : []),
    { etykieta: 'Faktura na firmę', wartosc: d.o.wantInvoiceNip ? 'tak' : 'nie' },
    { etykieta: 'Kiedy powstaje', wartosc: `${ETYKIETA_MOMENTU[m.wystawiajPrzy]}${m.tylkoNaZadanie ? ', tylko gdy klient prosi o fakturę' : ''}` },
  ]
  return (
    <Sekcja tytul="Dokument sprzedaży" id="dokument" akcje={pdf || bezDokumentu ? akcje : undefined}>
      {wycofana && (
        <Baner ton="info">
          Wybierz nowy program w <Link href="/ustawienia/dokumenty">ustawieniach dokumentów sprzedaży</Link>.
        </Baner>
      )}
      {bezDokumentu ? (
        <Baner ton={alertyWz.length ? 'blad' : 'info'} tytul="Wysłane bez dokumentu w wFirmie">
          {alertyWz.length
            ? alertyWz.map((a) => <p key={a.id}>{a.message}</p>)
            : 'Zamówienie wyszło bez faktury i WZ. Gdy uzupełnisz dokument w swoim programie, kliknij „Dokument wystawiony”.'}
        </Baner>
      ) : null}
      {!wycofana && !historyczna && (s.wToku || s.tekst === 'W kolejce') ? <OdswiezajFakture /> : null}
      <ListaOpisowa pozycje={pozycje} />
      <BlokFakturyKsef ctx={ctx} orderId={d.o.id} />
    </Sekcja>
  )
}
