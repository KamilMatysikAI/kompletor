'use client'
// Pasek akcji na zaznaczonych produktach: „Etykiety z szablonu (N)” otwiera ekran hurtowego generowania
// (/produkty/pliki-druku/z-szablonu) z zaznaczonymi produktami w adresie (powtarzane `p`). Zwykły formularz GET,
// nic nie zapisuje: wybór rodzaju, daty i start generowania są na tamtym ekranie.
import { Przycisk, ZaznaczoneUkryte, useZaznaczenie } from '@/app/ui'

export const EKRAN_Z_SZABLONU = '/produkty/pliki-druku/z-szablonu'

export function EtykietyZSzablonu({ maks }: { maks: number }) {
  const z = useZaznaczenie()
  const ile = z.wybrane.size
  return (
    <form className="inline" method="get" action={EKRAN_Z_SZABLONU} title="Nowa data na etykietach z szablonu dla zaznaczonych produktów. Rodzaj i datę wybierzesz na następnym ekranie.">
      <ZaznaczoneUkryte nazwa="p" />
      <Przycisk type="submit" rozmiar="sm" powodWylaczenia={ile > maks ? `najwyżej ${maks} produktów naraz` : undefined}>
        Etykiety z szablonu ({ile})
      </Przycisk>
    </form>
  )
}
