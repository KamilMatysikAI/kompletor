// Wybór przedziału podjazdu kuriera i decyzja automatu „Zamawiaj kuriera automatycznie”. Funkcje czyste, bez bazy i
// sieci, bezpieczne dla komponentu klienta (okno „Zamów kuriera” bierze z nich domyślne godziny). Część z bazą i
// żądaniem do przewoźnika: lib/wysylka/zamowienie-kuriera.ts (`zamowKurieraAutomatycznie`).
//
// REGUŁA WYBORU PRZEDZIAŁU (do potwierdzenia przez właściciela firmy; zmiana = tabela `REGULA_DPD` niżej):
//   1. kandydaci = przedziały z dostępności przewoźnika na ten dzień; gdy odczyt ich nie dał, znane przedziały z reguły;
//   2. na dziś zostają tylko przedziały, które da się jeszcze zamówić: „zamawiaj do” z reguły (znany przedział) albo
//      początek przedziału (nieznany), minus zapas `zapasMin`; na kolejne dni wszystkie;
//   3. odrzucone już tego dnia przedziały odpadają;
//   4. wygrywa przedział obejmujący godzinę odbioru z harmonogramu firmy (najszerszy z takich), a bez takiego najszerszy;
//      remis = wcześniejszy początek.
// Dla DPD daje to: przed 10:45 okno 09:00–17:00, potem do 13:45 okno 14:00–17:00, później dziś nic (automat czeka na
// kolejny dzień odbioru z harmonogramu).
import type { GrupaOdbioru } from '../adaptery/kontrakt'
import type { PrzedzialOdbioru } from './kurier-widok'

export interface PrzedzialReguly extends PrzedzialOdbioru {
  /** Najpóźniejsza godzina (minuty od północy), o której przewoźnik przyjmuje zamówienie na ten przedział dziś. */
  zamawiajDoMin: number
}

export interface RegulaPrzedzialu {
  /** Zapas w minutach przed „zamawiaj do” (zegar serwera, czas odpowiedzi przewoźnika). */
  zapasMin: number
  /** Znane przedziały przewoźnika z godziną „zamawiaj do”; pusta lista = tylko przedziały z dostępności. */
  znane: PrzedzialReguly[]
}

/**
 * DPD: przedziały z odczytu `courierOrderAvailability` (produkcja, 24.11.2026) z godziną „zamawiaj do” wyliczoną jako
 * koniec przedziału minus `offset` z tej odpowiedzi (09:00–17:00 offset 360 → 11:00; 11:00–14:00 i 14:00–17:00 offset
 * 180 → 11:00 i 14:00). Znaczenie `offset` to hipoteza zgodna z jedną odmową i jednym przyjęciem; reguła jest jawnym
 * ustaleniem, nie odczytem, więc DPD może przyjąć więcej (np. 12:00–17:00 przyjęte o 12:10).
 */
export const REGULA_DPD: RegulaPrzedzialu = {
  zapasMin: 15,
  znane: [
    { odMin: 9 * 60, doMin: 17 * 60, zamawiajDoMin: 11 * 60 },
    { odMin: 11 * 60, doMin: 14 * 60, zamawiajDoMin: 11 * 60 },
    { odMin: 14 * 60, doMin: 17 * 60, zamawiajDoMin: 14 * 60 },
  ],
}

/** Przewoźnik bez własnej reguły: tylko przedziały z dostępności, na dziś te, które się jeszcze nie zaczęły. */
export const REGULA_OGOLNA: RegulaPrzedzialu = { zapasMin: 15, znane: [] }

/** Reguła modułu wysyłki (rodzina klucza adaptera, np. `dpd.services.zapis.v1` → DPD). */
export function regulaPrzedzialu(adapterKey: string): RegulaPrzedzialu {
  return adapterKey.split('.')[0] === 'dpd' ? REGULA_DPD : REGULA_OGOLNA
}

/**
 * Stan paczki dla reguły automatu z danych śledzenia w bazie, tym samym kryterium co pasek i ręczne zamówienie
 * (`czekaNaKuriera`, `GDZIE_CZEKA_NA_KURIERA` w zapytaniu hosta, więc każda paczka tutaj czeka): była sprawdzana
 * (stan drogi w bazie) = PRZED_NADANIEM; bez śladu śledzenia = null.
 */
export function statusAutomatu(s: { trackState: string | null }): 'PRZED_NADANIEM' | null {
  return s.trackState === null ? null : 'PRZED_NADANIEM'
}

const ten = (a: PrzedzialOdbioru, b: PrzedzialOdbioru) => a.odMin === b.odMin && a.doMin === b.doMin

/** Najpóźniejsza godzina zamówienia przedziału dziś wg reguły (nieznany przedział = jego początek). */
export function zamawiajDo(p: PrzedzialOdbioru, regula: RegulaPrzedzialu): number {
  return regula.znane.find((z) => ten(z, p))?.zamawiajDoMin ?? p.odMin
}

export interface WyborPrzedzialu {
  /** Przedziały z dostępności przewoźnika na ten dzień; null albo pusta = znane z reguły. */
  kandydaci: readonly PrzedzialOdbioru[] | null
  regula: RegulaPrzedzialu
  /** Dzień odbioru to dziś (Warszawa). */
  dzisiaj: boolean
  /** Minuta od północy (Warszawa). */
  terazMin: number
  /** Godzina odbioru z harmonogramu firmy (minuty), null = brak. */
  godzinaOdbioruMin: number | null
  /** Przedziały odrzucone już tego dnia. */
  pominiete?: readonly PrzedzialOdbioru[]
}

/** Przedział wg reguły (opis na górze pliku); null = nie ma czego zamówić. */
export function wybierzPrzedzial(w: WyborPrzedzialu): PrzedzialOdbioru | null {
  const baza = w.kandydaci && w.kandydaci.length ? w.kandydaci : w.regula.znane
  const lista = baza
    .map((p) => ({ odMin: p.odMin, doMin: p.doMin }))
    .filter((p) => p.odMin < p.doMin)
    .filter((p) => !w.dzisiaj || zamawiajDo(p, w.regula) - w.regula.zapasMin >= w.terazMin)
    .filter((p) => !(w.pominiete ?? []).some((x) => ten(x, p)))
  if (!lista.length) return null
  const szerszy = (a: PrzedzialOdbioru, b: PrzedzialOdbioru) => b.doMin - b.odMin - (a.doMin - a.odMin) || a.odMin - b.odMin
  const h = w.godzinaOdbioruMin
  const obejmujace = h === null ? [] : lista.filter((p) => p.odMin <= h && h < p.doMin)
  return [...(obejmujace.length ? obejmujace : lista)].sort(szerszy)[0]!
}

