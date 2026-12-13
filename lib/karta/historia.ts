// Historia zmian na karcie zamówienia: zdarzenia zamówienia (`OrderEvent`) i dziennik zmian (`AuditLog`
// zamówienia i jego pozycji) na jednej osi czasu, nowsze wyżej. Opisy po ludzku (`eventLabel`), autor imieniem albo
// „system”. Bez danych klienta: z dziennika bierzemy tylko wpisy z listy `AUDYT_KARTY` i pokazujemy własny opis, nigdy
// surowych wartości; wpisów dziennika podglądów danych klienta (KLIENT_PODGLAD) tu nie ma (Ustawienia → Dane klientów).
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '@/lib/db'
import { USUNIECIE_AUDIT } from '@/lib/klienci/retencja'
import { ZAPIS_AUDIT } from '@/lib/klienci/zapis'
import type { Carrier, OrderStatus, ShippingModule } from '@prisma/client'
import { CARRIER_LABEL, eventLabel, STATUS_LABEL } from '@/lib/panel/format'
import { NAZWA_MODULU } from '@/lib/rdzen/przewoznicy'
import { nazwyOsobFirmy } from '@/lib/panel/ustawienia-rezerwacji'
import { AUDIT_PODZIAL, AUDIT_POZYCJA } from '@/lib/rdzen/edycja'
import { AUDIT_PLATNOSC } from './platnosci'
import { OPIS_STANU_DROGI } from '@/lib/wysylka/stany-przesylki'
import { jestRodzajDodatkowej, NAZWA_RODZAJU } from '@/lib/wysylka/dodatkowa'
import { opisZatrzymaniaSciezki } from '@/lib/rdzen/sciezka'
import { opisTowaruUzupelnionego, TOWAR_UZUPELNIONY } from '@/lib/rdzen/towar-uzupelniony'
import { wiadomosciZamowienia } from '@/lib/wiadomosci/lista'

type Db = PrismaClient

/** Wpisy dziennika zmian, które karta pokazuje (opis własny, bez wartości). */
export const AUDYT_KARTY: Record<string, string> = {
  [AUDIT_POZYCJA]: 'Zmiana pozycji w Kompletorze',
  [AUDIT_PODZIAL]: 'Podział zamówienia',
  [AUDIT_PLATNOSC]: 'Zapis płatności',
  [ZAPIS_AUDIT]: 'Dane klienta zapisane',
  [USUNIECIE_AUDIT]: 'Dane klienta usunięte',
}

export interface WpisHistorii {
  id: string
  kiedy: Date
  opis: string
  /** Imię osoby, „system” albo nazwa toru (biuro, magazyn) dla starszych wpisów. */
  kto: string
  czlowiek: boolean
  zrodlo: 'ZDARZENIE' | 'DZIENNIK'
}

/** Autor wpisu: osoba (`user:<id>`), stare tory panelu i stanowiska, reszta = system (techniczne id nie trafiają na ekran). */
export function autor(actorId: string, nazwy: ReadonlyMap<string, string>): { kto: string; czlowiek: boolean } {
  if (actorId.startsWith('user:')) return { kto: nazwy.get(actorId.slice(5)) ?? 'użytkownik', czlowiek: true }
  if (actorId === 'panel') return { kto: 'biuro', czlowiek: true }
  if (actorId === 'pakowanie') return { kto: 'magazyn', czlowiek: true }
  return { kto: 'system', czlowiek: false }
}

/** Nazwy pól danych klienta w zdarzeniu DANE_KLIENTA_ZMIENIONE (lib/klienci/edycja-danych.ts); spoza listy = pominięte. */
/** Rodzaj danych do faktury po zmianie na karcie; inna wartość nie trafia na ekran. */
const RODZAJ_FAKTURY: Record<string, string> = { BRAK: 'rodzaj: bez danych do faktury', IMIENNA: 'rodzaj: faktura imienna (bez NIP-u)', FIRMA: 'rodzaj: faktura na firmę (NIP)' }

