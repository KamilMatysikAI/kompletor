// Ustawienia → Wysyłka i druk → Przewoźnicy → „Konta przewoźników” → przycisk „Gabaryty paczek”: przyciski gabarytów
// firmy per przewoźnik (nazwa, wymiary skrytki, limit wagi, włączony/wyłączony) i formaty dla metody dostawy
// (Wysyłam z Allegro: One Box, DPD Pickup, DHL POP, Orlen). Ekran pomocniczy, bez własnej pozycji w menu.
// Tylko z uprawnieniem `ustawienia`. Puste pole = wartość domyślna z kodu (pokazana jako podpowiedź w polu).
import { NaglowekStrony, PrzyciskLink } from '@/app/ui'
import { requirePermission } from '@/lib/panel/kontekst'
import { GABARYTY, type Gabaryt } from '@/lib/stanowisko/gabaryty'
import { czytajGabarytyFirmy, DOMYSLNE_WYMIARY, LIMIT_PRZEWOZNIKA_G } from '@/lib/wysylka/gabaryty-firmy'
import { FormularzGabarytow, type GrupaGabarytow, type OpisGabarytu } from './formularz'

export const metadata = { title: 'Gabaryty paczek' }

/** Kolejność i podział na przewoźników na ekranie (odbiór osobisty nie ma paczki, więc go tu nie ma). */
const GRUPY: { tytul: string; opis: string; gabaryty: Gabaryt[] }[] = [
  { tytul: 'InPost Paczkomaty', opis: 'Skrytki A, B i C w paczkomacie.', gabaryty: ['INPOST_A', 'INPOST_B', 'INPOST_C'] },
  {
    tytul: 'Wysyłam z Allegro',
    opis: 'Jeden zestaw A, B i C dla wszystkich metod dostawy Allegro. Inne formaty dla automatów Allegro, DPD, DHL czy Orlen ustawisz niżej, w „Formatach dla metody dostawy”. Wymiary domyślne są robocze (jak w paczkomatach InPost): wpisz te z cennika Allegro.',
    gabaryty: ['ALLEGRO_A', 'ALLEGRO_B', 'ALLEGRO_C'],
  },
  { tytul: 'Orlen Paczka', opis: 'Rozmiary S, M i L w automacie Orlen Paczka.', gabaryty: ['ORLEN_S', 'ORLEN_M', 'ORLEN_L'] },
  {
    tytul: 'Kurierzy',
    opis: 'Wymiary i wagę domyślnej paczki kuriera ustawiasz w karcie konta przewoźnika (ekran Konta przewoźników). Tu zmienisz nazwę przycisku, limit wagi i włączenie.',
    gabaryty: ['DPD', 'INPOST_KURIER', 'GLS', 'POCZTA_POLSKA'],
  },
]

function opis(g: Gabaryt): OpisGabarytu {
  const w = DOMYSLNE_WYMIARY[g]
  const lim = LIMIT_PRZEWOZNIKA_G[g]
  return { gabaryt: g, nazwa: GABARYTY[g], wymiary: w ? [w[0], w[1], w[2]] : null, limitPrzewoznikaKg: lim !== undefined ? lim / 1000 : null }
}

export default async function GabarytyPaczek() {
  const ctx = await requirePermission('ustawienia')
  const org = await ctx.db.organization.findFirst({ select: { settings: true } })
  const wpisy = czytajGabarytyFirmy(org?.settings ?? null)
  const grupy: GrupaGabarytow[] = GRUPY.map((g) => ({ tytul: g.tytul, opis: g.opis, gabaryty: g.gabaryty.map(opis) }))
  return (
    <>
      <NaglowekStrony
        tytul="Gabaryty paczek"
        podtytul="Przyciski gabarytów na stanowisku pakowania i przy tworzeniu przesyłki: nazwa, wymiary skrytki i limit wagi. Puste pole = wartość domyślna (szara podpowiedź w polu)."
        akcje={
          <PrzyciskLink href="/ustawienia/przewoznicy/konta" wariant="cichy">
            Konta przewoźników
          </PrzyciskLink>
        }
      />
      <FormularzGabarytow grupy={grupy} wpisy={wpisy} />
    </>
  )
}
