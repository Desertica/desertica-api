import { Global, Module } from '@nestjs/common';
import { AvailabilityService } from './availability.service';
import {
  BlackoutsService,
  PoliciesService,
} from './blackouts-policies.service';
import {
  BlackoutsController,
  CancellationPoliciesController,
  DeparturesController,
  PriceRulesController,
  PublicCatalogController,
  TourRefsController,
} from './catalog.controllers';
import { CmsWebhookController } from './cms-webhook.controller';
import { DeparturesService } from './departures.service';
import {
  FullDayPlansController,
  PublicFullDaysController,
} from './full-days.controllers';
import { FullDaysService } from './full-days.service';
import { ManifestService } from './manifest.service';
import { PricesService } from './prices.service';
import { SeatsService } from './seats.service';
import { TourRefsService } from './tour-refs.service';

@Global()
@Module({
  controllers: [
    TourRefsController,
    DeparturesController,
    PriceRulesController,
    BlackoutsController,
    CancellationPoliciesController,
    PublicCatalogController,
    CmsWebhookController,
    FullDayPlansController,
    PublicFullDaysController,
  ],
  providers: [
    TourRefsService,
    DeparturesService,
    PricesService,
    BlackoutsService,
    PoliciesService,
    AvailabilityService,
    ManifestService,
    SeatsService,
    FullDaysService,
  ],
  exports: [AvailabilityService, SeatsService, FullDaysService],
})
export class CatalogModule {}
