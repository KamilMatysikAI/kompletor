'use client'
// Przycisk „Towar uzupełniony” w ramce „Brakuje towaru”: blokuje się na czas wysyłki formularza i na czas
// sprawdzenia w tle (odczyt wFirmy w workerze), żeby drugie kliknięcie nie zlecało drugiego sprawdzenia.
import { useFormStatus } from 'react-dom'
import { towarUzupelnionyKarta } from './akcje-pozycje'

export function TowarUzupelniony({ orderId, trwa, zWfirmy }: { orderId: string; trwa: boolean; zWfirmy: boolean }) {
  return (
    <form action={towarUzupelnionyKarta}>
      <input type="hidden" name="zamowienie" value={orderId} />
      <Przycisk trwa={trwa} zWfirmy={zWfirmy} />
    </form>
  )
}

function Przycisk({ trwa, zWfirmy }: { trwa: boolean; zWfirmy: boolean }) {
  const { pending } = useFormStatus()
  const zajety = pending || trwa
  return (
    <button
      className="btn"
      type="submit"
      disabled={zajety}
      aria-busy={zajety}
      title={zWfirmy ? 'Brakujący towar już jest? System odczyta stan brakujących produktów z wFirmy i od razu przydzieli towar według kolejki.' : 'Brakujący towar już jest na stanie? System od razu przydzieli go według kolejki.'}
    >
      {zajety ? 'Sprawdzam…' : 'Towar uzupełniony'}
    </button>
  )
}