const POLE_DANYCH: Record<string, string> = {
  nabywca_imie_nazwisko: 'imię i nazwisko',
  nabywca_firma: 'firma',
  telefon: 'telefon',
  email: 'e-mail',
  faktura_nazwa: 'nazwa',
  faktura_nip: 'NIP',
  faktura_ulica: 'ulica',
  faktura_kod_pocztowy: 'kod pocztowy',
  faktura_miasto: 'miasto',
}

/** Opis zdarzenia z danymi bez wartości osobowych: ilość przy zmianie, numer paczki przy podziale. */
export function opisZdarzenia(kind: string, data: unknown, nazwy: ReadonlyMap<string, string> = new Map()): string {
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  // przejęcie okna pakowania; kto przejął = autor wpisu, tu od kogo i od której godziny pakował
  if (kind === 'PAKOWANIE_PRZEJETE') {
    const od = typeof d['od'] === 'string' ? (nazwy.get(d['od']) ?? 'inna osoba') : 'inna osoba'
    const t0 = typeof d['odGodz'] === 'string' ? new Date(d['odGodz']) : null
    const godz = t0 && !Number.isNaN(t0.getTime()) ? ` (pakowanie od ${t0.toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' })})` : ''
    return d['porzucone'] === true ? `Pakowanie przejęte z porzuconego okna: ${od}${godz}` : `Pakowanie przejęte od: ${od}${godz}`
  }
  if (kind === TOWAR_UZUPELNIONY) return opisTowaruUzupelnionego(d)
  if (kind === 'TERMINY_SKROCONE' && typeof d['zTerminu'] === 'string' && typeof d['naTermin'] === 'string') {
    const f = (s: string) => new Date(s).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    return `${eventLabel(kind)}: anulowanie bez wpłaty ${f(d['zTerminu'])} → ${f(d['naTermin'])}${d['zapas'] === true ? ' (dzień roboczy zapasu od zastosowania)' : ''}`
  }
  const n = (k: string) => (typeof d[k] === 'number' ? (d[k] as number) : null)
  if (kind === 'TOWAR_ZWOLNIONY' && n('godzin') !== null) return `Towar zwolniony: płatność online nieudana albo nieukończona${n('godzin') ? `, minęły ${n('godzin')} h` : ''}. Zamówienie czeka na płatność.`
  if (kind === 'TOWAR_ZAREZERWOWANY_PONOWNIE' && n('short') !== null) return `${eventLabel(kind)}: zarezerwowano ${n('reserved') ?? 0} szt.${n('short') ? `, brakuje ${n('short')} szt. (lista braków)` : ''}`
  if (kind === 'ZMIANA_ILOSCI' && n('z') !== null && n('na') !== null) return `${eventLabel(kind)}: ${n('z')} → ${n('na')}`
  // zmiana ceny brutto i VAT pozycji (kwoty i stawki, bez danych klienta)
  const t = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : null)
  if (kind === 'ZMIANA_CENY') {
    const czesci: string[] = []
    // kwoty z przecinkiem jak w reszcie karty
    const kw = (k: string) => t(k)?.replace('.', ',') ?? '—'
    if (t('cenaZ') !== t('cenaNa')) czesci.push(`cena ${kw('cenaZ')} → ${kw('cenaNa')} zł`)
    if (t('vatZ') !== t('vatNa')) czesci.push(`VAT ${t('vatZ') ?? 'z katalogu'} → ${t('vatNa') ?? '—'}`)
    return czesci.length ? `${eventLabel(kind)}: ${czesci.join(', ')}` : eventLabel(kind)
  }
  // koszt dostawy zmieniony z karty: koszt i kwota zamówienia przed i po (kwoty, bez danych klienta)
  if (kind === 'ZMIANA_KOSZTU_WYSYLKI') {
    const kw = (k: string) => t(k)?.replace('.', ',') ?? 'nieustawiony'
    // kwota zamówienia bywa zapisana krótkimi kluczami (`z`/`na`, jak przy poprawce kwoty ze sklepu); bez obu nawias znika
    const sumaZ = t('sumaZ') ?? t('z')
    const sumaNa = t('sumaNa') ?? t('na')
    const suma = sumaZ && sumaNa ? ` (kwota zamówienia ${sumaZ.replace('.', ',')} → ${sumaNa.replace('.', ',')} zł)` : ''
    return `${eventLabel(kind)}: ${kw('kosztZ')} → ${kw('kosztNa')} zł${suma}`
  }
  // przeliczenie cen zamówień sprzed rozkładania rabatu (rabat i liczba pozycji, bez danych klienta)
  if (kind === 'RABAT_ROZLOZONY' && Array.isArray(d['pozycje'])) return `${eventLabel(kind)}: rabat ${t('rabat')?.replace('.', ',') ?? '—'} zł, pozycji ${(d['pozycje'] as unknown[]).length}`
  // zmiana sposobu wysyłki z karty: przewoźnik i moduł przed i po (bez adresu i punktu: te są w dzienniku podglądów)
  if (kind === 'SPOSOB_WYSYLKI_ZMIENIONY') {
    const usluga = (c: string | null, m: string | null) => {
      if (!c) return 'bez przewoźnika'
      const nazwa = CARRIER_LABEL[c as Carrier] ?? c
      const modul = m ? (NAZWA_MODULU[m as ShippingModule] ?? m) : null
      return modul && m !== 'BRAK' && c !== 'OSOBISTY' && modul !== nazwa ? `${nazwa} (${modul})` : nazwa
    }
    return `${eventLabel(kind)}: ${usluga(t('z'), t('zModulu'))} → ${usluga(t('na'), t('naModul'))}`
  }
  // dane kupującego albo do faktury poprawione na karcie: część i nazwy pól słowami (wartości tylko w zaszyfrowanym rekordzie)
  if (kind === 'DANE_KLIENTA_ZMIENIONE') {
    const czesc = t('czesc') === 'KUPUJACY' ? 'kupujący' : t('czesc') === 'FAKTURA' ? 'dane do faktury' : null
    const pola = (Array.isArray(d['pola']) ? (d['pola'] as unknown[]) : [])
      .map((p) =>
        p === 'faktura_na_firme'
          ? d['naFirme'] === true
            ? 'faktura na firmę: tak'
            : d['naFirme'] === false
              ? 'faktura na firmę: nie'
              : 'faktura na firmę'
          : p === 'faktura_rodzaj'
            ? (RODZAJ_FAKTURY[t('rodzaj') ?? ''] ?? 'rodzaj danych do faktury')
            : typeof p === 'string'
              ? (POLE_DANYCH[p] ?? null)
              : null,
      )
      .filter((p): p is string => !!p)
    if (!czesc) return eventLabel(kind)
    return pola.length ? `${eventLabel(kind)}, ${czesc}: ${pola.join(', ')}` : `${eventLabel(kind)}, ${czesc}`
  }
  if (kind === 'KWOTA_Z_KANALU' && t('z') && t('na')) {
    const zl = (v: string) => `${v.replace('.', ',')} zł`
    const koszt = t('kosztZ') && t('kosztNa') ? `, wysyłka ${zl(t('kosztZ')!)} → ${zl(t('kosztNa')!)}` : ''
    return `${eventLabel(kind)}: ${zl(t('z')!)} → ${zl(t('na')!)}${koszt}`
  }
  // wpłata klienta przy nieopłaconym (kwota wpłaty i kwota zamówienia w walucie zamówienia, bez danych klienta)
  const wKwocie = (v: string) => `${v.replace('.', ',')} ${t('waluta') ?? 'zł'}`
  if ((kind === 'WPLATA_CZESCIOWA' || kind === 'NIEDOPLATA_PO_TERMINIE' || kind === 'PLATNOSC_PO_ANULOWANIU') && t('zamowienie')) {
    return `${eventLabel(kind)}: wpłata ${t('kwota') ? wKwocie(t('kwota')!) : 'bez kwoty w sklepie'} z ${wKwocie(t('zamowienie')!)}`
  }
  if (kind === 'ANULOWANE' && 'wplataDoZwrotu' in d) {
    return `${eventLabel(kind)}: wpłata klienta ${t('wplataDoZwrotu') ? wKwocie(t('wplataDoZwrotu')!) : '(kwota w sklepie)'} do zwrotu`
  }
  // ceny pozycji ze sklepu (numer pozycji w sklepie i ceny, bez danych klienta)
  if ((kind === 'CENA_Z_KANALU' || kind === 'CENA_W_KANALE_INNA') && Array.isArray(d['pozycje'])) {
    const zl = (v: unknown) => (typeof v === 'string' ? `${v.replace('.', ',')} zł` : '?')
    const p = (d['pozycje'] as Record<string, unknown>[]).slice(0, 10).map((x) => `pozycja ${String(x?.['pozycja'] ?? '?').slice(0, 40)} ${zl(x?.['z'])} → ${zl(x?.['na'])}`)
    if (p.length) return `${eventLabel(kind)}: ${p.join(', ')}`
  }
  // sposób dostawy z kanału (nazwa metody ze sklepu, bez adresu i punktu) i dobrany przewoźnik
  if (kind === 'DOSTAWA_Z_KANALU' && t('sposob')) {
    const c = t('przewoznik')
    const przewoznik = !c || c === 'BRAK' ? 'przewoźnika brak w regułach firmy' : `przewoźnik ${CARRIER_LABEL[c as Carrier] ?? c}`
    const st = t('status')
    return `${eventLabel(kind)}: ${t('sposob')!.slice(0, 120)}, ${przewoznik}${st ? `, status ${STATUS_LABEL[st as OrderStatus] ?? st}` : ''}`
  }
  // waluta zamówienia (kody walut i skąd zmiana, bez danych klienta)
  if (kind === 'WALUTA_ZMIENIONA' && t('z') && t('na')) {
    const skad = ({ kanal: 'ze sklepu', samonaprawa: 'ze sklepu (wyrównanie do kopii zamówienia)', uzupelnienie: 'uzupełniona po aktualizacji Kompletora' } as Record<string, string>)[t('zrodlo') ?? ''] ?? ''
    return `${eventLabel(kind)}: ${t('z')!.slice(0, 8)} → ${t('na')!.slice(0, 8)}${skad ? `, ${skad}` : ''}`
  }
  if (kind === 'KOSZT_WYSYLKI_ZE_SKLEPU' && t('kosztWysylki')) return `${eventLabel(kind)}: ${t('kosztWysylki')!.replace('.', ',')} zł`
  if ((kind === 'POZYCJA_DODANA' || kind === 'POZYCJA_USUNIETA') && n('qty') !== null) return `${eventLabel(kind)} (${n('qty')})`
  if ((kind === 'PODZIAL' || kind === 'PODZIAL_NOWA_PACZKA') && n('packageNo') !== null) return `${eventLabel(kind)}: paczka ${n('packageNo')}`
  // przyjmowanie zamówień Empiku — powód (numery pozycji i stała treść, bez danych klienta)
  if (kind.startsWith('EMPIK_') && typeof d['powod'] === 'string' && kind !== 'EMPIK_ZAAKCEPTOWALBYM') return `${eventLabel(kind)}: ${d['powod'].slice(0, 200)}`
  if (kind === 'EMPIK_PRZYJETE' && d['juzRozstrzygniete'] === true) return 'Empik: zamówienie było już rozstrzygnięte w Empiku (stan pozycji z odczytu)'
  if (kind.startsWith('EMPIK_') && Array.isArray(d['decyzje'])) {
    const odrzucone = (d['decyzje'] as { przyjeta?: unknown }[]).filter((x) => x?.przyjeta === false).length
    if (odrzucone) return `${eventLabel(kind)} (odrzucone pozycje: ${odrzucone})`
  }
  // „Zmień status” z karty: poprzedni i nowy status słowami oraz powód wpisany przez osobę
  if (kind === 'STATUS_RECZNIE') {
    const t = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '')
    const st = (k: string) => STATUS_LABEL[t(k) as OrderStatus] ?? t(k)
    return `${eventLabel(kind)}: ${st('z')} → ${st('na')}${d.odlozone ? ' (anulowanie czeka na fakturę)' : ''}${t('powod') ? `, powód: ${t('powod').slice(0, 300)}` : ''}`
  }
  // zmiana do przodu z całą ścieżką: skąd, dokąd, wykonane kroki, zatrzymanie i powód
  if (kind === 'STATUS_SCIEZKA') {
    const t = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '')
    const st = (k: string) => STATUS_LABEL[t(k) as OrderStatus] ?? t(k)
    const KROKI: Record<string, string> = { ZBIERANIE: 'zbieranie', ZEBRANE: 'zebrane', SPAKOWANIE: 'spakowanie', WYDANIE: 'wydanie', WYSLANE: 'wysłane', ODEBRANE: 'odebrane' }
    const kroki = Array.isArray(d['kroki']) ? (d['kroki'] as unknown[]).map((k) => KROKI[String(k)] ?? String(k)).join(', ') : ''
    const z = d['zatrzymanie'] && typeof d['zatrzymanie'] === 'object' ? (d['zatrzymanie'] as Record<string, unknown>) : null
    const stop = z && typeof z['powod'] === 'string' ? `; ${z['rodzaj'] === 'CZEKA' ? 'czeka' : 'zatrzymane'}: ${z['powod'].slice(0, 200)}` : ''
    const nazwa = t('nazwa') ? ` („${t('nazwa').slice(0, 60)}”)` : ''
    return `${d['dokonczenie'] === true ? `${eventLabel(kind)}, status firmy po dokończeniu przez automat` : eventLabel(kind)}: ${st('z')} → ${st('na')}, cel ${st('cel')}${nazwa}${kroki ? `; kroki: ${kroki}` : ''}${stop}${t('powod') ? `; powód: ${t('powod').slice(0, 300)}` : ''}`
  }
  // automatyczne akcje — „reguła X ustawiła Y”, „reguła X pominięta: powód” (nazwy reguł i statusów firmy)
  if (kind === 'AUTOMAT' || kind === 'AUTOMAT_POMINIETY') {
    const t = (k: string) => (typeof d[k] === 'string' ? (d[k] as string).slice(0, 120) : '')
    const r = t('nazwa') ? `Reguła „${t('nazwa')}”` : 'Automatyczna akcja'
    if (kind === 'AUTOMAT_POMINIETY') return `${r} pominięta: ${t('powod') || 'warunek niespełniony'}`
    if (d.krok === 'ustawStatus') return `${r} ustawiła status „${t('nazwaStatusu') || STATUS_LABEL[t('na') as OrderStatus] || t('na')}”${d.odlozone ? ' (anulowanie czeka na fakturę)' : ''}`
    if (d.krok === 'wyslijEmail') return `${r}: ${t('opis') || 'e-mail zaplanowany'}`
    if (d.krok === 'oznacz') return `${r}: ${d.wartosc === false ? 'gwiazdka zdjęta' : 'gwiazdka ustawiona'}`
    if (d.krok === 'anulujZamowienie') return `${r} anulowała zamówienie`
    return `${r} wykonana`
  }
  // ścieżka statusów (etykieta domyka pakowanie, ręczna zmiana z całą ścieżką) zatrzymana z powodem
  if (kind === 'SCIEZKA_ZATRZYMANA' && typeof d['powod'] === 'string') return opisZatrzymaniaSciezki(d)
  // decyzja osoby (Nie spakowano, przerwane zbieranie, cofnięcie) albo wyłączona procedura: automat tego zamówienia sam nie spakuje
  if (kind === 'SCIEZKA_WSTRZYMANA') return `Automat wstrzymany: ${typeof d['powod'] === 'string' ? d['powod'].slice(0, 200).replace(/\.$/, '') : 'decyzja osoby'}. Dokończ ręcznie na karcie zamówienia albo na stanowisku.`
  if (kind === 'PRZESYLKA_STATUS' && typeof d['status'] === 'string') return `${eventLabel(kind)}: ${typeof d['opis'] === 'string' && d['opis'] ? d['opis'].slice(0, 120) : d['status'].slice(0, 60)}`
  // stan paczki na osi po „Wysłane” (opis po polsku liczony przy wyświetlaniu, kod przewoźnika w nawiasie)
  if (kind === 'PRZESYLKA_STAN' && typeof d['stan'] === 'string') {
    const opis = (OPIS_STANU_DROGI as Record<string, string>)[d['stan']] ?? d['stan'].slice(0, 40)
    const kod = typeof d['kod'] === 'string' && d['kod'] ? ` (kod przewoźnika: ${d['kod'].slice(0, 60)})` : ''
    return `${eventLabel(kind)}: ${opis}${kod}`
  }
  // informacja przewoźnika przy nadaniu (np. zmieniony punkt odbioru), bez danych klienta
  // dodatkowa przesyłka: rodzaj, numer i numer nadania (powód jest w bloku „Przesyłki”)
  if (kind === 'PRZESYLKA_DODATKOWA') {
    const rodzaj = typeof d['rodzaj'] === 'string' && jestRodzajDodatkowej(d['rodzaj']) ? NAZWA_RODZAJU[d['rodzaj']] : 'przesyłka'
    const nr = typeof d['numerNadaniaDodatkowej'] === 'string' ? `, numer nadania ${d['numerNadaniaDodatkowej'].slice(0, 40)}` : ''
    return `${eventLabel(kind)}: ${rodzaj.toLowerCase()} nr ${Number(d['numerDodatkowej']) || '?'}${nr}`
  }
  // paczka nadana poza Kompletorem: numer i przewoźnik (numer nadania nie jest daną osobową)
  if (kind === 'PRZESYLKA_RECZNA' || kind === 'PRZESYLKA_RECZNA_POPRAWIONA' || kind === 'PRZESYLKA_RECZNA_WYCOFANA') {
    const przew = t('przewoznik') && t('przewoznik') !== 'BRAK' ? (CARRIER_LABEL[t('przewoznik') as Carrier] ?? t('przewoznik')!.slice(0, 40)) : 'inny przewoźnik'
    if (kind === 'PRZESYLKA_RECZNA_WYCOFANA') return `${eventLabel(kind)}: ${(t('wycofaneNadanie') ?? '').slice(0, 40)}`
    if (kind === 'PRZESYLKA_RECZNA_POPRAWIONA') return `${eventLabel(kind)}: ${(t('poprzedniNumer') ?? '').slice(0, 40)} → ${(t('nadanie') ?? '').slice(0, 40)}, ${przew}`
    return `${eventLabel(kind)}: ${(t('nadanie') ?? '').slice(0, 40)}, ${przew}`
  }
  if (kind === 'PRZESYLKA_UTWORZONA' && typeof d['uwaga'] === 'string' && d['uwaga']) return `${eventLabel(kind)}: ${d['uwaga'].slice(0, 300)}`
  return eventLabel(kind)
}