// ─── Decyzja automatu ──────────────────────────────────────────────────────

/** `requestedBy` wierszy zamówienia kuriera złożonych przez automat (bez nowej kolumny). */
export const AUTOMAT_ID = 'automat'
/** Zadanie workera automatu (harmonogram co 2 minuty, lib/worker/harmonogram.ts). */
export const KURIER_AUTOMAT_JOB = 'wysylka-kurier-automat'
export const AUTOMAT_NAZWA = 'automat Kompletora'
/** Automat rusza tyle minut po utworzeniu najstarszej paczki czekającej na kuriera (magazyn zdąży dołożyć kolejne). */
export const OPOZNIENIE_AUTOMATU_MIN = 5
/** Najwięcej żądań automatu na dzień odbioru: pierwsze i jedno ponowienie na inny przedział po pewnej odmowie. */
export const MAX_PROB_AUTOMATU = 2
/**
 * Najwięcej prób automatu na dzień odbioru odłożonych przez limit zapytań osłony integracji (nic nie wyszło do
 * przewoźnika); nie liczą się do MAX_PROB_AUTOMATU. Po tylu automat staje z alertem.
 */
export const MAX_ODLOZEN_AUTOMATU = 5

/**
 * Odmowa osłony integracji przy zamówieniu podjazdu (lib/integracje/oslona.ts): żądanie nie wyszło do przewoźnika.
 * LIMIT = limit tempa albo zajęta równoległość (chwilowe, automat ponawia); WYLACZONA = integracja wyłączona po błędach;
 * ZAWIESZONA = konto firmy zawieszone przez dostawcę Kompletora; INNA = inne odłożenie osłony (trwalsze, automat staje).
 */
export type OdmowaOslony = 'LIMIT' | 'WYLACZONA' | 'ZAWIESZONA' | 'INNA'
const PREFIKS_OSLONY = 'OSLONA_'
const RODZAJE_OSLONY: readonly OdmowaOslony[] = ['LIMIT', 'WYLACZONA', 'ZAWIESZONA', 'INNA']

/**
 * `failureKind` wiersza BLAD po odmowie osłony (bez nowej kolumny): `OSLONA_<rodzaj>`, przy limicie z chwilą, od której
 * wolno ponowić (`OSLONA_LIMIT@<ms epoki>`). Zapis i odczyt tylko tymi dwiema funkcjami, nigdy po tekście komunikatu.
 */
export function failureKindOslony(rodzaj: OdmowaOslony, ponowOdMs: number | null): string {
  return rodzaj === 'LIMIT' && ponowOdMs !== null ? `${PREFIKS_OSLONY}LIMIT@${Math.round(ponowOdMs)}` : `${PREFIKS_OSLONY}${rodzaj}`
}

export function odmowaOslonyZ(failureKind: string | null | undefined): { rodzaj: OdmowaOslony; ponowOdMs: number | null } | null {
  if (!failureKind || !failureKind.startsWith(PREFIKS_OSLONY)) return null
  const [rodzaj, ms] = failureKind.slice(PREFIKS_OSLONY.length).split('@') as [string, string | undefined]
  if (!RODZAJE_OSLONY.includes(rodzaj as OdmowaOslony)) return null
  const n = ms === undefined ? NaN : Number(ms)
  return { rodzaj: rodzaj as OdmowaOslony, ponowOdMs: Number.isFinite(n) ? n : null }
}

/** Po tylu minutach od odbioru status „czeka na kuriera” ze śledzenia uznajemy za wiarygodny (przewoźnik zdążył skanować). */
export const ZAPAS_SLEDZENIA_MIN = 120

/** Paczka z numerem nadania (stan UTWORZONA, bez anulowanych) tego modułu i konta, z ostatnim statusem ze śledzenia. */
export interface PaczkaAutomatu {
  wagaKg: number
  utworzonaMs: number
  /**
   * Stan ze śledzenia w słowniku reguły: PRZED_NADANIEM = czeka na kuriera wg wspólnego kryterium `czekaNaKuriera`
   * (lib/wysylka/stany-przesylki.ts), PRZEKAZANA | DORECZONA = przewoźnik już ma paczkę; null = jeszcze nie sprawdzana.
   * Nigdy surowy kod przewoźnika (u DPD liczbowy): host podaje go przez `statusAutomatu`.
   */
  status: string | null
  sprawdzonaMs: number | null
}

/**
 * Wcześniejszy odbiór tego przewoźnika: zlecenie podjazdu (zamówione, w toku albo niewiadoma) na dzień przed dniem,
 * na który automat zamawia, albo samo „Przyjechał”. `koniecMs` = koniec okna podjazdu; `przyjazdMs` = kliknięte
 * „Przyjechał” na ten dzień.
 */
export interface OdbiorWczesniejszy {
  dzien: string
  koniecMs: number | null
  przyjazdMs: number | null
}

export interface PaczkiCzekajace {
  liczba: number
  wagaKg: number
  minutOdNajstarszej: number | null
  /** Paczki, o których nie wiadomo, czy czekają (status nierozpoznany, kurier mógł ich nie zabrać). */
  niepewne: number
  /** Dzień wcześniejszego odbioru, który jeszcze trwa (paczki zabierze tamten kurier); null = nic nie trwa. */
  czekaNaOdbior: string | null
}

/**
 * Które paczki naprawdę czekają na kuriera dnia, na który automat zamawia. Granica = ostatni odbiór: „Przyjechał”
 * (moment kliknięcia), a dla zamówionego podjazdu bez kliknięcia koniec jego okna. Liczy się paczka:
 *   - utworzona po granicy, bez statusu ze śledzenia albo ze statusem „czeka na kuriera”;
 * nie liczy się: odebrana albo doręczona wg śledzenia; utworzona przed granicą (zabrał ją poprzedni kurier), chyba że
 * śledzenie co najmniej `ZAPAS_SLEDZENIA_MIN` po granicy dalej mówi „czeka na kuriera” — wtedy jest niepewna, tak jak
 * paczka z nierozpoznanym statusem. Wcześniejszy odbiór, którego okno jeszcze trwa i nikt nie kliknął „Przyjechał”,
 * wstrzymuje liczenie (`czekaNaOdbior`): paczki z dziś zabierze tamten kurier.
 * Bez żadnej granicy (nikt nie kliknął „Przyjechał” i nie ma zlecenia konta z ostatnich dni) Kompletor nie wie, czy
 * starsze paczki ktoś już odebrał (kurier zamówiony telefonicznie albo w panelu przewoźnika): paczka utworzona przed
 * dzisiejszą północą czasu polskiego (`polnocDzisMs`) jest wtedy niepewna i się nie liczy.
 */
