import { WALUTY_REGUL_ALLEGRO } from './reguly-allegro'

export function limitDarmowegoUbezpieczenia(limity: unknown, usluga: string | null | undefined, waluta: string | null | undefined): number | null {
  if (!usluga || !WALUTY_REGUL_ALLEGRO.some((w) => w === waluta) || typeof limity !== 'string') return null
  const wpisy = [...limity.matchAll(/(?:^|,)\s*([^:]+):([A-Z]{3}):([^,]*)/g)]
  const pasujace = wpisy.filter((wpis) => wpis[1]?.trim() === usluga && wpis[2] === waluta)
  const limit = pasujace.length === 1 ? pasujace[0]?.[3]?.trim() : undefined
  return limit && /^\d+(\.\d{1,2})?$/.test(limit) && Number.isFinite(Number(limit)) ? Number(limit) : null
}

export function darmoweUbezpieczenie(
  { wartoscZamowienia, waluta }: { wartoscZamowienia?: number; waluta?: string | null },
  limity: unknown,
  usluga: string | null | undefined,
): number | null {
  if (!wartoscZamowienia || wartoscZamowienia <= 0 || !Number.isFinite(wartoscZamowienia)) return null
  const limit = limitDarmowegoUbezpieczenia(limity, usluga, waluta)
  return limit !== null && wartoscZamowienia <= limit ? wartoscZamowienia : null
}
