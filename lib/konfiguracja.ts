// Klienci źródeł BL, Fakturowni i Empiku dla jednej firmy. Klucze z sekretów firmy (lib/sekrety.ts,
// fallback env tylko w self-hoście jednofirmowym), parametry (katalog BL, magazyn Fakturowni, sklepy, konto Empik)
// z konfiguracji firmy w bazie. Wartości sekretów nigdy nie są logowane — tylko informacja „jest/brak”.
import type { PrismaClient } from '@prisma/client'
import { NonRetryableError } from './bledy'
import { programFaktur } from './dokumenty/ustawienia'
import { type ImportConfig, loadImportConfig } from './organizacje'
import { resolveSecrets, type SecretSource } from './sekrety'
import { BaseLinkerReadOnly } from './zrodla/baselinker'
import { MiraklReadOnly } from './zrodla/mirakl'
import { KlientFakturowni } from './fakturownia/klient'
import { FAKTUROWNIA_KEY, parseUstawieniaFakturowni, SEKRET_DOMENA, SEKRET_TOKEN, SEKRETY_FAKTUROWNI } from './fakturownia/ustawienia'
import type { ZrodloKataloguFakturowni } from './import/fakturownia'

export type Env = Record<string, string | undefined>

export interface SourceClients {
  bl: BaseLinkerReadOnly
  fakturownia: ZrodloKataloguFakturowni | null
  empik: MiraklReadOnly | null
  config: ImportConfig
  /**
   * Brakujące klucze źródeł opcjonalnych (Empik): import idzie dalej, źródło pominięte = `FetchIssue` brak-kluczy,
   * kanał niepełny, nic w nim nie jest wyłączane (r3, drobna 7).
   */
  missingOptional: string[]
}

export const WFIRMA_KEYS = ['WFIRMA_ACCESS_KEY', 'WFIRMA_SECRET_KEY', 'WFIRMA_APP_KEY', 'WFIRMA_COMPANY_ID'] as const
const EMPIK_KEYS = ['EMPIK_MIRAKL_BASE_URL', 'EMPIK_MIRAKL_API_KEY'] as const
export const SOURCE_SECRET_NAMES = ['BASELINKER_TOKEN', ...EMPIK_KEYS] as const

/** Czysta część: z gotowych wartości kluczy i konfiguracji. */
export function clientsFrom(secrets: Record<string, string | undefined>, config: ImportConfig, fakturownia: ZrodloKataloguFakturowni | null = null): SourceClients {
  const missingOptional: string[] = []
  if (!secrets['BASELINKER_TOKEN']) throw new NonRetryableError('Brak BASELINKER_TOKEN — import katalogu wymaga BL')
  const bl = new BaseLinkerReadOnly(secrets['BASELINKER_TOKEN'])
  let empik: MiraklReadOnly | null = null
  if (secrets['EMPIK_MIRAKL_BASE_URL'] && secrets['EMPIK_MIRAKL_API_KEY'])
    empik = new MiraklReadOnly(secrets['EMPIK_MIRAKL_BASE_URL'], secrets['EMPIK_MIRAKL_API_KEY'])
  // Brak kluczy Empiku zgłaszamy tylko, gdy firma ma konto Empik w konfiguracji.
  else if (config.empikAccountId) missingOptional.push(...EMPIK_KEYS.filter((k) => !secrets[k]))
  return { bl, fakturownia, empik, config, missingOptional }
}

export async function fakturowniaDoImportu(db: PrismaClient, src: SecretSource): Promise<ZrodloKataloguFakturowni | null> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  if (programFaktur(org?.settings) !== FAKTUROWNIA_KEY) return null
  const { magazynId, suchyPrzebieg } = parseUstawieniaFakturowni(org?.settings)
  if (!magazynId) return null
  const s = await resolveSecrets(db, SEKRETY_FAKTUROWNI, { ...src, envFallback: false })
  const subdomena = s[SEKRET_DOMENA]
  const token = s[SEKRET_TOKEN]
  if (!subdomena || !token) throw new NonRetryableError('Import katalogu Fakturowni wymaga zapisanej subdomeny i tokenu API.')
  return { api: new KlientFakturowni({ subdomena, token }), magazynId, suchyPrzebieg }
}

/** Klienci źródeł firmy klienta `db`. */
export async function clientsForOrg(db: PrismaClient, src: SecretSource): Promise<SourceClients> {
  const [secrets, config, fakturownia] = await Promise.all([resolveSecrets(db, SOURCE_SECRET_NAMES, src), loadImportConfig(db), fakturowniaDoImportu(db, src)])
  return clientsFrom(secrets, config, fakturownia)
}