export function paczkiCzekajace(paczki: readonly PaczkaAutomatu[], odbiory: readonly OdbiorWczesniejszy[], terazMs: number, polnocDzisMs: number | null = null): PaczkiCzekajace {
  const trwa = odbiory.find((o) => o.przyjazdMs === null && o.koniecMs !== null && o.koniecMs > terazMs)
  const granica = odbiory.reduce<number | null>((g, o) => {
    const m = o.przyjazdMs ?? (o.koniecMs !== null && o.koniecMs <= terazMs ? o.koniecMs : null)
    return m === null ? g : Math.max(g ?? m, m)
  }, null)
  let liczba = 0
  let waga = 0
  let najstarsza: number | null = null
  let niepewne = 0
  for (const p of paczki) {
    if (p.status === 'PRZEKAZANA' || p.status === 'DORECZONA') continue
    if (p.status !== null && p.status !== 'PRZED_NADANIEM') {
      niepewne++
      continue
    }
    if (granica === null && polnocDzisMs !== null && p.utworzonaMs < polnocDzisMs) {
      niepewne++
      continue
    }
    if (granica !== null && p.utworzonaMs <= granica) {
      if (p.status === 'PRZED_NADANIEM' && p.sprawdzonaMs !== null && p.sprawdzonaMs >= granica + ZAPAS_SLEDZENIA_MIN * 60_000) niepewne++
      continue
    }
    liczba++
    waga += p.wagaKg
    najstarsza = najstarsza === null ? p.utworzonaMs : Math.min(najstarsza, p.utworzonaMs)
  }
  return {
    liczba,
    wagaKg: Math.round(waga * 100) / 100,
    minutOdNajstarszej: najstarsza === null ? null : Math.floor((terazMs - najstarsza) / 60_000),
    niepewne,
    czekaNaOdbior: trwa?.dzien ?? null,
  }
}

/** Wiersz zamówienia kuriera na dzień odbioru (wszystkie próby, ręczne i automatu). */
export interface ProbaDnia {
  stan: string
  odMin: number
  doMin: number
  /** Rozstrzygnięte ręcznie („przyjął” / „nie przyjął”). */
  recznie: boolean
  automat: boolean
  /** Odmowa jest pewną odmową godzin podjazdu (`czyOdmowaGodzin` z powodu odmowy); tylko po niej automat ponawia. */
  odmowaGodzin: boolean
  /**
   * Odmowa osłony integracji (`odmowaOslonyZ` z `failureKind`): nic nie wyszło do przewoźnika. Brak = zwykły wynik
   * przewoźnika. Taki wiersz nie jest odmową przewoźnika: nie wyklucza przedziału i nie liczy się do MAX_PROB_AUTOMATU.
   */
  odmowaOslony?: OdmowaOslony | null
  /** Przy odmowie LIMIT: ile milisekund od chwili oceny zostało do ponowienia (≤ 0 albo brak = wolno teraz). */
  ponowZaMs?: number | null
}

/**
 * Pewna odmowa godzin podjazdu: przewoźnik nie przyjął przedziału (DPD: `INCORRECT_PICKUP_TIME`, „Time frame not
 * allowed”, „no available time slots”). Tylko po takiej odmowie ma sens ponowienie w innym przedziale; każda inna
 * odmowa (nieznany błąd, usługa niedostępna, limit żądań, błąd danych) zatrzymuje automat na ten dzień.
 */
export function czyOdmowaGodzin(powod: string | null | undefined): boolean {
  return !!powod && /INCORRECT_PICKUP_TIME|time frame not allowed|no available time slots/i.test(powod)
}

export interface WejscieAutomatu {
  /** Dzień odbioru z harmonogramu firmy (RRRR-MM-DD); null = brak harmonogramu. */
  dzien: string | null
  dzis: string
  terazMin: number
  /** Dzień odbioru jest dniem roboczym (bez świąt). */
  dzienRoboczy: boolean
  godzinaOdbioruMin: number | null
  /** Paczki czekające na kuriera (`paczkiCzekajace`); `minutOdNajstarszej` = minuty od utworzenia najstarszej. */
  paczki: PaczkiCzekajace | null
  proby: readonly ProbaDnia[]
  kandydaci: readonly PrzedzialOdbioru[] | null
  regula: RegulaPrzedzialu
}

export type DecyzjaAutomatu =
  | { decyzja: 'ZAMOW'; przedzial: PrzedzialOdbioru; ponowienie: boolean }
  /** Jeszcze nie teraz (brak paczek, opóźnienie po pierwszej paczce): automat spróbuje przy kolejnym przebiegu. */
  | { decyzja: 'CZEKA'; powod: string }
  /** Na ten dzień automat nic nie zamówi; `alert` = magazyn powinien się dowiedzieć (zamówić ręcznie). */
  | { decyzja: 'STOP'; powod: string; alert: boolean }

const AKTYWNE = ['TWORZENIE', 'ZAMOWIONY', 'NIEJEDNOZNACZNY']
const POWOD_OSLONY: Readonly<Record<Exclude<OdmowaOslony, 'LIMIT'>, string>> = {
  WYLACZONA: 'zamówienie kuriera wstrzymane w Kompletorze, bo integracja przewoźnika jest wyłączona po błędach; nic nie wysłano do przewoźnika: włącz integrację ponownie w szczegółach konta przewoźnika i zamów kuriera ręcznie',
  ZAWIESZONA: 'zamówienie kuriera wstrzymane, bo konto firmy w Kompletorze jest zawieszone; nic nie wysłano do przewoźnika: zamów kuriera u przewoźnika bezpośrednio',
  INNA: 'zamówienie kuriera wstrzymane w Kompletorze, zanim cokolwiek wyszło do przewoźnika; nic nie wysłano: sprawdź powód przy pasku kuriera i zamów kuriera ręcznie',
}
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

/**
 * Czy automat ma teraz zamówić podjazd. Kolejność bramek: harmonogram → dzień roboczy → JAKIEKOLWIEK zlecenie na ten
 * dzień poza pewną odmową (ręczne albo automatu, w toku, przyjęte, niewiadoma, ręczne „nie przyjął”) → odmowa inna niż
 * pewna odmowa godzin (ręczna albo automatu) = STOP z alertem; odmowa osłony integracji (nic nie wyszło do przewoźnika):
 * trwalsza (wyłączona integracja, zawieszone konto) = STOP z alertem o tym, co się stało, limit zapytań = ponowienie po
 * `ponowZaMs` do MAX_ODLOZEN_AUTOMATU prób automatu, potem STOP z alertem → paczki
 * (nieustalone = STOP z alertem; trwa wcześniejszy odbiór = czeka; same niepewne = STOP z alertem) →
 * opóźnienie → limit prób automatu → przedział. Automat nigdy nie zamawia drugiego podjazdu.
 */
