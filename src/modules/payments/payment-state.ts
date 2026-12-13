import { Prisma, type PaymentStatus } from '../../generated/prisma/client';

/** Estados de un pago que ya acreditó dinero: repetir el evento no hace nada. */
export const SETTLED: PaymentStatus[] = [
  'SUCCEEDED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'DISPUTED',
];

/** Lo que hay que hacer cuando la transacción de un evento ya se confirmó. */
export interface Effects {
  error?: string;
  paymentId?: string;
  confirmedBookingIds: string[];
  /** Pago que acaba de quedar acreditado (para emitir su comprobante). */
  settledPaymentId?: string;
  refundIds: string[];
  alerts: { code: string; data: Record<string, unknown>; bookingId?: string }[];
}

export const newEffects = (): Effects => ({
  confirmedBookingIds: [],
  refundIds: [],
  alerts: [],
});

/**
 * Bloquea reservas en orden fijo: un full day cobra varias a la vez y dos
 * procesos que las bloquean en otro orden se esperarían mutuamente.
 */
export async function lockBookings(
  tx: Prisma.TransactionClient,
  ids: string[],
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" IN (${Prisma.join([...new Set(ids)])}) ORDER BY "id" FOR UPDATE`;
}

/**
 * El cargo en la pasarela de un pago: en un full day cada reserva tiene su
 * pago, pero solo el principal tiene `providerRef`, y lo devuelto en el cargo
 * es la suma de lo devuelto en todos sus pagos.
 */
export async function chargeOf(
  db: Prisma.TransactionClient,
  payment: {
    id: string;
    leadPaymentId: string | null;
    providerRef: string | null;
  },
): Promise<{ providerRef: string | null; refundedCents: number }> {
  const leadId = payment.leadPaymentId ?? payment.id;
  const rows = await db.payment.findMany({
    where: { OR: [{ id: leadId }, { leadPaymentId: leadId }] },
    select: { id: true, providerRef: true, refundedCents: true },
  });
  return {
    providerRef: rows.find((r) => r.id === leadId)?.providerRef ?? null,
    refundedCents: rows.reduce((sum, r) => sum + r.refundedCents, 0),
  };
}
