// silnik podpowiedzi sprzedażowych rok do roku (czysta logika, bez bazy). Wejście: sprzedaż produktów
// w oknach (z porownanieSprzedazy, te same liczby co Raporty), stan dostępny i dni bez towaru; wyjście: lista
// podpowiedzi z liczbami źródłowymi, zdaniem po polsku, odnośnikiem do Raportów i znacznikiem pewności.
// Reguły i progi: docs/podpowiedzi.md. Liczy kod, nie model językowy.
import type { IsoDay } from '@/lib/rdzen/kalendarz'
import { opisZakresu } from '@/lib/api/raporty-porownanie'

export type RodzajPodpowiedzi = 'spadek' | 'szczyt' | 'wzrost' | 'brak_towaru'
export const RODZAJE_PODPOWIEDZI: readonly RodzajPodpowiedzi[] = ['spadek', 'szczyt', 'wzrost', 'brak_towaru']

// Znaczniki dotyczą wad danych konkretnej podpowiedzi. Rzeczy wspólne dla wszystkich podpowiedzi
// (jeden rok historii, brak stanów sprzed roku) idą raz, w `uwagiOgolne`, i nie obniżają poziomu pozycji.
export type ZnacznikPewnosci =
  | 'niepelne_dane_rok_temu'
  | 'kalendarz_przyblizony'
  | 'malo_dni_z_towarem'
  | 'historia_stanow_niepelna'
  | 'stan_nieznany_dni'
  | 'kanal_odtworzony_z_faktur'
  | 'stan_wspolny'

/** Znaczniki, przy których pewność jest „niska”; każdy inny daje „średnią”, brak znaczników = „wysoka”. */
export const ZNACZNIKI_NISKIEJ_PEWNOSCI: readonly ZnacznikPewnosci[] = ['niepelne_dane_rok_temu', 'kalendarz_przyblizony', 'malo_dni_z_towarem', 'historia_stanow_niepelna']

export interface Okno {
  od: IsoDay
  do: IsoDay
}

/** Sprzedaż produktu w oknie: ilość w jednostce bazowej (sztuki albo gramy), kwota brutto w zł po zwrotach. */
export interface Sprzedaz {
  ilosc: number
  brutto: number
  zamowien: number
}

export interface ProduktWejscie {
  sku: string
  nazwa: string
  jednostka: 'SZT' | 'KG'
  rodzaj: 'STOCKED' | 'BUNDLE' | 'DIGITAL'
  aktywny: boolean
  kategoria: { id: string; nazwa: string } | null
  teraz: Sprzedaz
  rokTemu: Sprzedaz
  /** nadchodzące 14 dni rok temu i 14 dni przed nimi rok temu; null = brak danych o szczycie dla produktu */
  szczytRokTemu: Sprzedaz | null
  przedSzczytemRokTemu: Sprzedaz | null
  /** fizyczny − zarezerwowany (≥ 0); zestaw ze składników; null = produkt bez stanu (cyfrowy) */
  dostepny: number | null
  dniBezTowaru: number
  dniNieznane: number
  /** ilość tego produktu (jednostka bazowa) zużyta w oknie bieżącym przez sprzedane zestawy; brak = 0 */
  wZestawachTeraz?: number
  /** stan dzielony z innymi produktami: 'skladnik' = składnik aktywnego zestawu, 'zestaw' = stan ze składników */
  stanWspolny?: 'skladnik' | 'zestaw' | null
}

/** Znaczniki dotyczące okna (wspólne dla wszystkich produktów okna). */
export interface ZnacznikiOkna {
  /** nazwy kont, których dane zaczynają się po początku okna rok temu */
  kontaNiepelne: string[]
  /** całe okno rok temu przed początkiem danych: brak sygnałów */
  bezDanych: boolean
  kalendarzPrzyblizony: boolean
  /** różnice kalendarza po polsku (kalendarz.ts `uwaga`), dopisywane do zdania */
  kalendarzUwaga?: string | null
  /** przesunięcie okna rok temu w dniach; 364 = te same dni tygodnia */
  przesuniecie?: number
  kanalOdtworzony: boolean
}

