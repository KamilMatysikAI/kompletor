'use client'
// „Pobierz etykietę od przewoźnika” przy dodatkowej przesyłce bez pobranej etykiety (blok „Przesyłki” karty).
// Ta sama akcja co przy głównej w bloku nadania, po id przesyłki (serwer sprawdza uprawnienie i przynależność do
// zamówienia). Wynik jako toast; akcja robi `revalidatePath` karty, więc po udanym pobraniu blok sam pokazuje
// „Drukuj etykietę” i „Pobierz etykietę”.
import { useTransition } from 'react'
import { Przycisk, useToast } from '@/app/ui'
import { pobierzEtykieteAkcja } from './akcje-przesylka'

export function PobierzEtykieteDosylki({ orderId, id, opisId }: { orderId: string; id: string; opisId: string }) {
  const toast = useToast()
  const [trwa, start] = useTransition()
  const pobierz = () =>
    start(async () => {
      const r = await pobierzEtykieteAkcja(orderId, id)
      if (r.blad) toast.blad(r.blad)
      else if (r.info) toast.sukces(r.info)
    })
  return (
    <Przycisk rozmiar="sm" wariant="drugorzedny" onClick={pobierz} ladowanie={trwa} aria-describedby={opisId}>
      Pobierz etykietę od przewoźnika
    </Przycisk>
  )
}
