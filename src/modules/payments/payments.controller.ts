import { Body, Controller, Headers, Param, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { rateLimit } from '../../common/throttle';
import { BlockedIdentitiesService } from '../admin/blocked-identities.service';
import { Public } from '../auth/decorators';
import { BookingAccessService } from '../bookings/booking-access.service';
import { CulqiChargeDto, LinkCulqiChargeDto } from './dto/payments.dto';
import { PaymentsService } from './payments.service';

/**
 * Cobros del cliente. Anónimos: el acceso es el token de "mi reserva"
 * (`X-Booking-Token`) o el token del enlace de pago. Limitados por IP y con
 * `Idempotency-Key`.
 */
@Public()
@Controller('public')
export class PublicPaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly access: BookingAccessService,
    private readonly blocked: BlockedIdentitiesService,
  ) {}

  @Post('bookings/:reference/payments/culqi-charge')
  @Throttle(rateLimit(10, 60_000))
  async bookingCulqiCharge(
    @Param('reference') reference: string,
    @Headers('x-booking-token') token: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() dto: CulqiChargeDto,
    @Req() req: Request,
  ) {
    await this.blocked.assertAllowed({ email: dto.email, ip: req.ip });
    const bookingId = await this.access.authenticate(reference, token);
    return this.payments.bookingCulqiCharge(bookingId, dto.kind, dto, key);
  }

  @Post('payment-links/:token/culqi-charge')
  @Throttle(rateLimit(10, 60_000))
  async linkCulqiCharge(
    @Param('token') token: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() dto: LinkCulqiChargeDto,
    @Req() req: Request,
  ) {
    await this.blocked.assertAllowed({ email: dto.email, ip: req.ip });
    return this.payments.linkCulqiCharge(token, dto, key);
  }
}