export interface WejsciePodpowiedzi {
  /** dzień odniesienia: ostatni pełny dzień (wczoraj) */
  dzien: IsoDay
  teraz: Okno
  rokTemu: Okno
  szczyt: Okno
  szczytRokTemu: Okno
  przedSzczytemRokTemu: Okno
  znacznikiTeraz: ZnacznikiOkna
  znacznikiSzczytu: ZnacznikiOkna
  /** dane sprzedaży sięgają co najmniej dwóch lat wstecz (inaczej `uwagiOgolne` mówi o jednym roku historii) */
  dwaLataHistorii: boolean
  /** filtr konta kanału (klucz): tempo z jednego konta, stan wspólny dla wszystkich kanałów */
  konto?: string | null
  /** lista produktów któregoś okna ucięta limitem raportu: sumy kategorii niepewne, bez sygnału kategorii */
  produktyNiepelne?: boolean
  produkty: ProduktWejscie[]
}

export interface ProgiPodpowiedzi {
  /** spadek tempa (ułamek), od którego powstaje sygnał spadku */
  spadek: number
  /** wzrost tempa (ułamek), od którego powstaje sygnał wzrostu */
  wzrost: number
  /** szczyt: sprzedaż w nadchodzącym oknie rok temu ≥ tyle × 14 dni przed nim rok temu */
  szczytWzgledemPoprzedzajacych: number
  /** szczyt: sprzedaż w nadchodzącym oknie rok temu ≥ tyle × obecne tempo na 14 dni */
  szczytWzgledemTempa: number
  /** minimalna ilość (sztuki) w oknie, poniżej której nie ma sygnału */
  minSztuk: number
  /** to samo dla produktów na wagę (gramy) */
  minGramow: number
  minZamowien: number
  /** najmniej dni z towarem w oknie bieżącym, żeby mówić o spadku popytu */
  minDniZTowarem: number
  /** mniej dni z towarem w oknie bieżącym niż tyle = znacznik `malo_dni_z_towarem` (pewność niska) */
  pewneDniZTowarem: number
  /**
   * najwięcej dni o nieznanym stanie w oknie bieżącym bez znacznika `historia_stanow_niepelna`; więcej = historia
   * stanów niepełna (pewność niska, dopisek w zdaniu). Nie zmienia wzoru tempa
   */
  maksDniNieznanych: number
  /** zapas (dni) poniżej którego wzrost staje się podpowiedzią */
  zapasDni: number
  /** granice korekty trendu prognozy szczytu */
  trendMin: number
  trendMax: number
  kategoriaMinBrutto: number
  kategoriaMinZamowien: number
}

export const PROGI_DOMYSLNE: ProgiPodpowiedzi = {
  spadek: 0.3,
  wzrost: 0.3,
  szczytWzgledemPoprzedzajacych: 1.5,
  szczytWzgledemTempa: 2,
  minSztuk: 20,
  minGramow: 2000,
  minZamowien: 5,
  minDniZTowarem: 14,
  pewneDniZTowarem: 21,
  maksDniNieznanych: 7,
  zapasDni: 21,
  trendMin: 0.5,
  trendMax: 1.5,
  kategoriaMinBrutto: 500,
  kategoriaMinZamowien: 10,
}

export interface LiczbyPodpowiedzi {
  teraz: Sprzedaz
  rokTemu: Sprzedaz
  /** zmiana tempa dziennego w procentach, z jednym miejscem; null = brak bazy */
  zmianaProcent: number | null
  dniOkna: number
  /** dni o znanym stanie z towarem (dni nieznane ani tu, ani w `dniBezTowaru`) */
  dniZTowarem: number
  /** mianownik tempa: dni okna bez dni bez towaru, najmniej `minDniZTowarem` (korekta najwyżej ×2); dni nieznane w nim zostają */
  dniTempa: number
  /** dni o nieznanym stanie więcej niż `maksDniNieznanych` (znacznik i dopisek, wzór tempa ten sam) */
  historiaStanowNiepelna: boolean
  dniBezTowaru: number
  dniNieznane: number
  dostepny: number | null
  /** sprzedaż na dzień w oknie bieżącym (jednostka bazowa), mianownik `dniTempa` */
  tempoDzienne: number
  zapasDni?: number | null
  /** szczyt: sprzedaż w oknie szczytu rok temu (z niej prognoza) i w 14 dniach przed nim */
  szczytRokTemu?: Sprzedaz
  przedSzczytemRokTemu?: Sprzedaz
  trend?: number
  prognoza?: number
  brakuje?: number | null
  /** kategoria: produkty pominięte, bo miały za mało dni z towarem */
  pominieteBezTowaru?: number
}

