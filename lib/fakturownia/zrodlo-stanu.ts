import { programFaktur } from '../dokumenty/ustawienia'
import type { Db, Tx } from '../rdzen/stan'
import { FAKTUROWNIA_KEY, parseUstawieniaFakturowni, type UstawieniaFakturowni } from './ustawienia'

export function obiegZkWlaczony(u: UstawieniaFakturowni): boolean {
  return u.obiegZk === true && u.rezerwacje && !u.suchyPrzebieg && !!u.rezerwacjeOd
}

export function zewnetrznyStan(u: UstawieniaFakturowni): boolean {
  return !!u.magazynId && !!u.pelnyKatalog && u.stany && obiegZkWlaczony(u)
}

export async function stanFakturowni(db: Db | Tx): Promise<boolean> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  return !!org && programFaktur(org.settings) === FAKTUROWNIA_KEY && zewnetrznyStan(parseUstawieniaFakturowni(org.settings))
}
