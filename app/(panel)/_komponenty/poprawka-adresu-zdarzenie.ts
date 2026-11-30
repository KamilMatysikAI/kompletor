// zdarzenie okna po udanej poprawce adresu albo punktu odbioru. Bloki, które trzymają stan z chwili
// otwarcia (nadanie przesyłki, formularz poprawki), odświeżają się po nim bez F5. Ogłasza je też „Zatwierdź”
// podziału adresu przez asystenta AI, więc formularz poprawki słucha zdarzeń z innych miejsc karty.
const ZDARZENIE_ADRES_POPRAWIONY = 'kompletor-adres-poprawiony'

/** Daje znać blokom tego zamówienia, że odbiorca się zmienił. */
export function ogloszPoprawkeAdresu(orderId: string): void {
  window.dispatchEvent(new CustomEvent<string>(ZDARZENIE_ADRES_POPRAWIONY, { detail: orderId }))
}

/** Subskrypcja zdarzenia dla jednego zamówienia; zwraca funkcję wypisania (do sprzątania w `useEffect`). */
export function naPoprawkeAdresu(orderId: string, f: () => void): () => void {
  const sluchacz = (e: Event) => {
    if ((e as CustomEvent<string>).detail === orderId) f()
  }
  window.addEventListener(ZDARZENIE_ADRES_POPRAWIONY, sluchacz)
  return () => window.removeEventListener(ZDARZENIE_ADRES_POPRAWIONY, sluchacz)
}

// odmowa przewoźnika albo ostrzeżenie podglądu wskazuje pole odbiorcy (np. „Firma” za długa); przycisk przy
// komunikacie otwiera formularz „Popraw adres albo punkt odbioru przed nadaniem” z kursorem w tym polu.
const ZDARZENIE_OTWORZ_POPRAWKE = 'kompletor-otworz-poprawke-adresu'

/** Id elementu formularza poprawki odbiorcy na karcie (po nim przycisk sprawdza, czy formularz w ogóle jest). */
export const idFormularzaPoprawki = (orderId: string) => `pa-szczegoly-${orderId}`

/** Prosi formularz poprawki tego zamówienia o otwarcie na polu `pole` (nazwa z `POLA` w popraw-adres.tsx). */
export function otworzPoprawkeAdresu(orderId: string, pole: string): void {
  window.dispatchEvent(new CustomEvent<{ orderId: string; pole: string }>(ZDARZENIE_OTWORZ_POPRAWKE, { detail: { orderId, pole } }))
}

/** Subskrypcja prośby o otwarcie formularza poprawki jednego zamówienia; zwraca funkcję wypisania. */
export function naOtwarciePoprawki(orderId: string, f: (pole: string) => void): () => void {
  const sluchacz = (e: Event) => {
    const d = (e as CustomEvent<{ orderId: string; pole: string }>).detail
    if (d?.orderId === orderId) f(d.pole)
  }
  window.addEventListener(ZDARZENIE_OTWORZ_POPRAWKE, sluchacz)
  return () => window.removeEventListener(ZDARZENIE_OTWORZ_POPRAWKE, sluchacz)
}
