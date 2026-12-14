// baner konta hostingu firmy nad treścią każdego ekranu (okres próbny, zaległa płatność, zawieszenie,
// przekroczony limit pakietu, wiadomość od dostawcy). Firma bez konta hostingu nie ma banera.
import { Baner } from '@/app/ui'
import type { Baner as BanerDane } from '@/lib/hosting/konto'

const TON = { info: 'info', ostrzezenie: 'ostrzezenie', blokada: 'blad' } as const

export function BanerHostingu({ baner }: { baner: BanerDane }) {
  return (
    <Baner ton={TON[baner.rodzaj]} tytul={`${baner.tytul}.`} rola={baner.rodzaj === 'blokada' ? 'alert' : 'note'}>
      {baner.tresc.join(' ')}
    </Baner>
  )
}
