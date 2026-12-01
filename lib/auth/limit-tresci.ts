// Limit treści żądań publicznych formularzy (logowanie, kreator /start, zaproszenie, reset hasła). Bez zależności: woła go
// proxy.ts.
//
// Limit treści w next.config.ts (2 MB; pliki idą osobną trasą poza proxy) jest jeden dla wszystkich ścieżek panelu. Next 16
// kopiuje treść żądania do pamięci, zanim proxy.ts może odpowiedzieć (klon treści dla proxy czeka na jej koniec), więc to
// sprawdzenie nie chroni przed samym buforowaniem: robi to limit w next.config.ts i na serwerze przed panelem
// (docs/instalacja.md, „Limit wielkości żądań”). Tutaj odcinamy to, co dzieje się dalej: parsowanie formularza akcji serwera (tekst pól w pamięci, hasło do
// porównania) dla żądań, które z przeglądarki nigdy nie przychodzą. Przeglądarka wysyła formularz z nagłówkiem
// Content-Length, a pola tych formularzy mają razem kilka KB.
export const PUBLIC_FORM_BODY_MAX_BYTES = 64 * 1024

// cała ścieżka formularza z podścieżkami (`/start/`, `/logowanie/x`): Next buforuje treść także przed odpowiedzią 404
const PUBLIC_FORMS = [/^\/(logowanie|start|zaproszenie|nie-pamietam-hasla|nowe-haslo)(\/.*)?$/]
const BEZ_TRESCI = new Set(['GET', 'HEAD', 'OPTIONS'])

export const KOMUNIKAT_ZA_DUZO = 'Żądanie jest za duże.'

/** `true`: żądanie do publicznego formularza ma treść ponad limit albo bez Content-Length (odmowa 413). */
export function publicFormBodyTooLarge(method: string, pathname: string, headers: { get(name: string): string | null }): boolean {
  if (BEZ_TRESCI.has(method.toUpperCase())) return false
  if (!PUBLIC_FORMS.some((r) => r.test(pathname))) return false
  const raw = headers.get('content-length')
  // strumień bez długości (Transfer-Encoding: chunked): przeglądarka tak formularza nie wysyła
  if (raw === null || !/^\d+$/.test(raw.trim())) return true
  return Number(raw.trim()) > PUBLIC_FORM_BODY_MAX_BYTES
}
