// „Wyszedł komplet” przy wystawionej fakturze paczki: wspólne znaczniki dla rdzenia, cienia WZ i faktur BL.
// Ruch „wydane bez dokumentu” z tym przedrostkiem klucza dofakturowuje biuro ręcznie (korekta albo faktura na brakującą
// część w programie do faktur), więc ani automat WZ, ani rozliczenie faktury BL / WZ z wFirmy go nie przejmują.
import type { Prisma } from '@prisma/client'

export const PRZEDROSTEK_KOMPLETU_PO_FAKTURZE = 'komplet-po-fakturze:'

/** Filtr ruchów: bez ruchów „komplet po fakturze” (do `where` przy ISSUED_WITHOUT_DOCUMENT). */
export const BEZ_KOMPLETU_PO_FAKTURZE = { NOT: { idempotencyKey: { startsWith: PRZEDROSTEK_KOMPLETU_PO_FAKTURZE } } } satisfies Prisma.PendingMovementWhereInput

/**
 * Znacznik rezerwacji CONSUMED dla sztuk, które wyszły w paczce poza fakturą Kompletora (pole `releasedReason`, przy
 * CONSUMED inaczej puste). Sztuki są wydane (bilans pozycji, limit zwrotu), ale nie ma ich na dokumencie Kompletora,
 * więc proporcje korekty liczone od faktury ich nie biorą.
 */
export const REZERWACJA_POZA_FAKTURA = 'KOMPLET_PO_FAKTURZE'

/** Filtr rezerwacji: bez sztuk wydanych poza fakturą (NULL przepuszcza, `not` w Prismie by go odrzucił). */
export const NA_FAKTURZE = { OR: [{ releasedReason: null }, { releasedReason: { not: REZERWACJA_POZA_FAKTURA } }] } satisfies Prisma.ReservationWhereInput