export interface Podpowiedz {
  id: string
  rodzaj: RodzajPodpowiedzi
  obiekt: { typ: 'produkt'; sku: string; nazwa: string; jednostka: 'SZT' | 'KG' } | { typ: 'kategoria'; id: string; nazwa: string }
  okres: Okno
  okresRokTemu: Okno
  liczby: LiczbyPodpowiedzi
  zdanie: string
  /** odnośnik do Raportów z dokładnie tymi oknami (te same liczby) */
  raport: string
  pewnosc: { poziom: 'wysoka' | 'srednia' | 'niska'; znaczniki: ZnacznikPewnosci[]; kontaNiepelne: string[] }
  /** do sortowania: kwota w zł, której dotyczy podpowiedź */
  waga: number
}

const DNI_OKNA = (o: Okno) => Math.round((Date.parse(`${o.do}T00:00:00Z`) - Date.parse(`${o.od}T00:00:00Z`)) / 86_400_000) + 1
const zaokr1 = (x: number) => Math.round(x * 10) / 10
const zl = (x: number) => Math.round(x * 100) / 100

function minIlosc(p: { jednostka: 'SZT' | 'KG' }, progi: ProgiPodpowiedzi): number {
  return p.jednostka === 'KG' ? progi.minGramow : progi.minSztuk
}

/** Ilość z jednostką do zdania: „12 szt.”, „3,5 kg”. */
export function ilosc(n: number, jednostka: 'SZT' | 'KG'): string {
  if (jednostka === 'KG') return `${(Math.round(n / 100) / 10).toLocaleString('pl-PL')} kg`
  return `${Math.round(n).toLocaleString('pl-PL')} szt.`
}

/** Odnośnik do ekranu Raporty: okres bieżący z porównaniem do dokładnych dat okna rok temu. */
export function odnosnikRaportu(okres: Okno, rokTemu: Okno): string {
  const p = new URLSearchParams({ od: okres.od, do: okres.do, grupuj: 'dzien', porownaj: 'wlasny', porownaj_od: rokTemu.od, porownaj_do: rokTemu.do })
  return `/raporty?${p.toString()}`
}

function pewnosc(zn: ZnacznikiOkna, opts: { dniNieznane: number; maloDni?: boolean; niepelna?: boolean; stanWspolny?: boolean }): Podpowiedz['pewnosc'] {
  const z: ZnacznikPewnosci[] = []
  if (zn.kontaNiepelne.length) z.push('niepelne_dane_rok_temu')
  if (zn.kalendarzPrzyblizony) z.push('kalendarz_przyblizony')
  if (opts.maloDni) z.push('malo_dni_z_towarem')
  if (opts.niepelna) z.push('historia_stanow_niepelna')
  else if (opts.dniNieznane > 0) z.push('stan_nieznany_dni')
  if (zn.kanalOdtworzony) z.push('kanal_odtworzony_z_faktur')
  if (opts.stanWspolny) z.push('stan_wspolny')
  const poziom = z.some((x) => ZNACZNIKI_NISKIEJ_PEWNOSCI.includes(x)) ? 'niska' : z.length ? 'srednia' : 'wysoka'
  return { poziom, znaczniki: z, kontaNiepelne: [...zn.kontaNiepelne] }
}

/** Zdania wspólne dla wszystkich podpowiedzi (nagłówek sekcji, pole `uwagi` w API i MCP). */
export function uwagiOgolne(wej: Pick<WejsciePodpowiedzi, 'dwaLataHistorii' | 'konto'>): string[] {
  const u = ['Kompletor nie zna stanów magazynu sprzed roku: tam, gdzie rok temu brakowało towaru, sprzedaż rok temu może być zaniżona.']
  if (!wej.dwaLataHistorii) u.push('Porównanie opiera się na jednym roku historii: jednorazowe zdarzenie sprzed roku (promocja, brak towaru) wygląda tu jak stały wzorzec.')
  if (wej.konto) u.push(`Sprzedaż i tempo dotyczą tylko konta ${wej.konto}, a stan magazynu jest wspólny dla wszystkich kanałów.`)
  return u
}