export function ocenAutomatu(w: WejscieAutomatu): DecyzjaAutomatu {
  if (!w.dzien) return { decyzja: 'STOP', powod: 'brak harmonogramu odbiorów tego przewoźnika (Ustawienia → Wysyłka i druk → Przewoźnicy), więc automat nie wie, na który dzień zamówić podjazd', alert: false }
  if (!w.dzienRoboczy) return { decyzja: 'STOP', powod: 'dzień odbioru z harmonogramu jest dniem wolnym', alert: false }
  const aktywna = w.proby.find((p) => AKTYWNE.includes(p.stan))
  if (aktywna?.stan === 'ZAMOWIONY') return { decyzja: 'STOP', powod: 'podjazd na ten dzień jest już zamówiony', alert: false }
  if (aktywna?.stan === 'TWORZENIE') return { decyzja: 'STOP', powod: 'zamówienie podjazdu na ten dzień jest w toku', alert: false }
  if (aktywna) return { decyzja: 'STOP', powod: 'nie wiadomo, czy przewoźnik przyjął zamówienie na ten dzień, więc automat nie ponawia; sprawdź u przewoźnika i zaznacz wynik', alert: false }
  if (w.proby.some((p) => p.stan === 'BLAD' && p.recznie)) return { decyzja: 'STOP', powod: 'zamówienie na ten dzień zaznaczono ręcznie jako nieprzyjęte, więc automat nie zamawia (kolejne zamówienie tylko ręcznie)', alert: false }
  const oslony = w.proby.filter((p) => p.stan === 'BLAD' && p.odmowaOslony)
  const trwala = oslony.find((p) => p.odmowaOslony !== 'LIMIT')
  if (trwala) return { decyzja: 'STOP', powod: POWOD_OSLONY[trwala.odmowaOslony as Exclude<OdmowaOslony, 'LIMIT'>], alert: true }
  const limitAutomatu = oslony.filter((p) => p.automat)
  if (limitAutomatu.length >= MAX_ODLOZEN_AUTOMATU)
    return { decyzja: 'STOP', powod: `zamówienie kuriera wstrzymane przez limit zapytań do przewoźnika w Kompletorze (${limitAutomatu.length} prób automatu), nic nie wysłano do przewoźnika: zamów kuriera ręcznie (Pakowanie, przycisk przy pasku kuriera)`, alert: true }
  if (w.proby.some((p) => p.stan === 'BLAD' && !p.odmowaOslony && !p.odmowaGodzin))
    return { decyzja: 'STOP', powod: 'przewoźnik odrzucił zamówienie na ten dzień z powodu innego niż godziny podjazdu, więc automat nie ponawia: sprawdź powód przy pasku kuriera i zamów kuriera ręcznie, jeśli trzeba', alert: true }
  if (!w.paczki) return { decyzja: 'STOP', powod: 'nie udało się ustalić, które paczki czekają na kuriera: zamów kuriera ręcznie, jeśli trzeba', alert: true }
  if (w.paczki.czekaNaOdbior) return { decyzja: 'CZEKA', powod: `czeka na odbiór ${w.paczki.czekaNaOdbior === w.dzis ? 'z dziś' : `z ${w.paczki.czekaNaOdbior.slice(8, 10)}.${w.paczki.czekaNaOdbior.slice(5, 7)}`}: kolejny podjazd zamówi dla paczek, które zostaną po nim (po kliknięciu „Przyjechał” albo po końcu okna podjazdu)` }
  if (w.paczki.liczba < 1 && w.paczki.niepewne > 0)
    return { decyzja: 'STOP', powod: `nie wiadomo, czy ${w.paczki.niepewne === 1 ? 'paczka czeka' : `paczki (${w.paczki.niepewne}) czekają`} na kuriera (kurier mógł ich nie zabrać albo przewoźnik podaje nierozpoznany status): sprawdź i zamów kuriera ręcznie, jeśli trzeba`, alert: true }
  if (w.paczki.liczba < 1) return { decyzja: 'CZEKA', powod: 'zamówi podjazd po pierwszej paczce z numerem nadania' }
  if (!(w.paczki.wagaKg > 0)) return { decyzja: 'STOP', powod: 'paczki czekające na kuriera nie mają wagi: zamów kuriera ręcznie i wpisz wagę', alert: true }
  if (w.paczki.minutOdNajstarszej !== null && w.paczki.minutOdNajstarszej < OPOZNIENIE_AUTOMATU_MIN) return { decyzja: 'CZEKA', powod: `zamówi podjazd kilka minut po pierwszej paczce` }
  const czekaLimit = Math.max(0, ...limitAutomatu.map((p) => p.ponowZaMs ?? 0))
  if (czekaLimit > 0) return { decyzja: 'CZEKA', powod: `limit zapytań do przewoźnika w Kompletorze (nic nie wysłano), automat ponowi za ok. ${Math.max(1, Math.ceil(czekaLimit / 60_000))} min` }
  // wiersze odmowy osłony nie są odmową przewoźnika: nie liczą się do prób i nie wykluczają przedziału
  const automatu = w.proby.filter((p) => p.automat && !p.odmowaOslony)
  if (automatu.length >= MAX_PROB_AUTOMATU) return { decyzja: 'STOP', powod: `przewoźnik ${automatu.length} razy odmówił, więc automat już nie ponawia: zamów kuriera ręcznie albo zadzwoń do przewoźnika`, alert: false }
  const pominiete = w.proby.filter((p) => p.stan === 'BLAD' && !p.odmowaOslony)
  const p = wybierzPrzedzial({ kandydaci: w.kandydaci, regula: w.regula, dzisiaj: w.dzien === w.dzis, terazMin: w.terazMin, godzinaOdbioruMin: w.godzinaOdbioruMin, pominiete })
  if (!p) {
    const powod =
      w.dzien === w.dzis && !pominiete.length
        ? `na dziś jest już za późno na automatyczne zamówienie (${w.regula.znane.length ? `przewoźnik przyjmuje zamówienia na dziś zwykle do ${hm(Math.max(...w.regula.znane.map((z) => z.zamawiajDoMin)))}` : 'żaden przedział nie zostaje'}): zamów kuriera ręcznie albo zadzwoń do przewoźnika`
        : 'nie ma już innego przedziału podjazdu na ten dzień: zamów kuriera ręcznie albo zadzwoń do przewoźnika'
    return { decyzja: 'STOP', powod, alert: true }
  }
  return { decyzja: 'ZAMOW', przedzial: p, ponowienie: automatu.length > 0 }
}

