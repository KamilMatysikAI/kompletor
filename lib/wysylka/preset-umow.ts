import type { Prisma } from '@prisma/client'
import { WCZESNIEJSZE_DEFAULT_CARRIER_RULES, LEGACY_DEFAULT_CARRIER_RULES, REGULY_SHIPX_ALLEGRO, STARTOWE_BEZ_SHIPX, validateCarrierRule, type CarrierRuleT } from '../rdzen/przewoznicy'

export interface OpcjePresetuUmow {
  przedWlasnymi?: boolean
}

/** Jawnie wybierany zestaw umów, niezależny od zestawu startowego nowych firm. */
export function presetUmow(): CarrierRuleT[] {
  const bl = { shippingModule: 'BASE_COURIER' as const, adapterKey: 'basecourier.zapis.v1' }
  const reguly: Omit<CarrierRuleT, 'priority'>[] = [
    ...REGULY_SHIPX_ALLEGRO,
    { channel: 'ALLEGRO', pattern: '^(?!.*inpost).*allegro', carrier: 'ALLEGRO', shippingModule: 'WYSYLAM_Z_ALLEGRO', adapterKey: 'allegro.wysylam.zapis.v1' },
    { channel: 'WOO', pattern: 'paczkomat|inpost.*(?:automat|locker)|(?:automat|locker).*inpost', carrier: 'PACZKOMATY', ...bl },
    { channel: 'WOO', pattern: '^(?:\\s*kurier(?:\\s+za pobraniem|\\s*\\((?:pobranie|bezpłatnie)\\))?\\s*|(?=.*inpost)(?=.*kurier).*)$', carrier: 'INPOST_KURIER', ...bl },
  ]
  return reguly.map((r, priority) => ({ ...r, priority }))
}

const klucz = (r: CarrierRuleT): string => JSON.stringify([r.channel, r.pattern, r.carrier, r.shippingModule, r.adapterKey ?? null])
const tenSamZestaw = (a: readonly CarrierRuleT[], b: readonly CarrierRuleT[]): boolean =>
  a.length === b.length && a.every((r) => b.some((x) => x.priority === r.priority && klucz(x) === klucz(r)))

export interface PlanPresetuUmow {
  nowe: CarrierRuleT[]
  istniejace: number
  powodOdmowy: string | null
}

/** Dodaje reguły przed dotychczasowymi, bez zmieniania ich id, konfiguracji i priorytetów. */
export function planPresetuUmow(obecne: readonly CarrierRuleT[], o: OpcjePresetuUmow = {}): PlanPresetuUmow {
  const preset = presetUmow()
  const klucze = new Set(preset.map(klucz))
  const istniejace = obecne.filter((r) => klucze.has(klucz(r)))
  const reszta = obecne.filter((r) => !klucze.has(klucz(r)))
  const nowe = preset.filter((r) => !istniejace.some((x) => klucz(x) === klucz(r)))
  const odmowa = (powodOdmowy: string): PlanPresetuUmow => ({ nowe: [], istniejace: istniejace.length, powodOdmowy })
  if (!o.przedWlasnymi && reszta.length && ![WCZESNIEJSZE_DEFAULT_CARRIER_RULES, STARTOWE_BEZ_SHIPX, LEGACY_DEFAULT_CARRIER_RULES].some((z) => tenSamZestaw(reszta, z)))
    return odmowa('Firma ma własne reguły. --przed-wlasnymi jawnie pozwala nadać presetowi pierwszeństwo; istniejące wiersze i konfiguracja pozostaną bez zmian.')
  const pierwszy = Math.min(100_001, ...reszta.map((r) => r.priority))
  if (istniejace.some((r) => r.priority >= pierwszy)) return odmowa('Istniejąca reguła presetu znajduje się za inną regułą. Uporządkuj pierwszeństwo w panelu Przewoźnicy.')
  const zajete = new Set(obecne.map((r) => r.priority))
  const wolne: number[] = []
  for (let priority = 0; priority < pierwszy && wolne.length < nowe.length; priority++) if (!zajete.has(priority)) wolne.push(priority)
  if (wolne.length < nowe.length) return odmowa('Brak wolnych priorytetów przed istniejącymi regułami. Zmień ich kolejność w panelu Przewoźnicy.')
  const wynik = nowe.map((r, i) => ({ ...r, priority: wolne[i]! }))
  for (const r of wynik) validateCarrierRule(r)
  return { nowe: wynik, istniejace: istniejace.length, powodOdmowy: null }
}

export async function zastosujPresetUmow(tx: Prisma.TransactionClient, organizationId: string, o: OpcjePresetuUmow & { wykonaj?: boolean; srodowisko?: 'sandbox' | 'produkcja' } = {}): Promise<PlanPresetuUmow> {
  const obecne = await tx.carrierRule.findMany({ where: { organizationId }, orderBy: { priority: 'asc' }, select: { priority: true, channel: true, pattern: true, carrier: true, shippingModule: true, adapterKey: true } })
  const plan = planPresetuUmow(obecne, o)
  if (!o.wykonaj || plan.powodOdmowy || !plan.nowe.length) return plan
  if (!o.srodowisko) throw new Error('Wybierz środowisko ShipX i BL Paczki przez --srodowisko sandbox lub --srodowisko produkcja.')
  const test = o.srodowisko === 'sandbox'
  const shipx = test ? 'https://sandbox-api-shipx-pl.easypack24.net' : 'https://api-shipx-pl.easypack24.net'
  const bl = test ? 'https://sandbox.basecourier.com/api' : 'https://api.basecourier.com/api'
  await tx.carrierRule.createMany({ data: plan.nowe.map((r) => {
    const baseUrl = r.shippingModule === 'INPOST_SHIPX' ? shipx : r.shippingModule === 'BASE_COURIER' ? bl : null
    return { organizationId, ...r, config: { zapisWlaczony: false, ...(baseUrl ? { baseUrl } : {}) } }
  }) })
  await tx.auditLog.create({ data: { organizationId, entity: 'CarrierRule.presetUmow', entityId: organizationId, actorId: 'system:preset-umow', before: {}, after: { srodowisko: o.srodowisko, nowe: plan.nowe as unknown as Prisma.InputJsonArray } } })
  return plan
}
