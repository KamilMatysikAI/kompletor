// Wspólny szkielet tras /api/operator/v1: bramka tokenu, firma ze ścieżki (id albo slug), zamiana błędów
// wejścia na 400/413 i każdego innego błędu na 500 bez szczegółów (treść błędu bazy mogłaby zawierać dane).
// Klient firmy (RLS) dla liczników i modułów: prismaForOrg(id) — ta sama droga, którą worker pracuje na wielu firmach.
import type { PrismaClient } from '@prisma/client'
import { ApiInputError, apiError, inputErrorResponse } from '@/lib/api/odpowiedzi'
import { prismaForOrg, systemPrisma } from '@/lib/db'
import { HostingInputError } from '@/lib/hosting/konto'
import { type OperatorContext, requireOperator, TrescError } from './dostep'
import { type FirmaRef, znajdzFirme } from './firmy'
import { OperatorKonflikt } from './zakladanie'

export interface OperatorDeps {
  sys?: () => PrismaClient
  orgDb?: (organizationId: string) => PrismaClient
  env?: Record<string, string | undefined>
  now?: () => number
}

export interface KontekstFirmy extends OperatorContext {
  sys: PrismaClient
  firma: FirmaRef
  /** Klient tej firmy (RLS). */
  db: () => PrismaClient
}

function bledy(e: unknown, trasa: string): Response {
  if (e instanceof ApiInputError) return inputErrorResponse(e)
  if (e instanceof HostingInputError) return apiError(400, e.message, e.pole ? { pole: e.pole } : {})
  if (e instanceof TrescError) return apiError(e.status, e.message)
  if (e instanceof OperatorKonflikt) return apiError(409, e.message, e.pole ? { pole: e.pole } : {})
  console.error(`[api/operator] ${trasa}: błąd`, (e as Error)?.name)
  return apiError(500, 'Błąd serwera')
}

/** Trasa bez firmy w ścieżce (lista firm). */
export async function trasaOperatora(req: Request, trasa: string, fn: (ctx: OperatorContext & { sys: PrismaClient }) => Promise<Response>, deps: OperatorDeps = {}): Promise<Response> {
  const ctx = requireOperator(req, deps)
  if (ctx instanceof Response) return ctx
  try {
    return await fn({ ...ctx, sys: (deps.sys ?? systemPrisma)() })
  } catch (e) {
    return bledy(e, trasa)
  }
}

/** Trasa firmy `{firma}`; brak firmy = 404. */
export async function trasaFirmy(req: Request, ref: string, trasa: string, fn: (ctx: KontekstFirmy) => Promise<Response>, deps: OperatorDeps = {}): Promise<Response> {
  const ctx = requireOperator(req, deps)
  if (ctx instanceof Response) return ctx
  try {
    const sys = (deps.sys ?? systemPrisma)()
    const firma = await znajdzFirme(sys, ref)
    if (!firma) return apiError(404, 'Nie ma takiej firmy')
    return await fn({ ...ctx, sys, firma, db: () => (deps.orgDb ?? prismaForOrg)(firma.id) })
  } catch (e) {
    return bledy(e, trasa)
  }
}
