'use client'
// Miniatura pozycji zamówienia ze zdjęciem z oferty kanału (`src`, lib/produkty/zdjecia-ofert.ts). Zdjęcie, które się
// nie wczyta (oferta zmieniła zdjęcia), ustępuje zwykłej miniaturze produktu albo zaślepce z inicjałami.
import { useState } from 'react'
import { Miniatura } from './miniatura'

export function MiniaturaOferty({ title, size = 28, zdjecie, src }: { title: string; size?: number; zdjecie?: string | null; src?: string | null }) {
  const [blad, setBlad] = useState<string>()
  if (!src || src === blad) return <Miniatura title={title} size={size} zdjecie={zdjecie} />
  const cls = size >= 72 ? 'pimg-lg' : size >= 40 ? 'pimg' : 'pimg pr-sm'
  return <img className={cls} src={src} referrerPolicy="no-referrer" alt="" width={size} height={size} loading="lazy" decoding="async" onError={() => setBlad(src)} />
}
