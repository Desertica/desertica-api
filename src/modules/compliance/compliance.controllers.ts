import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { rateLimit } from '../../common/throttle';
import type { Request, Response } from 'express';
import { IntIdPipe, UuidPipe } from '../../common/pipes/id-pipes';
import { LegalDocumentKind } from '../../generated/prisma/enums';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Public, RequirePermission } from '../auth/decorators';
import { ComplaintsService } from './complaints.service';
import {
  AnswerComplaintDto,
  ComplaintQuery,
  ContactMessageDto,
  CreateComplaintDto,
  LocaleQuery,
  PublishLegalDto,
  RecordConsentDto,
  LegalDocumentQuery,
  SignWaiverDto,
  WaiverQuery,
} from './dto/compliance.dto';
import { LegalPdfService } from './legal-pdf/legal-pdf.service';
import { LegalService } from './legal.service';
import { PublicComplianceService } from './public-compliance.service';
import { WaiversService } from './waivers.service';

/** Documentos globales que la web muestra en sus páginas legales (el descargo es por tour). */
const PUBLIC_LEGAL_KINDS = {
  TERMS: LegalDocumentKind.TERMS,
  PRIVACY: LegalDocumentKind.PRIVACY,
  CANCELLATION: LegalDocumentKind.CANCELLATION,
  COOKIES: LegalDocumentKind.COOKIES,
  CONDUCT: LegalDocumentKind.CONDUCT,
};

@Controller('complaints')
export class ComplaintsController {
  constructor(private readonly complaints: ComplaintsService) {}

  @Get()
  @RequirePermission('complaints:read')
  list(@Query() q: ComplaintQuery) {
    return this.complaints.list(q);
  }

  @Get(':id')
  @RequirePermission('complaints:read')
  get(@Param('id', IntIdPipe) id: number) {
    return this.complaints.get(id);
  }

  @Post(':id/answer')
  @HttpCode(200)
  @RequirePermission('complaints:write')
  answer(
    @Param('id', IntIdPipe) id: number,
    @Body() dto: AnswerComplaintDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.complaints.answer(id, dto, user.id, req.ip);
  }
}

@Controller()
export class StaffComplianceController {
  constructor(
    private readonly waivers: WaiversService,
    private readonly legal: LegalService,
  ) {}

  @Get('waivers')
  @RequirePermission('waivers:read')
  listWaivers(@Query() q: WaiverQuery) {
    return this.waivers.list(q);
  }

  @Get('legal-documents')
  @RequirePermission('catalog:read')
  listLegal(@Query() q: LegalDocumentQuery) {
    return this.legal.list(q);
  }

  @Get('legal-documents/:id')
  @RequirePermission('catalog:read')
  getLegal(@Param('id', UuidPipe) id: string) {
    return this.legal.getWithText(id);
  }

  @Post('legal-documents')
  @RequirePermission('legal:write')
  publishLegal(
    @Body() dto: PublishLegalDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.legal.publish(dto, user.id, req.ip);
  }
}

@Public()
@Controller('public')
export class PublicComplianceController {
  constructor(
    private readonly waivers: WaiversService,
    private readonly complaints: ComplaintsService,
    private readonly misc: PublicComplianceService,
    private readonly legal: LegalService,
    private readonly legalPdf: LegalPdfService,
  ) {}

  @Get('waivers/:token')
  @Throttle(rateLimit(30, 60_000))
  waiverForm(@Param('token') token: string) {
    return this.waivers.form(token);
  }

  @Post('waivers/:token/sign')
  @HttpCode(200)
  @Throttle(rateLimit(10, 60_000))
  signWaiver(
    @Param('token') token: string,
    @Body() dto: SignWaiverDto,
    @Req() req: Request,
  ) {
    return this.waivers.sign(token, dto, req.ip);
  }

  @Post('complaints')
  @Throttle(rateLimit(5, 3_600_000))
  createComplaint(@Body() dto: CreateComplaintDto, @Req() req: Request) {
    return this.complaints.create(dto, { ip: req.ip });
  }

  @Post('contact-messages')
  @HttpCode(202)
  @Throttle(rateLimit(5, 600_000))
  async createContactMessage(
    @Body() dto: ContactMessageDto,
    @Req() req: Request,
  ): Promise<void> {
    await this.misc.contact(dto, req.ip);
  }

  @Post('consents')
  @HttpCode(204)
  @Throttle(rateLimit(30, 60_000))
  async recordConsent(
    @Body() dto: RecordConsentDto,
    @Req() req: Request,
  ): Promise<void> {
    await this.misc.recordConsent(dto, req.ip);
  }

  @Get('company')
  @Throttle(rateLimit(30, 60_000))
  company() {
    return this.misc.company();
  }

  @Get('legal-documents/current')
  currentLegal(@Query() q: LocaleQuery) {
    return this.legal.current(q.locale);
  }

  @Get('legal-documents/:kind')
  publicLegal(
    @Param(
      'kind',
      new ParseEnumPipe(PUBLIC_LEGAL_KINDS, { errorHttpStatusCode: 404 }),
    )
    kind: LegalDocumentKind,
    @Query() q: LocaleQuery,
  ) {
    return this.legal.currentWithText(kind, q.locale);
  }

  /** The same version as a PDF typeset with LaTeX; the web shows it in a viewer and offers it for download. */
  @Get('legal-documents/:kind/pdf')
  @Throttle(rateLimit(30, 60_000))
  async publicLegalPdf(
    @Param(
      'kind',
      new ParseEnumPipe(PUBLIC_LEGAL_KINDS, { errorHttpStatusCode: 404 }),
    )
    kind: LegalDocumentKind,
    @Query() q: LocaleQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    const pdf = await this.legalPdf.pdf(kind, q.locale);
    // Las cabeceras van aquí y no como decorador: un error (404, 503) debe seguir siendo JSON.
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${pdf.filename}"`);
    // Corta: al publicar una versión nueva el mismo enlace debe dar el PDF nuevo pronto.
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('ETag', pdf.etag);
    return new StreamableFile(pdf.data);
  }
}