// ─── Automat modułów po przesyłkach (Wysyłam z Allegro) ───────────────────
//
// REGUŁA (do potwierdzenia przez właściciela firmy; zmiana = stałe niżej):
//   1. dzień = pierwszy dzień odbioru z harmonogramu firmy z oknem, które da się jeszcze zamówić; godzina graniczna dziś
//      = `zamkniecieDnia` z lib/wysylka/podjazd.ts („wyślemy dziś do” albo koniec okna minus zapas, co wcześniej), a po
//      „Przyjechał” harmonogram od razu przechodzi na kolejny dzień odbioru (automat tego dnia już nie zamawia);
//   2. zamówienie obejmuje przesyłki, które nie są w żadnym przyjętym odbiorze (lista przesyłek zleceń, także
//      wczorajszych: tylko z naszego zapisu, bez odczytu wczorajszego odbioru u przewoźnika; ręczne zamawianie i pasek
//      biorą tylko zlecenia od dziś) i czekają na kuriera wg `czekaNaKuriera`; przesyłka sprzed dzisiejszej północy
//      tylko z udanym odczytem śledzenia z ostatnich `ZAPAS_SLEDZENIA_MIN` minut;
//   3. automat zaczyna dzień o `START_DNIA_MIN` (przesyłki z poprzednich dni idą w pierwszym zamówieniu dnia), potem
//      zamawia, gdy najstarsza przesyłka czeka `OKNO_ZBIERANIA_MIN`, a najpóźniej `OSTATNIE_ZAMOWIENIE_MIN` przed
//      godziną graniczną (najwcześniej `OPOZNIENIE_AUTOMATU_MIN` po przesyłce); przesyłki na kolejny dzień czekają na
//      start tamtego dnia;
//   4. najwyżej `limit` przyjętych zamówień automatu na konto i dzień (ustawienie konta, domyślnie
//      `LIMIT_ZAMOWIEN_DOMYSLNY`); ostatnie miejsce w limicie czeka na ostatnie zamówienie dnia;
//   5. błąd przejściowy (sieć, limit zapytań, 5xx, długa odpowiedź) = ponowienie z rosnącym odstępem, bez liczenia do
//      limitu odmów; pewna odmowa przesyłki (wskazana w powodzie albo dwie odmowy z jej udziałem) wyłącza ją z
//      automatu do zmiany jej stanu albo ręcznego zamówienia, a jedna odmowa grupy bez wskazania dzieli ją przy
//      kolejnej próbie na pojedyncze przesyłki;
//   6. automat staje na dzień (z alertem i zdaniem „automat zatrzymany dziś” na pasku): `MAX_ODMOW_PO_PRZESYLKACH`
//      kliknięć z samymi pewnymi odmowami bez wyjaśnienia (pewna odmowa bez wysłania liczy się tak samo), niewiadoma,
//      ręczne „nie przyjął”.

/** Okno zbierania: automat zamawia, gdy najstarsza przesyłka czeka tyle minut (kolejne dołączają do zamówienia). */
export const OKNO_ZBIERANIA_MIN = 60
/** Ostatnie zamówienie na dziś tyle minut przed godziną graniczną. */
export const OSTATNIE_ZAMOWIENIE_MIN = 30
/** Początek dnia pracy automatu (czas polski): wcześniej nie zamawia, także dla przesyłek z poprzednich dni. */
export const START_DNIA_MIN = 7 * 60
/** Najwięcej kliknięć automatu z samymi pewnymi odmowami (bez przesyłki, która je wyjaśnia) na dzień odbioru. */
export const MAX_ODMOW_PO_PRZESYLKACH = 2
/** Domyślny limit przyjętych zamówień automatu na konto i dzień (pole konta `zamawianieKurieraAutomatLimit`). */
export const LIMIT_ZAMOWIEN_DOMYSLNY = 3
/** Tyle pewnych odmów z udziałem przesyłki wyłącza ją z automatu. */
export const ODMOWY_PRZESYLKI_STOP = 2

/** Odstęp ponowienia po n-tym błędzie przejściowym z rzędu: 5, 10, 20, potem co 30 minut. */
export const odstepPonowieniaMin = (n: number) => Math.min(30, 5 * 2 ** Math.max(0, n - 1))

/** Limit przyjętych zamówień z pola konta: liczba całkowita 1–20, inaczej domyślny. */
export function limitZamowien(v: unknown): number {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 20 ? n : LIMIT_ZAMOWIEN_DOMYSLNY
}

/** Zlecenie odbioru konta z listą przesyłek (do wyłączeń przesyłek i limitów). */
export interface WierszOdbioru {
  /** Id zlecenia (do kluczy alertów); opcjonalne w danych testowych. */
  id?: string
  stan: string
  dzien: string
  /** Numery przesyłek z komendy zlecenia; pusta = zlecenie sprzed listy przesyłek. */
  refs: readonly string[]
  /** `failureKind` zlecenia (TRWALY, PRZEJSCIOWY, NIEJEDNOZNACZNY, RECZNE). */
  rodzaj: string | null
  automat: boolean
  /** createdAt = chwila odczytu listy kliknięcia (wspólna dla wierszy jednego kliknięcia). */
  klikMs: number
  /** updatedAt = chwila wyniku. */
  wynikMs: number
  powod: string | null
}

/** Pewna odmowa przewoźnika (nie przejściowa, nie ręczne „nie przyjął”). */
export const odmowaPewna = (w: Pick<WierszOdbioru, 'stan' | 'rodzaj'>) => w.stan === 'BLAD' && w.rodzaj === 'TRWALY'

export interface OcenaPrzesylki {
  /** Wyłączona z automatu: wymaga ręcznej decyzji. */
  wylaczona: boolean
  /** Jedna pewna odmowa grupy bez wskazania: kolejna próba wysyła tę przesyłkę osobno. */
  pojedynczo: boolean
  /** Najnowsza odmowa z jej udziałem (powód do alertu). */
  odmowa: WierszOdbioru | null
}

/**
 * Stan przesyłki po odmowach (pkt 5 reguły). Liczą się pewne odmowy z jej udziałem po ostatniej zmianie stanu przesyłki
 * (`stanOdMs`, np. trackStateSince) i po ostatnim ręcznym zamówieniu z jej udziałem (wiersz człowieka, który nie jest
 * odmową).
 */