/** Dopiski do zdania o wadach danych okna: kalendarz i niepełne dane kont (zdanie mówi, czego nie wie). */
function dopiski(zn: ZnacznikiOkna): string {
  const out: string[] = []
  if (zn.kalendarzPrzyblizony) out.push(` Uwaga, kalendarz: ${zn.kalendarzUwaga ?? 'święta w obu oknach nie pasują do siebie'}, więc porównanie jest przybliżone.`)
  if (zn.kontaNiepelne.length) out.push(` Uwaga: dane ${zn.kontaNiepelne.length > 1 ? 'kont' : 'konta'} ${zn.kontaNiepelne.join(', ')} zaczynają się w trakcie porównywanego okna rok temu, więc rok temu jest niepełny.`)
  return out.join('')
}

/** Zapas w dniach do zdania: „na mniej niż dzień”, „na ok. 1 dzień”, „na ok. 5 dni” (w dół, bez zawyżania). */
export function naIleDni(zapas: number): string {
  if (zapas < 1) return 'na mniej niż dzień'
  const n = Math.floor(zapas)
  return `na ok. ${n.toLocaleString('pl-PL')} ${n === 1 ? 'dzień' : 'dni'}`
}

/** Próg zmiany tempa (procent), od którego zdanie podaje krotność zamiast procentu; procent zostaje w liczbach. */
export const ZMIANA_KROTNOSCIA_OD = 500

/** Wzrost tempa do zdania: „tempo +45,5%”, a ponad 500% „ok. 10 razy więcej”. */
function opisWzrostu(zmiana: number | null, krotnosc: number): string {
  if (zmiana !== null && zmiana > ZMIANA_KROTNOSCIA_OD) return `ok. ${Math.round(krotnosc).toLocaleString('pl-PL')} razy więcej`
  return `tempo +${(zmiana ?? 0).toLocaleString('pl-PL')}%`
}

/** Dopisek o niepełnej historii stanów: ile dni znanych i co to znaczy dla zdania. */
function dopiskiStanu(niepelna: boolean, dniZnane: number, dniOkna: number, rodzaj: 'spadek' | 'wzrost'): string {
  if (!niepelna) return ''
  const znane = `stan magazynu znany tylko z ${dniZnane} z ${dniOkna} dni`
  return rodzaj === 'spadek'
    ? ` Uwaga: ${znane}, więc spadek może wynikać też z braku towaru.`
    : ` Uwaga: ${znane}; dni o nieznanym stanie liczone jak dni z towarem.`
}

/** Mianownik tempa w zdaniu, gdy pominięto dni bez towaru: „liczone z 21 z 28 dni okna (dni bez towaru: 7)”. */
function zDniTempa(dniTempa: number, dniOkna: number, bez: number): string {
  return bez > 0 ? `liczone z ${dniTempa} z ${dniOkna} dni okna (dni bez towaru: ${bez})` : ''
}

/** Jak nazwać okno rok temu: „te same dni tygodnia” przy przesunięciu o pełne tygodnie. */
const rokTemuW = (zn: ZnacznikiOkna) => (zn.przesuniecie !== undefined && zn.przesuniecie > 0 && zn.przesuniecie % 7 === 0 ?'rok temu w tych samych dniach tygodnia' : 'w tym samym okresie rok temu')

