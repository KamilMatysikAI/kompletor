'use client'
// „Drukuj kartę” w menu „Więcej” karty zamówienia: serwer druku (stanowisko użytkownika) albo
// „Pobierz PDF” (ten sam formularz co lista zamówień, POST /api/wydruki/karty). Karta z odbiorcą wg uprawnień
// zlecającego (robi to wydruk karty). Drukowanie karty zamówienia „Do realizacji” zaczyna zbieranie (T7).
// karta już drukowana: najpierw potwierdzenie z datą i osobą ostatniego wydruku (ponowny unieważnia poprzednią).
// zamówienie wysłane, anulowane albo bez towaru do zebrania dostaje wydruk informacyjny (bez kodu karty).
import { GrupaMenu, klasyPrzycisku, POZYCJA_MENU } from '@/app/ui'
import { FormularzKartPdf } from '../../_komponenty/pytanie-kart'
import { DrukujNaStanowisku, useStanowiskaDruku } from '../../_komponenty/druk'

export function DrukujKarte({ orderId }: { orderId: string }) {
  const stanowiska = useStanowiskaDruku()
  return (
    <GrupaMenu tytul="Karta zbierania">
      <DrukujNaStanowisku typ="karta" ids={[orderId]} etykieta="Drukuj kartę" stanowiska={stanowiska} informacyjne jedno />
      <FormularzKartPdf ids={[orderId]} informacyjne jedno zostawMenu className="" przyciskKlasa={klasyPrzycisku('cichy', 'md', POZYCJA_MENU)}>
        Pobierz PDF karty
      </FormularzKartPdf>
    </GrupaMenu>
  )
}