export function ocenPrzesylkePoOdmowach(ref: string, wiersze: readonly WierszOdbioru[], stanOdMs: number | null): OcenaPrzesylki {
  const jej = wiersze.filter((w) => w.refs.includes(ref))
  const reset = Math.max(stanOdMs ?? 0, ...jej.filter((w) => !w.automat && w.stan !== 'BLAD').map((w) => w.klikMs))
  // odmowa z zaległością u przewoźnika nic nie mówi o przesyłce: nie dzieli na pojedyncze i nie wyłącza przesyłki
  const odmowy = jej.filter((w) => odmowaPewna(w) && !odmowaZaleglosci(w) && w.wynikMs > reset).sort((a, b) => b.wynikMs - a.wynikMs)
  const wskazana = odmowy.some((w) => (w.powod ?? '').includes(ref))
  const wylaczona = wskazana || odmowy.length >= ODMOWY_PRZESYLKI_STOP
  return { wylaczona, pojedynczo: !wylaczona && odmowy.length === 1 && odmowy[0]!.refs.length > 1, odmowa: odmowy[0] ?? null }
}

/**
 * Kod odmowy odbioru oznaczający zaległość firmy u przewoźnika (np. `PICKUP_INPOST_DEBT_COLLECTION`). Adapter zostawia
 * ten kod w powodzie odmowy; do spłaty każde kolejne zamówienie odbioru u tego przewoźnika też będzie odrzucone.
 */
export const KOD_ZALEGLOSCI_RE = /\b([A-Z][A-Z0-9_]*)_DEBT_COLLECTION\b/

/** Pewna odmowa z powodu zaległości u przewoźnika. */
export const odmowaZaleglosci = (w: Pick<WierszOdbioru, 'stan' | 'rodzaj' | 'powod'>) => odmowaPewna(w) && KOD_ZALEGLOSCI_RE.test(w.powod ?? '')

/**
 * Przewoźnicy, dla których automat na dzień `dzien` nie zamawia już kuriera, bo Allegro odrzuciło zamówienie odbioru
 * z powodu zaległości u przewoźnika: wystarczy jedna taka odmowa zlecenia automatu. Przewoźnik = wspólny przewoźnik
 * przesyłek zlecenia, a przy przesyłkach kilku przewoźników ten z nich, którego nazwę niesie kod odmowy
 * (`PICKUP_<przewoźnik>_DEBT_COLLECTION`). Działa także przy jednym przewoźniku w „Przewoźnik odbioru”.
 */
export function przewoznicyZZalegloscia(zamowienia: readonly WierszOdbioru[], dzien: string | null, przewoznicy: ReadonlyMap<string, string>): Set<string> {
  const out = new Set<string>()
  if (!dzien) return out
  for (const z of zamowienia) {
    if (z.dzien !== dzien || !z.automat || !odmowaZaleglosci(z) || !z.refs.length) continue
    const p = przewoznikZaleglosci(z.powod, z.refs, przewoznicy)
    if (!p) continue
    // odbiór zamówiony ręcznie po tej odmowie (przesyłki tego przewoźnika albo już poza listą czekających) = zaległość
    // spłacona albo wyjaśniona: automat znowu zamawia u tego przewoźnika
    const reczny = zamowienia.some((r) => r.dzien === dzien && !r.automat && r.stan === 'ZAMOWIONY' && r.klikMs > z.wynikMs && r.refs.some((ref) => (przewoznicy.get(ref) ?? p) === p))
    if (!reczny) out.add(p)
  }
  return out
}

/**
 * Przewoźnik odmowy z zaległością (`powod` z kodem `KOD_ZALEGLOSCI_RE`) dla przesyłek `refs`: ten, którego nazwę niesie
 * kod, gdy jest wśród przewoźników przesyłek albo żadna przesyłka nie ma już znanego przewoźnika (zeszły z listy
 * czekających); inaczej wspólny przewoźnik przesyłek. null = nie wiadomo albo to nie odmowa z zaległością.
 */
export function przewoznikZaleglosci(powod: string | null, refs: readonly string[], przewoznicy: ReadonlyMap<string, string>): string | null {
  const kod = KOD_ZALEGLOSCI_RE.exec(powod ?? '')
  if (!kod) return null
  const c = new Set(refs.map((r) => przewoznicy.get(r) ?? ''))
  const zKodu = (kod[1] ?? '').replace(/^PICKUP_/, '')
  if (zKodu && (c.has(zKodu) || (c.size === 1 && c.has('')))) return zKodu
  if (c.size === 1 && !c.has('')) return [...c][0]!
  return null
}

/**
 * Przewoźnicy u pośrednika, dla których automat na dzień odbioru `dzien` przestaje zamawiać kuriera (stosowane tylko,
 * gdy „Przewoźnik odbioru” obejmuje kilku przewoźników): zlecenia automatu z pewną odmową, w których wszystkie przesyłki
 * mają tego samego znanego przewoźnika, w co najmniej MAX_ODMOW_PO_PRZESYLKACH różnych kliknięciach, oraz przewoźnicy
 * z zaległością (`przewoznicyZZalegloscia`, już po pierwszej odmowie). Liczy się każde
 * takie zlecenie, także w kliknięciu z przyjętym odbiorem innego przewoźnika. Przesyłki takiego przewoźnika automat
 * traktuje jak wyłączone, więc ich odmowy nie zatrzymują automatu dla paczek pozostałych przewoźników konta.
 * `przewoznicy` = przewoźnik po numerze przesyłki (wielkie litery); przesyłka bez wpisu = nieznany (zlecenie się nie liczy).
 */
export function przewoznicyBezOdbioruNaDzien(zamowienia: readonly WierszOdbioru[], dzien: string | null, przewoznicy: ReadonlyMap<string, string>): Set<string> {
  const out = przewoznicyZZalegloscia(zamowienia, dzien, przewoznicy)
  if (!dzien) return out
  const kliki = new Map<string, Set<number>>()
  for (const z of zamowienia) {
    if (z.dzien !== dzien || !z.automat || !odmowaPewna(z) || !z.refs.length) continue
    const c = new Set(z.refs.map((r) => przewoznicy.get(r) ?? ''))
    if (c.size !== 1 || c.has('')) continue
    const [p] = [...c] as [string]
    kliki.set(p, (kliki.get(p) ?? new Set<number>()).add(z.klikMs))
  }
  for (const [p, k] of kliki) if (k.size >= MAX_ODMOW_PO_PRZESYLKACH) out.add(p)
  return out
}

export interface PrzesylkaAutomatu {
  ref: string
  utworzonaMs: number
  /** Ostatni UDANY odczyt śledzenia (ms) albo null; liczy się przy przesyłkach sprzed dzisiejszej północy. */
  sprawdzonaMs: number | null
  /** Wyłączona z automatu po odmowach (`ocenPrzesylkePoOdmowach`). */
  wylaczona: boolean
}