/** Lista podpowiedzi posortowana: najpierw wg wagi (zł) malejąco, potem id. */
export function wyliczPodpowiedzi(wej: WejsciePodpowiedzi, progi: ProgiPodpowiedzi = PROGI_DOMYSLNE): Podpowiedz[] {
  const out: Podpowiedz[] = []
  const dniOkna = DNI_OKNA(wej.teraz)
  const dniSzczytu = DNI_OKNA(wej.szczyt)
  const rok = wej.dzien.slice(0, 4)
  const zakres = (o: Okno) => opisZakresu(o.od, o.do, rok)
  const znT = wej.znacznikiTeraz
  const znS = wej.znacznikiSzczytu
  const konto = wej.konto ?? null

  for (const p of wej.produkty) {
    if (!p.aktywny) continue
    const min = minIlosc(p, progi)
    const zStanem = p.rodzaj !== 'DIGITAL'
    // mianownik tempa: okno bez dni o znanym stanie zerowym i bez sprzedaży (dzień ze sprzedażą nie jest dniem bez
    // towaru, stan-dni.ts), ale nie mniej niż minDniZTowarem: korekta najwyżej ×2 (przyjęcie wpisane później).
    // Dni nieznane zostają w mianowniku (sprzedaż z nich jest w liczniku): tempo raczej zaniżone niż zawyżone.
    // Wzór jest ciągły po obu liczbach dni; próg dni nieznanych zmienia tylko znacznik pewności i dopisek
    const bez = zStanem ? p.dniBezTowaru : 0
    const nieznane = zStanem ? p.dniNieznane : 0
    const niepelna = nieznane > progi.maksDniNieznanych
    const dniTempa = Math.min(dniOkna, Math.max(progi.minDniZTowarem, dniOkna - bez))
    // „za mało dni z towarem” tylko z dni o znanym stanie bez towaru
    const dniMozeZTowarem = dniOkna - bez
    const dniZTowarem = Math.max(0, dniOkna - bez - nieznane)
    const tempo = dniTempa > 0 ? p.teraz.ilosc / dniTempa : 0
    const tempoRok = p.rokTemu.ilosc / dniOkna
    const zmiana = tempoRok > 0 ? zaokr1((tempo / tempoRok - 1) * 100) : null
    const cena = (s: Sprzedaz) => (s.ilosc > 0 ? s.brutto / s.ilosc : 0)
    const maloDni = zStanem && !niepelna && dniTempa < progi.pewneDniZTowarem
    const baza: LiczbyPodpowiedzi = {
      teraz: p.teraz,
      rokTemu: p.rokTemu,
      zmianaProcent: zmiana,
      dniOkna,
      dniZTowarem,
      dniTempa,
      historiaStanowNiepelna: niepelna,
      dniBezTowaru: bez,
      dniNieznane: nieznane,
      dostepny: p.dostepny,
      tempoDzienne: zaokr1(tempo),
    }
    const obiekt = { typ: 'produkt' as const, sku: p.sku, nazwa: p.nazwa, jednostka: p.jednostka }
    const j = p.jednostka
    const okTeraz = !znT.bezDanych
    // stan dzielony z innymi produktami albo kanałami: zdania o zapasie mówią to wprost
    const wspolny = !zStanem ? null : konto ? 'konto' : (p.stanWspolny ?? null)
    const gdzieJeszcze =
      wspolny === 'konto'
        ? 'w innych kanałach (stan jest wspólny dla wszystkich kanałów)'
        : wspolny === 'zestaw'
          ? 'osobno albo w innych zestawach (stan zestawu liczony ze składników)'
          : wspolny === 'skladnik'
            ? 'w zestawach'
            : null

    // a) spadek popytu (tylko dni z towarem) albo brak towaru
    let brakTowaru = false
    if (okTeraz && p.rokTemu.ilosc >= min && p.rokTemu.zamowien >= progi.minZamowien) {
      if (zStanem && dniMozeZTowarem < progi.minDniZTowarem) {
        if (p.dostepny !== null && p.dostepny <= 0) {
          brakTowaru = true
          // dzień bez towaru = stan ≤ 0 na początku i na końcu dnia i bez sprzedaży (stan-dni.ts). Sprzedaż przy
          // wszystkich 28 dniach bez towaru zostaje tylko wtedy, gdy produkt sprzedał się poza dniami ze sprzedażą
          // (np. filtr konta); inaczej sprzedaż przyszła w dniach z towarem albo o nieznanym stanie
          const mimo =
            p.teraz.ilosc <= 0
              ? ''
              : dniMozeZTowarem === 0
                ? `; mimo to przyjęto zamówienia na ${ilosc(p.teraz.ilosc, j)} (sprzedaż przy zerowym stanie)`
                : nieznane > 0
                  ? `; w pozostałych dniach okna sprzedano ${ilosc(p.teraz.ilosc, j)}`
                  : `; w dniach z towarem sprzedano ${ilosc(p.teraz.ilosc, j)}`
          out.push({
            id: `brak_towaru:${p.sku}`,
            rodzaj: 'brak_towaru',
            obiekt,
            okres: wej.teraz,
            okresRokTemu: wej.rokTemu,
            liczby: baza,
            zdanie: `„${p.nazwa}”: rok temu w dniach ${zakres(wej.rokTemu)} sprzedano ${ilosc(p.rokTemu.ilosc, j)}, teraz przez ${p.dniBezTowaru} z ${dniOkna} dni stan był zerowy przez cały dzień i nadal towaru nie ma${mimo}; to brak towaru, nie spadek popytu.${dopiski(znT)}`,
            raport: odnosnikRaportu(wej.teraz, wej.rokTemu),
            pewnosc: pewnosc(znT, { dniNieznane: nieznane, niepelna }),
            waga: zl(p.rokTemu.brutto),
          })
        }
      } else if (tempo <= tempoRok * (1 - progi.spadek)) {
        const zDni = bez > 0 ? `; ${zDniTempa(dniTempa, dniOkna, bez)}` : ''
        out.push({
          id: `spadek:${p.sku}`,
          rodzaj: 'spadek',
          obiekt,
          okres: wej.teraz,
          okresRokTemu: wej.rokTemu,
          liczby: baza,
          zdanie: `„${p.nazwa}”: w dniach ${zakres(wej.teraz)} sprzedano ${ilosc(p.teraz.ilosc, j)}, ${rokTemuW(znT)} (${zakres(wej.rokTemu)}) ${ilosc(p.rokTemu.ilosc, j)}: tempo ${zmiana === null ? 'niższe' : `${zmiana.toLocaleString('pl-PL')}%`}${zDni}.${dopiskiStanu(niepelna, dniOkna - nieznane, dniOkna, 'spadek')}${dopiski(znT)}`,
          raport: odnosnikRaportu(wej.teraz, wej.rokTemu),
          pewnosc: pewnosc(znT, { dniNieznane: nieznane, maloDni, niepelna }),
          // utracona kwota: rok temu minus sprzedaż teraz przeliczona na pełne okno (mianownik tempa)
          waga: zl(Math.max(0, p.rokTemu.brutto - (dniTempa > 0 ? (p.teraz.brutto * dniOkna) / dniTempa : 0))),
        })
      }
    }

    // c) wzrost z kończącym się zapasem; zapas liczony z tempa łącznie ze zużyciem w sprzedanych zestawach.
    // Produkt z podpowiedzią „brak towaru” nie dostaje drugiej pozycji o wzroście
    if (!brakTowaru && okTeraz && zStanem && p.dostepny !== null && p.teraz.ilosc >= min && p.teraz.zamowien >= progi.minZamowien && p.rokTemu.ilosc > 0 && tempo >= tempoRok * (1 + progi.wzrost) && tempo > 0) {
      const wZestawach = p.wZestawachTeraz ?? 0
      const tempoZapasu = (p.teraz.ilosc + wZestawach) / dniTempa
      const zapas = Math.max(0, p.dostepny / tempoZapasu)
      if (zapas < progi.zapasDni) {
        const zZestawami = wZestawach > 0 ? ` (z ${ilosc(wZestawach, j)} zużytymi w zestawach)` : ''
        // składnik: zużycie w zestawach już jest w tempie; zestaw i filtr konta: zapas może być mniejszy
        const zastrz = wspolny !== null && wspolny !== 'skladnik' ? `, a krócej, jeśli towar schodzi też ${gdzieJeszcze}` : ''
        const zDni = bez > 0 ? `; ${zDniTempa(dniTempa, dniOkna, bez)}` : ''
        const zapasZdanie = p.dostepny <= 0 ? 'towaru już nie ma' : `dostępne ${ilosc(p.dostepny, j)} wystarczy przy obecnym tempie${zZestawami} ${naIleDni(zapas)}${zastrz}`
        out.push({
          id: `wzrost:${p.sku}`,
          rodzaj: 'wzrost',
          obiekt,
          okres: wej.teraz,
          okresRokTemu: wej.rokTemu,
          // dodatni zapas poniżej 0,05 dnia nie znika w zaokrągleniu: najmniej 0,1; 0 = towaru nie ma
          liczby: { ...baza, zapasDni: zapas > 0 ? Math.max(0.1, zaokr1(zapas)) : 0 },
          zdanie: `„${p.nazwa}”: sprzedaż rośnie rok do roku (${ilosc(p.teraz.ilosc, j)} w dniach ${zakres(wej.teraz)} wobec ${ilosc(p.rokTemu.ilosc, j)} w ${zakres(wej.rokTemu)}, ${opisWzrostu(zmiana, tempo / tempoRok)}${zDni}); ${zapasZdanie}.${dopiskiStanu(niepelna, dniOkna - nieznane, dniOkna, 'wzrost')}${dopiski(znT)}`,
          raport: odnosnikRaportu(wej.teraz, wej.rokTemu),
          pewnosc: pewnosc(znT, { dniNieznane: nieznane, maloDni, niepelna, stanWspolny: wspolny !== null && wspolny !== 'skladnik' }),
          waga: zl(Math.max(0, tempoZapasu * progi.zapasDni - p.dostepny) * cena(p.teraz)),
        })
      }
    }

    // b) nadchodzący szczyt; przy kalendarzu przybliżonym (święto tylko w jednym z okien) sygnału nie ma
    const sz = p.szczytRokTemu
    const przed = p.przedSzczytemRokTemu ?? { ilosc: 0, brutto: 0, zamowien: 0 }
    if (sz && !znS.bezDanych && !znS.kalendarzPrzyblizony && sz.ilosc >= min && sz.ilosc >= przed.ilosc * progi.szczytWzgledemPoprzedzajacych && sz.ilosc >= tempo * dniSzczytu * progi.szczytWzgledemTempa) {
      // trend z okien 28 dni (znT): przy kalendarzu przybliżonym albo niepełnych danych kont rok temu trend byłby
      // artefaktem (np. Wielkanoc tylko w jednym oknie = ×0,5), więc bez korekty i z pewnością niską
      const trendWadliwy = znT.kalendarzPrzyblizony ? 'okna do porównania trendu nie pasują kalendarzowo' : znT.kontaNiepelne.length ? 'dane rok temu w oknie do porównania trendu są niepełne' : null
      const trendDuzo = p.teraz.ilosc >= min && p.rokTemu.ilosc >= min && tempoRok > 0
      const trendZnany = trendDuzo && trendWadliwy === null
      const trend = trendZnany ? Math.min(progi.trendMax, Math.max(progi.trendMin, tempo / tempoRok)) : 1
      const prognoza = Math.ceil(sz.ilosc * trend)
      const brakuje = zStanem && p.dostepny !== null ? Math.max(0, prognoza - p.dostepny) : null
      const ileRazy = przed.ilosc > 0 ? `${zaokr1(sz.ilosc / przed.ilosc).toLocaleString('pl-PL')}× więcej niż` : 'przy zerowej sprzedaży'
      const korekta = trendZnany
        ? `rok temu × obecny trend ×${(Math.round(trend * 100) / 100).toLocaleString('pl-PL')}`
        : `bez korekty trendu: ${trendDuzo ? trendWadliwy : 'za mała sprzedaż do porównania'}`
      // pewność szczytu: wady okna szczytu, a przy trendzie wadliwym także wady okna trendu
      const znPewnosci: ZnacznikiOkna =
        trendDuzo && trendWadliwy !== null
          ? { ...znS, kalendarzPrzyblizony: znS.kalendarzPrzyblizony || znT.kalendarzPrzyblizony, kontaNiepelne: [...new Set([...znS.kontaNiepelne, ...znT.kontaNiepelne])] }
          : znS
      const stan =
        brakuje === null
          ? ''
          : brakuje > 0
            ? `; dostępne ${ilosc(p.dostepny!, j)}, ok. ${ilosc(brakuje, j)} mniej niż szacunek${gdzieJeszcze ? `, a towar może schodzić też ${gdzieJeszcze}` : ''}`
            : `; dostępne ${ilosc(p.dostepny!, j)} pokrywa szacunek${gdzieJeszcze ? `, jeśli towar nie zejdzie ${gdzieJeszcze}` : ''}`
      out.push({
        id: `szczyt:${p.sku}`,
        rodzaj: 'szczyt',
        obiekt,
        okres: wej.szczyt,
        okresRokTemu: wej.szczytRokTemu,
        liczby: { ...baza, szczytRokTemu: sz, przedSzczytemRokTemu: przed, trend: Math.round(trend * 100) / 100, prognoza, brakuje },
        zdanie: `„${p.nazwa}”: rok temu w dniach ${zakres(wej.szczytRokTemu)} sprzedano ${ilosc(sz.ilosc, j)}, ${ileRazy} w 14 dniach przed nimi; szacunek na ${zakres(wej.szczyt)}: ok. ${ilosc(prognoza, j)} (${korekta})${stan}.${dopiski(znS)}`,
        raport: odnosnikRaportu(wej.szczytRokTemu, wej.przedSzczytemRokTemu),
        pewnosc: pewnosc(znPewnosci, { dniNieznane: nieznane, maloDni: trendZnany && maloDni, niepelna: trendZnany && niepelna, stanWspolny: wspolny !== null }),
        waga: zl(brakuje === null ? sz.brutto * 0.1 : brakuje * cena(sz) + sz.brutto * 0.01),
      })
    }
  }

  // spadek kategorii (kwota brutto): wszystkie aktywne produkty kategorii z obu okien, także nowe;
  // produkty z za małą liczbą dni z towarem poza sumą; lista ucięta limitem raportu = bez sygnału kategorii
  if (!znT.bezDanych && !wej.produktyNiepelne) {
    const kat = new Map<string, { nazwa: string; teraz: Sprzedaz; rokTemu: Sprzedaz; pominiete: number; dniNieznane: number }>()
    for (const p of wej.produkty) {
      if (!p.aktywny || !p.kategoria) continue
      const k = kat.get(p.kategoria.id) ?? { nazwa: p.kategoria.nazwa, teraz: { ilosc: 0, brutto: 0, zamowien: 0 }, rokTemu: { ilosc: 0, brutto: 0, zamowien: 0 }, pominiete: 0, dniNieznane: 0 }
      kat.set(p.kategoria.id, k)
      if (p.rodzaj !== 'DIGITAL' && dniOkna - p.dniBezTowaru < progi.minDniZTowarem) {
        k.pominiete++
        continue
      }
      k.teraz = { ilosc: 0, brutto: zl(k.teraz.brutto + p.teraz.brutto), zamowien: k.teraz.zamowien + p.teraz.zamowien }
      k.rokTemu = { ilosc: 0, brutto: zl(k.rokTemu.brutto + p.rokTemu.brutto), zamowien: k.rokTemu.zamowien + p.rokTemu.zamowien }
      k.dniNieznane = Math.max(k.dniNieznane, p.rodzaj === 'DIGITAL' ? 0 : p.dniNieznane)
    }
    const kwota = (x: number) => x.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    for (const [id, k] of kat) {
      if (k.rokTemu.brutto < progi.kategoriaMinBrutto || k.rokTemu.zamowien < progi.kategoriaMinZamowien) continue
      if (k.teraz.brutto > k.rokTemu.brutto * (1 - progi.spadek)) continue
      const zmiana = zaokr1((k.teraz.brutto / k.rokTemu.brutto - 1) * 100)
      const pom = k.pominiete ? `; pominięte produkty bez towaru: ${k.pominiete}` : ''
      // któryś produkt w sumie ma niepełną historię stanów: spadek może wynikać z braku towaru w nieznanych dniach
      const niepelna = k.dniNieznane > progi.maksDniNieznanych
      const zastrzezenie = niepelna ? ` Uwaga: stan magazynu części produktów znany tylko z ${dniOkna - k.dniNieznane} z ${dniOkna} dni, więc spadek może wynikać też z braku towaru.` : ''
      out.push({
        id: `spadek:kategoria:${id}`,
        rodzaj: 'spadek',
        obiekt: { typ: 'kategoria', id, nazwa: k.nazwa },
        okres: wej.teraz,
        okresRokTemu: wej.rokTemu,
        liczby: { teraz: k.teraz, rokTemu: k.rokTemu, zmianaProcent: zmiana, dniOkna, dniZTowarem: dniOkna - k.dniNieznane, dniTempa: dniOkna, historiaStanowNiepelna: niepelna, dniBezTowaru: 0, dniNieznane: k.dniNieznane, dostepny: null, tempoDzienne: 0, pominieteBezTowaru: k.pominiete },
        zdanie: `Kategoria „${k.nazwa}” (aktywne produkty, także nowe): w dniach ${zakres(wej.teraz)} sprzedaż ${kwota(k.teraz.brutto)} zł brutto, ${rokTemuW(znT)} (${zakres(wej.rokTemu)}) ${kwota(k.rokTemu.brutto)} zł (${zmiana.toLocaleString('pl-PL')}%)${pom}.${zastrzezenie}${dopiski(znT)}`,
        raport: odnosnikRaportu(wej.teraz, wej.rokTemu),
        pewnosc: pewnosc(znT, { dniNieznane: k.dniNieznane, niepelna }),
        waga: zl(k.rokTemu.brutto - k.teraz.brutto),
      })
    }
  }

  return out.sort((a, b) => b.waga - a.waga || a.id.localeCompare(b.id))
}