/** Wiadomość do klienta z karty na osi czasu: kanał, szablon albo własna treść, temat, wynik i maska adresu (bez treści). */
export function opisWiadomosci(w: { kanal: string; szablon: string | null; temat: string | null; stan: string; adresat: string | null; usunieta: boolean }): string {
  const kanal = w.kanal === 'EMAIL' ? 'e-mail' : w.kanal.toLowerCase()
  const zrodlo = w.szablon ? `szablon „${w.szablon.slice(0, 80)}”` : 'własna treść'
  const temat = w.usunieta ? 'temat usunięty razem z danymi klienta' : w.temat ? `„${w.temat.slice(0, 200)}”` : 'bez tematu'
  const wynik = w.stan === 'SENT' ? 'wysłana' : w.stan === 'UNCERTAIN' ? 'mogła dojść (połączenie zerwane)' : w.stan === 'SENDING' ? 'w trakcie wysyłki' : 'nie wyszła'
  return `Wiadomość do klienta (${kanal}, ${zrodlo}): ${temat}; ${wynik}${w.adresat ? ` (${w.adresat})` : ''}`
}

/** Złożenie osi czasu (czysta funkcja; testy w historia.test.ts). */
export function zlozHistorie(
  zdarzenia: { id: string; kind: string; actorId: string; createdAt: Date; data: unknown }[],
  dziennik: { id: string; entity: string; actorId: string; createdAt: Date }[],
  nazwy: ReadonlyMap<string, string>,
  opts: { tylkoLudzie?: boolean } = {},
  wiadomosci: readonly (Parameters<typeof opisWiadomosci>[0] & { id: string; kiedy: Date; actorId: string })[] = [],
): WpisHistorii[] {
  const out: WpisHistorii[] = []
  for (const w of wiadomosci) out.push({ id: `m-${w.id}`, kiedy: w.kiedy, opis: opisWiadomosci(w), ...autor(w.actorId, nazwy), zrodlo: 'ZDARZENIE' })
  for (const e of zdarzenia) out.push({ id: `e-${e.id}`, kiedy: e.createdAt, opis: opisZdarzenia(e.kind, e.data, nazwy), ...autor(e.actorId, nazwy), zrodlo: 'ZDARZENIE' })
  for (const a of dziennik) {
    const opis = AUDYT_KARTY[a.entity]
    if (!opis) continue // tylko wpisy z listy: reszty dziennika karta nie pokazuje
    // zmiana pozycji i podział mają też zdarzenie zamówienia z opisem: wpis dziennika pokazujemy jako ślad osoby
    out.push({ id: `a-${a.id}`, kiedy: a.createdAt, opis, ...autor(a.actorId, nazwy), zrodlo: 'DZIENNIK' })
  }
  out.sort((x, y) => y.kiedy.getTime() - x.kiedy.getTime() || (x.id < y.id ? 1 : -1))
  return opts.tylkoLudzie ? out.filter((w) => w.czlowiek) : out
}

