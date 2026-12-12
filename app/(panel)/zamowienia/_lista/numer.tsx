'use client'

import { useState } from 'react'

export function NumerZamowienia({ numer }: { numer: string }) {
  const [wynik, setWynik] = useState('')
  const kopiuj = async () => {
    try {
      await navigator.clipboard.writeText(numer)
      setWynik('Skopiowano')
    } catch {
      setWynik('Nie udało się skopiować')
    }
    setTimeout(() => setWynik(''), 1500)
  }
  return (
    <button type="button" className="numer-zamowienia" onClick={kopiuj} aria-label={`Kopiuj numer ${numer}`} title={`Kopiuj ${numer}`}>
      {numer}
      <span className="small" role="status">{wynik && ` · ${wynik}`}</span>
    </button>
  )
}
