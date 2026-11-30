// Zakresy kluczy API. Czyste stałe i funkcje — bez bazy, używane przez trasy, ekran kluczy i testy.
// Nowy zakres = wpis tutaj, w UPRAWNIENIA_ZAKRESU + nowa migracja warunku "ApiKey_scopes" (lista dozwolonych wartości w bazie).
// `produkty:odczyt` i `raporty:odczyt` (nowe trasy /api/v1) oraz `mcp:odczyt` (serwer MCP /api/mcp dla
// agentów AI, migracja 20261106150000_mcp_a102). Klucz agenta ma osobny zakres: integracja z kluczem `stany:odczyt`
// nie dostaje narzędzi MCP, a klucz agenta nie dostaje tras REST.
// `obsluga:odczyt` (trasy /api/v1/obsluga/* dla chatbota obsługi klienta, migracja 20261116290000) jest zakresem
// osobnym: klucz z nim nie ma żadnego innego zakresu (walidacja przy tworzeniu, warunek w bazie i bramka
// requireApiKey), a założyć go może tylko osoba z uprawnieniem „Dane klienta”.
import { PERMISSIONS, type Permission } from '@/lib/auth/uprawnienia'

export const API_SCOPES = {
  'stany:odczyt': 'Odczyt stanów (GET /api/v1/stany)',
  'zamowienia:odczyt': 'Odczyt zamówień i słownika statusów (GET /api/v1/zamowienia, /api/v1/statusy)',
  'zamowienia:zapis': 'Dodawanie zamówień EasyTools (POST /api/v1/zamowienia)',
  'produkty:odczyt': 'Odczyt katalogu produktów (GET /api/v1/produkty)',
  'raporty:odczyt': 'Raporty: liczby dnia, braki, rezerwacje i sprzedaż z marżą (GET /api/v1/raporty/…)',
  'mcp:odczyt': 'Agent AI: narzędzia odczytu serwera MCP (POST /api/mcp)',
  'obsluga:odczyt': 'Obsługa klienta (chatbot): zamówienia klienta po e-mailu albo telefonie, bez danych osobowych w odpowiedzi (POST /api/v1/obsluga/…). Klucz tylko z tym zakresem',
} as const

export type ApiScope = keyof typeof API_SCOPES

/** Zakres obsługi klienta: klucz z nim nie ma innych zakresów. */
export const OBSLUGA_SCOPE = 'obsluga:odczyt' as const satisfies ApiScope

/** Kolejność wszystkich zakresów (zapis klucza, ekran). */
export const KOLEJNOSC_ZAKRESOW = Object.keys(API_SCOPES) as ApiScope[]

/** Zakresy ogólne, które wolno łączyć w jednym kluczu (wszystkie poza zakresem obsługi klienta). */
export const ALL_API_SCOPES = KOLEJNOSC_ZAKRESOW.filter((s) => s !== OBSLUGA_SCOPE)

/** Zakresy serwera MCP (ekran Ustawienia → Agenci AI). Zapis (`mcp:zapis`) dojdzie z narzędziami części B. */
export const MCP_SCOPES = ['mcp:odczyt'] as const satisfies readonly ApiScope[]
export type McpScope = (typeof MCP_SCOPES)[number]

/**
 * Uprawnienia panelu, które musi mieć osoba zakładająca klucz z danym zakresem: klucz nie daje więcej, niż jego
 * twórca widzi w panelu (ta sama zasada co przy nadawaniu uprawnień ludziom, lib/panel/uzytkownicy.ts). Dla każdego
 * zakresu uprawnienie, za którym w panelu stoją te same dane, które zwracają trasy i narzędzia zakresu:
 *  - `stany:odczyt`, `produkty:odczyt`: stany, katalog i cena sprzedaży bez ceny zakupu = lista i karta produktu
 *    (podgląd panelu);
 *  - `zamowienia:odczyt`: lista zamówień bez danych klienta (podgląd panelu) i reguły automatów
 *    (Ustawienia → Automaty, uprawnienie `ustawienia`);
 *  - `zamowienia:zapis`: nowe zamówienie z danymi klienta (adres, telefon, NIP w kształcie ogólnym) = Zamówienia →
 *    Dodaj zamówienie, gdzie dane klienta wpisuje tylko osoba z `klienci.dane`;
 *  - `raporty:odczyt`: liczby dnia, braki i rezerwacje (podgląd), sprzedaż z marżą i podpowiedzi sprzedażowe
 *    (ekran Raporty, `raporty.sprzedaz`);
 *  - `mcp:odczyt`: suma narzędzi agenta (zamówienia, automaty, stany, produkty, raporty z marżą);
 *  - `obsluga:odczyt`: zamówienia klienta po e-mailu i telefonie = pełne dane klienta.
 * `Record` po wszystkich zakresach: nowy zakres bez wpisu nie przejdzie kompilacji (i testu w zakresy.test.ts).
 */
export const UPRAWNIENIA_ZAKRESU: Record<ApiScope, readonly Permission[]> = {
  'stany:odczyt': ['panel.podglad'],
  'zamowienia:odczyt': ['panel.podglad', 'ustawienia'],
  'zamowienia:zapis': ['panel.podglad', 'zamowienia.dodawanie', 'klienci.dane'],
  'produkty:odczyt': ['panel.podglad'],
  'raporty:odczyt': ['panel.podglad', 'raporty.sprzedaz'],
  'mcp:odczyt': ['panel.podglad', 'ustawienia', 'raporty.sprzedaz'],
  'obsluga:odczyt': ['klienci.dane'],
}

/** Uprawnienia, których osobie brakuje do założenia klucza z zakresem `scope` (pusta lista = może). */
export function brakujaceDoZakresu(scope: ApiScope, uprawnienia: ReadonlySet<Permission>): Permission[] {
  return UPRAWNIENIA_ZAKRESU[scope].filter((p) => !uprawnienia.has(p))
}

/** Krótka nazwa uprawnienia do komunikatu i formularza (opis do pierwszego nawiasu albo dwukropka). */
export function nazwaUprawnienia(p: Permission): string {
  return PERMISSIONS[p].split(/[(:]/)[0]!.trim()
}

export function isApiScope(v: string): v is ApiScope {
  return Object.prototype.hasOwnProperty.call(API_SCOPES, v)
}

/** Przedrostek klucza: rozpoznanie w logach serwera proxy i w skanerach wycieków, bez treści klucza. */
export const API_KEY_PREFIX = 'kmp_'
/** kmp_ + 32 losowe bajty w base64url (43 znaki). */
export const API_KEY_RE = /^kmp_[A-Za-z0-9_-]{43}$/
/** Ile znaków klucza pokazuje ekran (kmp_ + 8): dość, żeby rozpoznać klucz, za mało, żeby go odtworzyć. */
export const API_KEY_SHOWN = 12

export const API_KEY_NAME_MAX = 80