/** Stan automatu konta na dzień odbioru (zapisywany przez host): błędy przejściowe z rzędu i zatrzymanie. */
export interface StanAutomatuDnia {
  przejsciowe: number
  ostatniaMs: number | null
  /** Pewne odmowy bez wysłania (nic nie zarezerwowano): liczą się do limitu odmów dnia. */
  bezWyslania: number
  /** Lista przesyłek (`podpisListy`) ostatniej odmowy bez wysłania: ta sama lista nie wraca do przewoźnika. */
  lista: string | null
  /** Powód ostatniej odmowy bez wysłania (dla paska). */
  powod: string | null
}

export const STAN_AUTOMATU_PUSTY: StanAutomatuDnia = { przejsciowe: 0, ostatniaMs: null, bezWyslania: 0, lista: null, powod: null }

/** Podpis listy przesyłek (posortowane numery; krótki skrót przy długiej liście). */
export function podpisListy(refs: readonly string[]): string {
  const s = [...refs].sort().join(',')
  if (s.length <= 200) return s
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0
  return `${refs.length}:${h.toString(36)}`
}

export interface WejscieAutomatuPoPrzesylkach {
  /** Dzień odbioru z harmonogramu z oknem, które da się jeszcze zamówić; null = brak harmonogramu. */
  dzien: string | null
  dzis: string
  terazMs: number
  terazMin: number
  dzienRoboczy: boolean
  /** Godzina graniczna dziś (`zamkniecieDnia`), gdy dzień odbioru to dziś; null = brak. */
  granicaMin: number | null
  startMin: number
  polnocDzisMs: number
  /** Przesyłki konta poza przyjętymi odbiorami (to samo co licznik na pasku). */
  przesylki: readonly PrzesylkaAutomatu[]
  /** Zlecenia konta (ostatnie dni). */
  zamowienia: readonly WierszOdbioru[]
  limit: number
  stan: StanAutomatuDnia
}

export type DecyzjaPoPrzesylkach =
  /** `lista` = podpis listy przesyłek, które automat chce zamówić (`podpisListy`). */
  | { decyzja: 'ZAMOW'; nowe: number; drugi: boolean; lista: string }
  /** `kiedyMin` = minuta (dziś), o której automat zamówi, jeśli nic się nie zmieni; null = nie dziś albo nie wiadomo. */
  | { decyzja: 'CZEKA'; powod: string; nowe: number; kiedyMin: number | null; poPrzyjetym?: boolean }
  /** `zatrzymany` = automat stoi do końca dnia (pasek: „automat zatrzymany dziś”). */
  | { decyzja: 'STOP'; powod: string; alert: boolean; nowe: number; zatrzymany: boolean }

