import type { Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '@/lib/db'
import { obiekt } from '@/lib/pomocniki/json'
import { PROFIL_NADANIA } from './korekta-etykiety'
import { odczytajProfile, type ProfilPaczki } from './profil-paczki'
import { profilePaczki } from './profile-paczki-baza'

export async function ostatnieNadanie(db: PrismaClient, orderId: string): Promise<{ parcelSize: string | null; profil: ProfilPaczki | null } | null> {
  const organizationId = organizationIdOf(db)
  const [w] = await db.$queryRaw<{ parcelSize: string | null; profilData: Prisma.JsonValue | null }[]>`
    WITH cel AS (
      SELECT o.* FROM "Order" o
      WHERE o."organizationId" = ${organizationId} AND o.id = ${orderId}
        AND o."parentOrderId" IS NULL AND o."packageNo" = 1 AND o.status <> 'ANULOWANE'
        AND NOT EXISTS (SELECT 1 FROM "Shortage" b WHERE b."organizationId" = ${organizationId} AND b."orderId" = o.id AND b.state IN ('OPEN', 'SHIP_LATER'))
        AND NULLIF(BTRIM(o."deliveryMethod"), '') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "Order" d WHERE d."organizationId" = ${organizationId} AND d."parentOrderId" = o.id)
    )
    SELECT s."parcelSize", e.data AS "profilData"
    FROM cel c
    JOIN LATERAL (
      SELECT jsonb_object_agg(klucz, ilosc) FILTER (WHERE klucz IS NOT NULL) AS sklad,
        bool_and(klucz IS NOT NULL) AS rozpoznany
      FROM (
        SELECT CASE WHEN l."productId" IS NOT NULL THEN 'produkt:' || l."productId"
          ELSE 'sku:' || NULLIF(BTRIM(l."channelSku"), '') END AS klucz,
          SUM(l.qty - l."qtyRejected") AS ilosc
        FROM "OrderLine" l
        WHERE l."organizationId" = ${organizationId} AND l."orderId" = c.id
          AND NOT l.removed AND l.qty > l."qtyRejected"
        GROUP BY klucz
      ) pozycje
    ) pc ON pc.rozpoznany
    JOIN "Order" o ON o."organizationId" = ${organizationId} AND o.id <> c.id
      AND o.channel = c.channel AND o."deliveryMethod" = c."deliveryMethod"
      AND o."parentOrderId" IS NULL AND o."packageNo" = 1 AND o.status <> 'ANULOWANE'
      AND NOT EXISTS (SELECT 1 FROM "Shortage" b WHERE b."organizationId" = ${organizationId} AND b."orderId" = o.id AND b.state IN ('OPEN', 'SHIP_LATER'))
    JOIN LATERAL (
      SELECT jsonb_object_agg(klucz, ilosc) FILTER (WHERE klucz IS NOT NULL) AS sklad,
        bool_and(klucz IS NOT NULL) AS rozpoznany
      FROM (
        SELECT CASE WHEN l."productId" IS NOT NULL THEN 'produkt:' || l."productId"
          ELSE 'sku:' || NULLIF(BTRIM(l."channelSku"), '') END AS klucz,
          SUM(l.qty - l."qtyRejected") AS ilosc
        FROM "OrderLine" l
        WHERE l."organizationId" = ${organizationId} AND l."orderId" = o.id
          AND NOT l.removed AND l.qty > l."qtyRejected"
        GROUP BY klucz
      ) pozycje
    ) po ON po.rozpoznany AND po.sklad = pc.sklad
    JOIN "Shipment" s ON s."organizationId" = ${organizationId} AND s."orderId" = o.id
      AND s.state = 'UTWORZONA' AND s."packageNo" = 1 AND s."extraNo" = 0
    LEFT JOIN LATERAL (
      SELECT ev.data FROM "OrderEvent" ev
      WHERE ev."organizationId" = ${organizationId} AND ev."orderId" = o.id
        AND ev.kind = ${PROFIL_NADANIA} AND ev.data->>'shipmentId' = s.id
      ORDER BY ev."createdAt" DESC, ev.id DESC LIMIT 1
    ) e ON true
    WHERE NOT EXISTS (SELECT 1 FROM "Order" d WHERE d."organizationId" = ${organizationId} AND d."parentOrderId" = o.id)
      AND NOT EXISTS (
        SELECT 1 FROM "Shipment" dalsza WHERE dalsza."organizationId" = ${organizationId}
          AND dalsza."orderId" = o.id AND dalsza.id <> s.id
          AND dalsza.state IN ('UTWORZONA', 'TWORZENIE', 'NIEJEDNOZNACZNA')
      )
    ORDER BY s."createdAt" DESC, s.id DESC LIMIT 1
  `
  if (!w) return null
  const zapis = obiekt(w.profilData).profil
  const profil = odczytajProfile([zapis])[0] ?? null
  if (zapis != null && !profil) return null
  return { parcelSize: w.parcelSize, profil }
}

export async function podpowiedzGabarytu(db: PrismaClient, orderId: string, gabaryty: readonly { kod: string }[]): Promise<string | null> {
  if (!gabaryty.length) return null
  const ostatnia = await ostatnieNadanie(db, orderId)
  if (!ostatnia) return null
  const dostepny = (kod: string | null) => kod !== null && gabaryty.some((g) => g.kod === kod)
  if (ostatnia.profil) {
    const kod = `profil_${ostatnia.profil.id}`
    if (dostepny(kod)) {
      const aktualny = (await profilePaczki(db)).find((p) => p.id === ostatnia.profil!.id)
      if (aktualny && !aktualny.ukryty && (['lengthCm', 'widthCm', 'heightCm', 'weightG'] as const).every((pole) => aktualny[pole] === ostatnia.profil![pole])) return kod
    }
    return null
  }
  return dostepny(ostatnia.parcelSize) ? ostatnia.parcelSize : null
}
