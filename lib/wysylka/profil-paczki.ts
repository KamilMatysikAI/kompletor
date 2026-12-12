import type { Carrier } from '@prisma/client'
import type { Gabaryt } from '../stanowisko/gabaryty'

export const OPERATORZY_PROFILU = {
  shipx: 'InPost ShipX',
  allegro: 'Wysyłam z Allegro',
  basecourier: 'Base Courier (BL Paczka)',
} as const

type OperatorProfilu = keyof typeof OPERATORZY_PROFILU

export interface ProfilPaczki {
  id: string
  nazwa: string
  lengthCm: number
  widthCm: number
  heightCm: number
  weightG: number
  wagaGabarytowa?: boolean
  operator?: OperatorProfilu
  ukryty?: boolean
}

export type RecznaPaczka = Pick<ProfilPaczki, 'lengthCm' | 'widthCm' | 'heightCm' | 'weightG'>

export function poprawnaRecznaPaczka(value: unknown): value is RecznaPaczka {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const p = value as Record<string, unknown>
  return ['lengthCm', 'widthCm', 'heightCm', 'weightG'].every((key) => {
    const n = p[key]
    return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= (key === 'weightG' ? 100_000 : 300)
  })
}

export function recznaDlaModulu(klucz: string, carrier: Carrier | null): boolean {
  if (/^dpd\.services\.zapis\.v\d+$/.test(klucz)) return carrier === 'DPD' || carrier === 'DPD_EMPIK'
  if (/^allegro\.wysylam\.zapis\.v\d+$/.test(klucz)) return carrier !== null
  return /^(?:inpost\.shipx|basecourier)\.zapis\.v\d+$/.test(klucz) && (carrier === 'PACZKOMATY' || carrier === 'INPOST_KURIER')
}

const ID = /^[a-z0-9_]{1,32}$/
export const LIMIT_PROFILI_PACZEK = 20

export function profilDlaModulu(profil: ProfilPaczki, klucz: string): boolean {
  const operator = /^inpost\.shipx(?:\.zapis)?\.v\d+$/.test(klucz) ? 'shipx'
    : /^allegro\.wysylam(?:\.zapis)?\.v\d+$/.test(klucz) ? 'allegro'
      : /^basecourier(?:\.zapis)?\.v\d+$/.test(klucz) ? 'basecourier' : null
  return !profil.ukryty && operator !== null && (!profil.operator || profil.operator === operator)
}

export function odczytajProfile(value: unknown): ProfilPaczki[] {
  if (!Array.isArray(value)) return []
  const profile: ProfilPaczki[] = []
  const ids = new Set<string>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const p = entry as Record<string, unknown>
    if (typeof p.id !== 'string' || !ID.test(p.id) || ids.has(p.id) || typeof p.nazwa !== 'string' || !p.nazwa.trim() || p.nazwa.length > 60) return []
    if (p.operator !== undefined && p.operator !== 'shipx' && p.operator !== 'allegro' && p.operator !== 'basecourier') return []
    if (p.ukryty !== undefined && typeof p.ukryty !== 'boolean') return []
    const weightG = p.wagaGabarytowa === true
      ? Math.ceil(Number(p.lengthCm) * Number(p.widthCm) * Number(p.heightCm) / 4000) * 1000
      : p.weightG
    const values = [p.lengthCm, p.widthCm, p.heightCm, weightG]
    if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 100_000)) return []
    ids.add(p.id)
    profile.push({
      id: p.id, nazwa: p.nazwa.trim(), lengthCm: p.lengthCm as number, widthCm: p.widthCm as number,
      heightCm: p.heightCm as number, weightG: weightG as number,
      ...(p.wagaGabarytowa === true && { wagaGabarytowa: true }),
      ...(p.operator && { operator: p.operator }),
      ...(p.ukryty && { ukryty: true }),
    })
  }
  const objetosc = (p: ProfilPaczki) => p.lengthCm * p.widthCm * p.heightCm
  const paczkomat = (p: ProfilPaczki) => Number(/paczkomat/i.test(p.nazwa))
  return profile.sort((a, b) => paczkomat(b) - paczkomat(a) || objetosc(a) - objetosc(b))
}

export function miesciSieWLimicie(p: ProfilPaczki, limit: { length: number; width: number; height: number }): boolean {
  const boki = [p.lengthCm, p.widthCm, p.heightCm].sort((a, b) => b - a)
  const limity = [limit.length, limit.width, limit.height].sort((a, b) => b - a)
  return limity.every((v, i) => Number.isFinite(v) && v > 0 && boki[i]! <= v)
}

export function gabarytProfilu(profil: ProfilPaczki, klucz: string, carrier: Carrier | null): Gabaryt | null {
  if (!profilDlaModulu(profil, klucz)) return null
  if (klucz.startsWith('allegro.wysylam')) return 'ALLEGRO_A'
  if (carrier === 'PACZKOMATY') {
    const kody = ['INPOST_A', 'INPOST_B', 'INPOST_C'] as const
    return kody.find((_, i) => miesciSieWLimicie(profil, { length: 64, width: 38, height: [8, 19, 41][i]! })) ?? null
  }
  if (carrier === 'INPOST_KURIER') {
    if (klucz.startsWith('basecourier.') && (Math.max(profil.lengthCm, profil.widthCm, profil.heightCm) > 120 || profil.lengthCm + profil.widthCm + profil.heightCm > 220)) return null
    return 'INPOST_KURIER'
  }
  return null
}