const slowoPrzesylek = (n: number) => (n === 1 ? 'przesyłka' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'przesyłki' : 'przesyłek')
const dzienDM = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`
const ileCzeka = (n: number) => `${n} ${slowoPrzesylek(n)} ${n === 1 ? 'czeka' : slowoPrzesylek(n) === 'przesyłki' ? 'czekają' : 'czeka'} na kuriera`
const zatrzymany = (powod: string, alert: boolean, nowe: number): DecyzjaPoPrzesylkach => ({ decyzja: 'STOP', powod, alert, nowe, zatrzymany: true })

/** Kliknięcia (chwile odczytu listy) z przyjętym zleceniem automatu na dzień. */
export function przyjeteAutomatu(zamowienia: readonly WierszOdbioru[], dzien: string): number {
  return new Set(zamowienia.filter((z) => z.dzien === dzien && z.automat && z.stan === 'ZAMOWIONY').map((z) => z.klikMs)).size
}

/** Czy automat modułu po przesyłkach ma teraz zamówić odbiór (reguła na górze sekcji). Czysta, bez sieci. */
export function ocenAutomatuPoPrzesylkach(w: WejscieAutomatuPoPrzesylkach): DecyzjaPoPrzesylkach {
  if (w.zamowienia.some((z) => z.stan === 'TWORZENIE')) return { decyzja: 'STOP', powod: 'zamówienie odbioru jest w toku', alert: false, nowe: 0, zatrzymany: false }
  if (w.zamowienia.some((z) => z.stan === 'NIEJEDNOZNACZNY'))
    return zatrzymany('nie wiadomo, czy przewoźnik przyjął jedno z zamówień odbioru (alert już jest): sprawdź w Allegro, zaznacz wynik przy pasku i zamów ręcznie, jeśli trzeba', false, 0)
  const pewne = w.przesylki.filter((p) => !p.wylaczona && (p.utworzonaMs >= w.polnocDzisMs || (p.sprawdzonaMs !== null && p.sprawdzonaMs >= w.terazMs - ZAPAS_SLEDZENIA_MIN * 60_000)))
  const n = pewne.length
  if (!w.dzien) return { decyzja: 'STOP', powod: 'brak harmonogramu odbiorów tego przewoźnika (Ustawienia → Wysyłka i druk → Przewoźnicy), więc automat nie wie, na który dzień zamówić odbiór', alert: false, nowe: n, zatrzymany: false }
  if (!w.dzienRoboczy) return { decyzja: 'STOP', powod: 'dzień odbioru z harmonogramu jest dniem wolnym', alert: false, nowe: n, zatrzymany: false }
  const dnia = w.zamowienia.filter((z) => z.dzien === w.dzien)
  if (dnia.some((z) => z.stan === 'BLAD' && z.rodzaj === 'RECZNE')) return zatrzymany('zamówienie odbioru na ten dzień zaznaczono ręcznie jako nieprzyjęte; kolejne zamówienie tylko ręcznie', false, n)
  // limit odmów: kliknięcia bez żadnego przyjętego odbioru, z pewną odmową, której nie wyjaśnia wyłączona przesyłka,
  // i pewne odmowy bez wysłania
  const wylaczone = new Set(w.przesylki.filter((p) => p.wylaczona).map((p) => p.ref))
  const czekajaNiewylaczone = new Set(w.przesylki.filter((p) => !p.wylaczona).map((p) => p.ref))
  const przyjeteKliki = new Set(dnia.filter((z) => z.stan === 'ZAMOWIONY').map((z) => z.klikMs))
  // odmowa z zaległością wyłącza tylko swojego przewoźnika (`przewoznicyZZalegloscia`), nie całe konto;
  // gdy jej przesyłka dalej czeka niewyłączona (np. przewoźnik przesyłki nieznany), liczy się do limitu jak zwykła
  const zaleglosciBezLimitu = (z: WierszOdbioru) => odmowaZaleglosci(z) && !z.refs.some((r) => czekajaNiewylaczone.has(r))
  const odmowy = new Set(dnia.filter((z) => z.automat && odmowaPewna(z) && !zaleglosciBezLimitu(z) && !przyjeteKliki.has(z.klikMs) && !z.refs.some((r) => wylaczone.has(r))).map((z) => z.klikMs)).size + w.stan.bezWyslania
  if (odmowy >= MAX_ODMOW_PO_PRZESYLKACH) return zatrzymany(`przewoźnik ${odmowy} razy odrzucił zamówienie automatu na ten dzień${w.stan.powod ? ` (ostatnio: ${w.stan.powod})` : ' (powody w alertach)'}; zamów ręcznie`, true, n)
  if (!n) {
    if (w.przesylki.some((p) => !p.wylaczona))
      return { decyzja: 'CZEKA', powod: `${w.przesylki.filter((p) => !p.wylaczona).length} ${slowoPrzesylek(w.przesylki.filter((p) => !p.wylaczona).length)} sprzed dziś bez świeżego odczytu śledzenia: automat zamówi odbiór, gdy przewoźnik potwierdzi, że dalej czekają (albo zamów ręcznie)`, nowe: 0, kiedyMin: null }
    return { decyzja: 'CZEKA', powod: 'zamówi odbiór po pierwszej przesyłce z numerem nadania', nowe: 0, kiedyMin: null }
  }
  if (w.dzien !== w.dzis) return { decyzja: 'CZEKA', powod: `${ileCzeka(n)} na ${dzienDM(w.dzien)}: automat zamówi odbiór w dniu odbioru od ${hm(w.startMin)}`, nowe: n, kiedyMin: null }
  if (w.terazMin < w.startMin) return { decyzja: 'CZEKA', powod: `${ileCzeka(n)}: automat zamówi odbiór od ${hm(w.startMin)}`, nowe: n, kiedyMin: w.startMin }
  const ostatnie = w.granicaMin === null ? null : w.granicaMin - OSTATNIE_ZAMOWIENIE_MIN
  const poOstatnim = ostatnie !== null && w.terazMin >= ostatnie
  const uzyte = przyjeteAutomatu(w.zamowienia, w.dzien)
  if (uzyte >= w.limit) return { decyzja: 'STOP', powod: `${ileCzeka(n)}, a automat złożył już dziś ${uzyte} ${uzyte === 1 ? 'zamówienie' : uzyte < 5 ? 'zamówienia' : 'zamówień'} odbioru (limit konta): pojadą w następnym dniu odbioru albo zamów ręcznie`, alert: false, nowe: n, zatrzymany: false }
  if (!poOstatnim && ostatnie !== null && w.limit > 1 && uzyte >= w.limit - 1)
    return { decyzja: 'CZEKA', powod: `${ileCzeka(n)}: automat zamówi odbiór o ${hm(ostatnie)} (ostatnie zamówienie dnia, limit ${w.limit} zamówień)`, nowe: n, kiedyMin: ostatnie }
  if (w.stan.przejsciowe > 0 && w.stan.ostatniaMs !== null) {
    const ponowMs = w.stan.ostatniaMs + odstepPonowieniaMin(w.stan.przejsciowe) * 60_000
    if (w.terazMs < ponowMs) {
      const kiedy = w.terazMin + Math.ceil((ponowMs - w.terazMs) / 60_000)
      return { decyzja: 'CZEKA', powod: `${ileCzeka(n)}: poprzednia próba nie doszła do przewoźnika (chwilowy błąd), automat ponowi o ${hm(kiedy)}`, nowe: n, kiedyMin: kiedy }
    }
  }
  const lista = podpisListy(pewne.map((p) => p.ref))
  if (w.stan.lista !== null && w.stan.lista === lista)
    return { decyzja: 'CZEKA', powod: `${ileCzeka(n)}, ale poprzednia próba dla tych przesyłek nic nie zamówiła${w.stan.powod ? ` (${w.stan.powod})` : ''}: automat spróbuje znowu z nową przesyłką, albo zamów ręcznie`, nowe: n, kiedyMin: null }
  const drugi = dnia.some((z) => z.stan === 'ZAMOWIONY')
  const najstarsza = Math.min(...pewne.map((p) => p.utworzonaMs))
  const czeka = Math.floor((w.terazMs - najstarsza) / 60_000)
  if (czeka >= OKNO_ZBIERANIA_MIN || (czeka >= OPOZNIENIE_AUTOMATU_MIN && poOstatnim)) return { decyzja: 'ZAMOW', nowe: n, drugi, lista }
  const zaOkno = w.terazMin + (OKNO_ZBIERANIA_MIN - czeka)
  const zaOpoznienie = w.terazMin + Math.max(0, OPOZNIENIE_AUTOMATU_MIN - czeka)
  const kiedy = Math.max(zaOpoznienie, ostatnie === null ? zaOkno : Math.min(zaOkno, ostatnie))
  const kto = drugi ? `${n} ${slowoPrzesylek(n)} ${n === 1 ? 'powstała' : slowoPrzesylek(n) === 'przesyłki' ? 'powstały' : 'powstało'} po zamówieniu odbioru` : ileCzeka(n)
  if (w.granicaMin !== null && kiedy >= w.granicaMin) return { decyzja: 'CZEKA', powod: `${kto} tuż przed godziną graniczną (${hm(w.granicaMin)}): automat zamówi ${n === 1 ? 'ją' : 'je'} w następnym dniu odbioru, albo zamów ręcznie`, nowe: n, kiedyMin: null, poPrzyjetym: drugi }
  return { decyzja: 'CZEKA', powod: `${kto}: automat zamówi ${n === 1 ? 'ją' : 'je'} o ${hm(kiedy)}`, nowe: n, kiedyMin: kiedy, poPrzyjetym: drugi }
}

/** Grupy z przesyłkami `pojedynczo` wydzielonymi do własnych grup (klucz grupy + `.j<n>`, ten sam przewoźnik transportu). */
export function wydzielPojedyncze(grupy: readonly GrupaOdbioru[], pojedynczo: ReadonlySet<string>): GrupaOdbioru[] {
  const out: GrupaOdbioru[] = []
  for (const g of grupy) {
    const osobne = g.przesylki.filter((id) => pojedynczo.has(id))
    if (!osobne.length || g.przesylki.length < 2) {
      out.push(g)
      continue
    }
    const reszta = g.przesylki.filter((id) => !pojedynczo.has(id))
    if (reszta.length) out.push({ ...g, przesylki: reszta })
    osobne.forEach((id, i) => out.push({ ...g, klucz: `${g.klucz || 'odbior'}.j${i + 1}`, opis: `${g.opis}, przesyłka osobno`, przesylki: [id] }))
  }
  return out
}
