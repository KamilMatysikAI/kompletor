// Nazwa ciasteczka sesji — osobny plik bez zależności, żeby proxy (Next) nie ciągnął kodu bazy.
// W produkcji prefiks __Host- (przeglądarka przyjmie je tylko z Secure, path=/ i bez Domain — utwardzenie z
// przeglądu, drobne 11). Lokalnie i w testach po http (COOKIE_SECURE=false) zwykła nazwa.
export const SESSION_COOKIE =
  process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false' ? '__Host-kompletor_sesja' : 'kompletor_sesja'

// ścieżka żądania, którą proxy wpisuje do nagłówka żądania (nadpisując to, co przysłał klient), żeby
// requireSession (lib/panel/kontekst.ts) wiedział, że jest na ekranie zmiany hasła — layout panelu woła go na każdej
// stronie, więc bez tego przekierowanie na /ustawienia/haslo wróciłoby do siebie samego.
/** Atrybuty ciasteczka sesji: jedno źródło dla logowania, zaproszenia i kreatora /start. */
export function sessionCookieOpts(expires: Date) {
  return { httpOnly: true, sameSite: 'lax' as const, secure: SESSION_COOKIE.startsWith('__Host-'), path: '/', expires }
}

/**
 * Ostrzeżenie do logu, gdy panel stoi za HTTPS (`X-Forwarded-Proto: https` od serwera przed panelem), a ciasteczko sesji
 * nie ma Secure (compose.yaml domyślnie `COOKIE_SECURE=false`, żeby self-host po http się logował). `null` = w porządku.
 */
export function ostrzezenieCiasteczka(forwardedProto: string | null, secure = SESSION_COOKIE.startsWith('__Host-')): string | null {
  if (secure || !forwardedProto?.split(',').some((p) => p.trim().toLowerCase() === 'https')) return null
  return '[bezpieczenstwo] Panel działa za HTTPS, a ciasteczko sesji nie ma atrybutu Secure. Ustaw KOMPLETOR_COOKIE_SECURE=true (compose.yaml) albo COOKIE_SECURE=true i uruchom panel ponownie (docs/instalacja.md, „Wystawienie za HTTPS”).'
}

export const PATH_HEADER = 'x-kompletor-sciezka'
/** metoda żądania od proxy (nadpisana, nie od klienta): trasy API panelu odmawiają zapisu zawieszonej firmie. */
export const METHOD_HEADER = 'x-kompletor-metoda'
export const PASSWORD_PATH = '/ustawienia/haslo'