const LIMIT = 200

/** Historia zamówienia: zdarzenia + dziennik zamówienia i jego pozycji. Klient bazy firmy (RLS). */
export async function historiaZamowienia(db: Db, orderId: string, opts: { tylkoLudzie?: boolean; sys?: () => Db } = {}): Promise<WpisHistorii[]> {
  organizationIdOf(db)
  const lines = await db.orderLine.findMany({ where: { orderId }, select: { id: true } })
  const [zdarzenia, dziennik, wiadomosci] = await Promise.all([
    db.orderEvent.findMany({ where: { orderId }, orderBy: { createdAt: 'desc' }, take: LIMIT, select: { id: true, kind: true, actorId: true, createdAt: true, data: true } }),
    db.auditLog.findMany({
      where: { entityId: { in: [orderId, ...lines.map((l) => l.id)] }, entity: { in: Object.keys(AUDYT_KARTY) } },
      orderBy: { createdAt: 'desc' },
      take: LIMIT,
      select: { id: true, entity: true, actorId: true, createdAt: true },
    }),
    wiadomosciZamowienia(db, orderId),
  ])
  // zmiana pozycji z karty ma też zdarzenie (z ilością): w dzienniku zostaje tylko to, czego zdarzenia nie mają
  const zDziennika = dziennik.filter((a) => a.entity !== AUDIT_POZYCJA && a.entity !== AUDIT_PODZIAL)
  const ids = [...new Set([...zdarzenia, ...zDziennika, ...wiadomosci].map((x) => x.actorId).filter((a) => a.startsWith('user:')).map((a) => a.slice(5)))]
  // od kogo przejęto pakowanie (User.id w danych zdarzenia); nazwa tylko dla osób tej firmy
  for (const e of zdarzenia) if (e.kind === 'PAKOWANIE_PRZEJETE' && e.data && typeof e.data === 'object' && !Array.isArray(e.data) && typeof (e.data as Record<string, unknown>)['od'] === 'string') ids.push((e.data as Record<string, string>)['od']!)
  const nazwy = await nazwyOsobFirmy(db, ids, opts.sys ? { sys: opts.sys } : {})
  return zlozHistorie(zdarzenia, zDziennika, nazwy, opts, wiadomosci).slice(0, LIMIT)
}
