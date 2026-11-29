'use client'
// „Towar uzupełniony” przy produkcie na liście „Brakuje” (widok po produkcie): blokuje się na czas wysyłki formularza
// i na czas sprawdzenia w tle (odczyt wFirmy w workerze), żeby drugie kliknięcie nie zlecało drugiego sprawdzenia.
import { useFormStatus } from 'react-dom'
import { towarUzupelnionyProdukt } from './akcje'

export function TowarUzupelnionyProdukt({ productId, nazwa, powrot, trwa, zWfirmy }: { productId: string; nazwa: string; powrot: string; trwa: boolean; zWfirmy: boolean }) {
  return (
    <form action={towarUzupelnionyProdukt} className="braki-towar">
      <input type="hidden" name="produkt" value={productId} />
      <input type="hidden" name="nazwa" value={nazwa} />
      <input type="hidden" name="powrot" value={powrot} />
      <Przycisk trwa={trwa} zWfirmy={zWfirmy} />
    </form>
  )
}

function Przycisk({ trwa, zWfirmy }: { trwa: boolean; zWfirmy: boolean }) {
  const { pending } = useFormStatus()
  const zajety = pending || trwa
  return (
    <button
      className="btn small"
      type="submit"
      disabled={zajety}
      aria-busy={zajety}
      title={
        zWfirmy
          ? 'Towar przyjęty w wFirmie? System odczyta stan tego produktu i od razu przydzieli go czekającym zamówieniom według kolejki.'
          : 'Towar już na stanie? System od razu przydzieli go czekającym zamówieniom według kolejki.'
      }
    >
      {zajety ? 'Sprawdzam…' : 'Towar uzupełniony'}
    </button>
  )
}
