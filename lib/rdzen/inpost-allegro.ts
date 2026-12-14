export function rodzajInpostAllegro(metoda: string | null | undefined): 'locker' | 'mini' | 'courier' | 'unknown' | null {
  if (!metoda || !/\binpost\b/i.test(metoda)) return null
  const nazwa = metoda.trim().replace(/\s+/g, ' ').replace(/^allegro /i, '').replace(/ (?:za pobraniem|pobranie|\(pobranie\))$/i, '')
  if (/^(?:paczkomaty?|automat|locker) inpost$/i.test(nazwa)) return 'locker'
  if (/^mini\s?kurier(?:\s?24 inpost| inpost 24)$/i.test(nazwa)) return 'mini'
  if (/^kurier(?:\s?24)? inpost$/i.test(nazwa)) return 'courier'
  return 'unknown'
}
