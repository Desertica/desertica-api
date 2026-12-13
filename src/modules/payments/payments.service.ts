import { lockBookings } from './payment-state';
import { describeError } from '../../common/logger/sanitize';
import {
  BadGatewayException,
  ConflictException,
  GoneException,
  HttpException,
  HttpStatus,
  NotFoundException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { IdempotencyService } from '../../common/idempotency/idempotency.service';
import { pendingCents } from '../../common/money';
import { Prisma } from '../../generated/prisma/client';
import type {
  Currency,
  PaymentKind,
  PaymentStatus,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { GatewayRegistry } from './gateway.registry';
import { PaymentEventsService } from './payment-events.service';
import {
  GatewayError,
  GatewayNotConfiguredError,
  type GatewayPayment,
} from './providers/payment-gateway';

/** Un cobro abierto de un enlace bloquea otro intento durante este tiempo. */
const LINK_IN_PROGRESS_MS = 10 * 60_000;
const MAX_3DS_BYTES = 4_000;
/** Tope de cobros fallidos por reserva en la ventana: frena el testeo de tarjetas robadas. */
const MAX_FAILED_ATTEMPTS = 5;
const FAILED_WINDOW_MS = 24 * 60 * 60_000;
/** Marcas en `failureCode` de un cargo ya enviado a Culqi: nunca se reenvía el mismo. */
const CHARGE_SENT = 'charge_sent';
const CHARGE_3DS_SENT = 'charge_3ds_sent';

export interface CulqiInput {
  token: string;
  email: string;
  /** Pago `REQUIRES_ACTION` que se continúa con la autenticación 3DS. */
  paymentId?: string;
  deviceId?: string;
  authentication3DS?: Record<string, unknown>;
}

interface StartParams {
  provider: 'CULQI';
  /** Reserva (flujo de la reserva) o enlace (flujo del enlace de pago). */
  booking?: { id: string; kind: PaymentKind };
  linkToken?: string;
  idempotencyKey?: string;
  culqi?: CulqiInput;
}

/**
 * Lo que toca cobrar de un tipo en una reserva. Con `lenient`, lo que no
 * corresponde da 0 en vez de error (las otras reservas de un full day).
 */
function amountOfKind(
  b: {
    totalCents: number;
    paidCents: number;
    refundedCents: number;
    depositCents: number | null;
  },
  kind: PaymentKind,
  lenient = false,
): number {
  const net = b.paidCents - b.refundedCents;
  const pending = pendingCents(b.totalCents, b.paidCents, b.refundedCents);
  if (kind !== 'FULL' && b.depositCents === null) {
    if (lenient) return kind === 'DEPOSIT' ? pending : 0;
    throw new UnprocessableEntityException('The booking has no deposit');
  }
  if (kind === 'DEPOSIT') return Math.min(b.depositCents! - net, pending);
  if (kind === 'BALANCE' && net < b.depositCents!) {
    if (lenient) return 0;
    throw new ConflictException('The deposit has not been paid yet');
  }
  return pending;
}

/**
 * Inicio de cobros por pasarela desde los endpoints públicos. El importe y la
 * moneda salen siempre de la reserva (o del enlace), nunca del cliente.
 *
 * Flujo en dos fases: (1) una transacción con la reserva bloqueada valida y
 * crea el `Payment` en `PENDING` (junto con la fila de `Idempotency-Key`);
 * (2) fuera de esa transacción, y bajo un candado por pago, se llama a la
 * pasarela. Repetir la petición con la misma clave reanuda la fase 2 sin crear
 * otro cobro.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateways: GatewayRegistry,
    private readonly idempotency: IdempotencyService,
    private readonly events: PaymentEventsService,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------------------------------------ Entradas

  async bookingCulqiCharge(
    bookingId: string,
    kind: PaymentKind,
    culqi: CulqiInput,
    idempotencyKey?: string,
  ) {
    return this.start({
      provider: 'CULQI',
      booking: { id: bookingId, kind },
      culqi,
      idempotencyKey,
    });
  }

  async linkCulqiCharge(
    linkToken: string,
    culqi: CulqiInput,
    idempotencyKey?: string,
  ) {
    return this.start({ provider: 'CULQI', linkToken, culqi, idempotencyKey });
  }

  // --------------------------------------------------------------- Fases

  private async start(params: StartParams) {
    const gateway = this.gateways.get(params.provider);
    if (params.culqi?.authentication3DS) {
      if (
        JSON.stringify(params.culqi.authentication3DS).length > MAX_3DS_BYTES
      ) {
        throw new UnprocessableEntityException(
          'authentication3DS is too large',
        );
      }
    }

    const scope = params.linkToken
      ? `pay:${params.provider}:link:${params.linkToken.slice(0, 16)}`
      : `pay:${params.provider}:${params.booking!.id}`;
    const reserved = await this.idempotency.run(
      {
        scope,
        key: params.idempotencyKey,
        // El token de Culqi es de un solo uso: no entra en el hash de la petición.
        request: {
          kind: params.booking?.kind,
          link: params.linkToken,
          paymentId: params.culqi?.paymentId,
          email: params.culqi?.email,
        },
      },
      async (tx) => ({
        status: 201,
        body: await this.reserve(tx, params, gateway.currencies),
      }),
    );
    return this.drive(reserved.body.paymentId, params);
  }

  /** Fase 1: valida bajo candado y crea (o reanuda) el `Payment`. */
  private async reserve(
    tx: Prisma.TransactionClient,
    params: StartParams,
    currencies: readonly Currency[],
  ): Promise<{ paymentId: string }> {
    let bookingId = params.booking?.id;
    let kind = params.booking?.kind;
    let link: Prisma.PaymentLinkGetPayload<object> | null = null;
    if (params.linkToken) {
      link = await tx.paymentLink.findUnique({
        where: { token: params.linkToken },
      });
      if (!link) throw new NotFoundException('Payment link not found');
      bookingId = link.bookingId;
      kind = link.kind;
    }
    // Un full day se cobra entero (no desde un enlace, que es de una reserva):
    // se bloquean todas sus reservas en orden fijo.
    const head = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { groupId: true },
    });
    const group =
      head.groupId && !link
        ? await tx.booking.findMany({
            where: { groupId: head.groupId, id: { not: bookingId } },
            select: { id: true },
          })
        : [];
    await lockBookings(tx, [bookingId!, ...group.map((g) => g.id)]);
    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
    });
    if (link) {
      // Releer bajo candado: un pago simultáneo pudo usar el enlace.
      link = await tx.paymentLink.findUniqueOrThrow({ where: { id: link.id } });
      if (link.usedAt || link.expiresAt <= new Date()) {
        throw new GoneException('The payment link expired or was already used');
      }
    }
    if (
      booking.status !== 'PENDING_PAYMENT' &&
      booking.status !== 'CONFIRMED'
    ) {
      throw link
        ? new GoneException('The booking can no longer be paid')
        : new ConflictException(`A ${booking.status} booking cannot be paid`);
    }
    if (!currencies.includes(booking.currency)) {
      throw new UnprocessableEntityException(
        `This payment method does not charge ${booking.currency}`,
      );
    }

    let amountCents: number;
    if (link) {
      amountCents = Math.min(
        link.amountCents,
        pendingCents(
          booking.totalCents,
          booking.paidCents,
          booking.refundedCents,
        ),
      );
      if (amountCents <= 0)
        throw new GoneException('Nothing is pending anymore');
    } else {
      amountCents = amountOfKind(booking, kind!);
      if (amountCents <= 0) {
        throw new ConflictException('There is nothing pending of that kind');
      }
    }
    // Las otras reservas del día que tienen algo de ese tipo por pagar.
    const others = (
      await tx.booking.findMany({
        where: {
          id: { in: group.map((g) => g.id) },
          status: { in: ['PENDING_PAYMENT', 'CONFIRMED'] },
        },
        orderBy: { createdAt: 'asc' },
      })
    )
      .map((b) => ({ booking: b, amountCents: amountOfKind(b, kind!, true) }))
      .filter((o) => o.amountCents > 0);

    // Continuar un cobro de Culqi que esperaba 3DS.
    if (params.culqi?.paymentId) {
      const existing = await tx.payment.findUnique({
        where: { id: params.culqi.paymentId },
      });
      if (
        !existing ||
        existing.bookingId !== booking.id ||
        existing.provider !== 'CULQI' ||
        existing.status !== 'REQUIRES_ACTION' ||
        (link !== null && existing.paymentLinkId !== link.id)
      ) {
        throw new ConflictException('That payment is not waiting for 3DS');
      }
      return { paymentId: existing.id };
    }

    const failed = await tx.payment.count({
      where: {
        bookingId: booking.id,
        status: 'FAILED',
        createdAt: { gt: new Date(Date.now() - FAILED_WINDOW_MS) },
      },
    });
    if (failed >= MAX_FAILED_ATTEMPTS) {
      throw new HttpException(
        'Too many failed payment attempts',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // Un 3DS que quedó a medias (falló o se cerró la ventana) no se puede continuar
    // después de abrir otro cobro, ni deja el enlace ni el cupo retenidos.
    const stale = await tx.payment.updateMany({
      where: {
        bookingId: { in: [booking.id, ...group.map((g) => g.id)] },
        status: 'REQUIRES_ACTION',
      },
      data: { status: 'CANCELLED', failureCode: 'superseded' },
    });
    if (stale.count > 0) {
      await this.audit.record(
        {
          action: 'payment.cancelled',
          entity: 'Booking',
          entityId: booking.id,
          after: { reason: 'superseded_3ds', count: stale.count },
        },
        tx,
      );
    }

    if (link) {
      const open = await tx.payment.count({
        where: {
          paymentLinkId: link.id,
          status: { in: ['PENDING', 'REQUIRES_ACTION'] },
          createdAt: { gt: new Date(Date.now() - LINK_IN_PROGRESS_MS) },
        },
      });
      if (open > 0) {
        throw new ConflictException('A payment for this link is in progress');
      }
    }

    const payment = await tx.payment.create({
      data: {
        bookingId: booking.id,
        provider: params.provider,
        method: 'CARD',
        kind: kind!,
        status: 'PENDING',
        currency: booking.currency,
        amountCents,
        paymentLinkId: link?.id ?? null,
      },
    });
    for (const o of others) {
      const split = await tx.payment.create({
        data: {
          bookingId: o.booking.id,
          provider: params.provider,
          method: 'CARD',
          kind: kind!,
          status: 'PENDING',
          currency: o.booking.currency,
          amountCents: o.amountCents,
          leadPaymentId: payment.id,
        },
      });
      await this.audit.record(
        {
          action: 'payment.start',
          entity: 'Payment',
          entityId: split.id,
          after: {
            bookingId: o.booking.id,
            provider: params.provider,
            kind,
            amountCents: o.amountCents,
            currency: o.booking.currency,
            leadPaymentId: payment.id,
          },
        },
        tx,
      );
    }
    await this.audit.record(
      {
        action: 'payment.start',
        entity: 'Payment',
        entityId: payment.id,
        after: {
          bookingId: booking.id,
          provider: params.provider,
          kind,
          amountCents,
          currency: booking.currency,
          paymentLinkId: link?.id ?? null,
        },
      },
      tx,
    );
    return { paymentId: payment.id };
  }

  /**
   * Fase 2: habla con la pasarela (una sola vez por pago) y arma la respuesta.
   * Sin transacción abierta durante la red: el cargo de Culqi se reclama con un
   * UPDATE condicional (ver `claimCharge`).
   */
  private async drive(paymentId: string, params: StartParams) {
    const gateway = this.gateways.get(params.provider);
    const payment = await this.prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: {
        booking: { select: { reference: true } },
        splits: { select: { amountCents: true } },
      },
    });
    // Full day: un solo cargo por lo de todas las reservas del día.
    const chargeCents =
      payment.amountCents +
      payment.splits.reduce((sum, s) => sum + s.amountCents, 0);
    const description = `Desertica ${payment.booking.reference}`;

    const culqi = params.culqi!;
    // Cada fase (cargo y reintento 3DS) llega a Culqi una sola vez; si no hubo respuesta
    // clara, el webhook decide: reintentar con otro token podría cobrar dos veces.
    const canCharge =
      (payment.status === 'PENDING' &&
        !payment.providerRef &&
        !payment.failureCode) ||
      (payment.status === 'REQUIRES_ACTION' &&
        !!culqi.authentication3DS &&
        payment.failureCode !== CHARGE_3DS_SENT);
    let failureMessage: string | null = null;
    if (canCharge && (await this.claimCharge(payment))) {
      let gw: GatewayPayment | undefined;
      try {
        gw = await gateway.createPayment({
          paymentId,
          bookingReference: payment.booking.reference,
          amountCents: chargeCents,
          currency: payment.currency,
          description,
          token: culqi.token,
          email: culqi.email,
          deviceId: culqi.deviceId,
          authentication3DS: culqi.authentication3DS,
        });
      } catch (error) {
        if (error instanceof GatewayError && error.declined) {
          failureMessage = error.message;
          await this.events.process('CULQI', {
            kind: 'payment',
            eventId: `charge:${paymentId}:FAILED`,
            type: 'charge.declined',
            payment: {
              providerRef: '',
              status: 'FAILED',
              amountCents: chargeCents,
              currency: payment.currency,
              failureCode: error.code ?? 'card_declined',
              metadata: { paymentId },
            },
          });
        } else {
          // Un 4xx de Culqi es seguro que no cobró: el intento se cierra y libera el enlace.
          // Sin saber si se cobró (red, 5xx): no se marca fallido; el webhook lo resuelve.
          if (
            error instanceof GatewayNotConfiguredError ||
            (error instanceof GatewayError &&
              error.httpStatus !== undefined &&
              error.httpStatus < 500)
          ) {
            await this.abandon(paymentId, error);
          }
          throw this.mapGatewayError(error);
        }
      }
      if (gw) {
        await this.events.process('CULQI', {
          kind: 'payment',
          eventId: `charge:${paymentId}:${gw.status}`,
          type: 'charge.sync',
          payment: {
            ...gw,
            metadata: { ...gw.metadata, paymentId },
          },
        });
      }
    }

    const after = await this.prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
    });
    const action =
      after.status === 'REQUIRES_ACTION'
        ? {
            type: 'THREE_DS' as const,
            parameters: {
              amountCents: chargeCents,
              currency: after.currency,
              email: culqi.email,
            },
          }
        : undefined;
    return {
      paymentId,
      status: after.status,
      ...(action ? { action } : {}),
      failureMessage:
        failureMessage ?? (after.status === 'FAILED' ? 'Payment failed' : null),
    };
  }

  /**
   * Solo una petición cobra: el UPDATE exige el `updatedAt` leído, así que el
   * segundo reintento simultáneo no lo cumple y no vuelve a llamar a Culqi.
   */
  private async claimCharge(payment: {
    id: string;
    status: PaymentStatus;
    updatedAt: Date;
  }): Promise<boolean> {
    const { count } = await this.prisma.payment.updateMany({
      where: {
        id: payment.id,
        status: payment.status,
        updatedAt: payment.updatedAt,
      },
      data: {
        failureCode:
          payment.status === 'PENDING' ? CHARGE_SENT : CHARGE_3DS_SENT,
      },
    });
    return count === 1;
  }

  /** La pasarela no se pudo usar: el cobro no quedará `PENDING` bloqueando nada. */
  private async abandon(paymentId: string, error: unknown): Promise<void> {
    const code =
      error instanceof GatewayNotConfiguredError
        ? 'gateway_not_configured'
        : 'gateway_error';
    this.logger.error(
      `Payment ${paymentId} not started: ${describeError(error)}`,
    );
    await this.prisma.payment
      .updateMany({
        where: {
          AND: [
            { OR: [{ id: paymentId }, { leadPaymentId: paymentId }] },
            {
              OR: [
                { status: 'PENDING', providerRef: null },
                { status: 'REQUIRES_ACTION' },
              ],
            },
          ],
        },
        data: {
          status: code === 'gateway_not_configured' ? 'CANCELLED' : 'FAILED',
          failureCode: code,
        },
      })
      .catch(() => undefined);
  }

  private mapGatewayError(error: unknown): Error {
    if (error instanceof GatewayNotConfiguredError) {
      return new ServiceUnavailableException(
        'The payment method is unavailable',
      );
    }
    if (error instanceof GatewayError) {
      return new BadGatewayException('The payment provider failed');
    }
    return error instanceof Error ? error : new Error(String(error));
  }
}
