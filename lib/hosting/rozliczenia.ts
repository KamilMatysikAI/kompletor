// Ekran Ustawienia → Dokumenty i faktury → Rozliczenia (tylko w trybie hostingu): pakiet i stan konta, limity i zużycie
// w bieżącym miesiącu, dane do faktury, osoby do kontaktu i zaakceptowane dokumenty. Same odczyty klientem firmy (RLS);
// nic tu nie zapisuje. Te same liczniki co baner panelu i API operatora (lib/operator/zuzycie.ts).
import type { PrismaClient } from '@prisma/client'
import { parseProfilFirmy, brakiProfilu, type ProfilFirmy } from '@/lib/firma/profil'
import { liczbaKontKanalow, parseOkres, zuzycieFirmy } from '@/lib/operator/zuzycie'
import { liczbaOsobFirmy } from './baner-dane'
import { kontoHostinguFirmy, przekroczenia, type KontoHostinguDane } from './konto'

export interface WierszZuzycia {
  klucz: 'zamowienia' | 'uzytkownicy' | 'kontaKanalow'
  nazwa: string
  wartosc: number
  limit: number | null
  ponad: boolean
}

export interface WidokRozliczen {
  konto: KontoHostinguDane | null
  /** np. „listopad 2026” */
  miesiac: string
  zuzycie: WierszZuzycia[]
  ai: { wywolania: number; kosztGrosze: number }
  profil: ProfilFirmy
  brakiProfilu: string[]
}

const MIESIAC = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', month: 'long', year: 'numeric' })

export async function widokRozliczen(db: PrismaClient, now = new Date()): Promise<WidokRozliczen> {
  const okres = parseOkres(new URLSearchParams(), now)
  const [konto, z, osoby, konta, org] = await Promise.all([
    kontoHostinguFirmy(db),
    zuzycieFirmy(db, okres),
    liczbaOsobFirmy(db),
    liczbaKontKanalow(db),
    db.organization.findFirst({ select: { settings: true } }),
  ])
  const l = konto?.limity ?? { zamowieniaNaMiesiac: null, uzytkownicy: null, kontaKanalow: null }
  const p = przekroczenia(l, { zamowieniaWMiesiacu: z.zamowienia.razem, uzytkownicy: osoby, kontaKanalow: konta })
  const profil = parseProfilFirmy(org?.settings ?? null)
  return {
    konto,
    miesiac: MIESIAC.format(okres.od),
    zuzycie: [
      { klucz: 'zamowienia', nazwa: 'Zamówienia przyjęte w tym miesiącu', wartosc: z.zamowienia.razem, limit: l.zamowieniaNaMiesiac, ponad: p.zamowienia },
      { klucz: 'uzytkownicy', nazwa: 'Osoby z dostępem do panelu', wartosc: osoby, limit: l.uzytkownicy, ponad: p.uzytkownicy },
      { klucz: 'kontaKanalow', nazwa: 'Podłączone konta sklepów', wartosc: konta, limit: l.kontaKanalow, ponad: p.kontaKanalow },
    ],
    ai: { wywolania: z.ai.wywolania, kosztGrosze: z.ai.kosztGrosze },
    profil,
    brakiProfilu: brakiProfilu(profil),
  }
}
