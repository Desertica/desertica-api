import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { UuidPipe } from '../../common/pipes/id-pipes';
import { rateLimit } from '../../common/throttle';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Public, RequirePermission } from '../auth/decorators';
import {
  FullDayAvailabilityQuery,
  FullDayPlanInputDto,
  FullDayQuoteRequestDto,
  FullDaySuggestionsQuery,
} from './dto/full-day.dto';
import { FullDaysService } from './full-days.service';

@Controller('full-day-plans')
export class FullDayPlansController {
  constructor(private readonly fullDays: FullDaysService) {}

  @Get()
  @RequirePermission('catalog:read')
  list() {
    return this.fullDays.list();
  }

  @Post()
  @RequirePermission('catalog:write')
  create(
    @Body() dto: FullDayPlanInputDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.fullDays.create(dto, user.id, req.ip);
  }

  @Get(':id')
  @RequirePermission('catalog:read')
  get(@Param('id', UuidPipe) id: string) {
    return this.fullDays.get(id);
  }

  @Put(':id')
  @RequirePermission('catalog:write')
  replace(
    @Param('id', UuidPipe) id: string,
    @Body() dto: FullDayPlanInputDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.fullDays.replace(id, dto, user.id, req.ip);
  }
}

@Public()
@Controller('public')
export class PublicFullDaysController {
  constructor(private readonly fullDays: FullDaysService) {}

  @Get('full-day-plans')
  @Throttle(rateLimit(60, 60_000))
  list() {
    return this.fullDays.publicList();
  }

  @Get('full-day-plans/:slug/availability')
  @Throttle(rateLimit(60, 60_000))
  availability(
    @Param('slug') slug: string,
    @Query() q: FullDayAvailabilityQuery,
  ) {
    return this.fullDays.availabilityFor(slug, q);
  }

  @Get('full-day-suggestions')
  @Throttle(rateLimit(60, 60_000))
  suggestions(@Query() q: FullDaySuggestionsQuery) {
    return this.fullDays.suggestions(q);
  }

  @Post('full-day-quotes')
  @HttpCode(200)
  @Throttle(rateLimit(60, 60_000))
  quote(@Body() dto: FullDayQuoteRequestDto) {
    return this.fullDays.quote(dto);
  }
}
