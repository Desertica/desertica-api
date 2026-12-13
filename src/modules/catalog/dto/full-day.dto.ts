import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Currency, FullDayTransfer } from '../../../generated/prisma/enums';

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export class LocalizedNameDto {
  @IsString() @MinLength(1) @MaxLength(60) es!: string;
  @IsString() @MinLength(1) @MaxLength(60) en!: string;
}

export class FullDayBlockInputDto {
  @ValidateNested() @Type(() => LocalizedNameDto) name!: LocalizedNameDto;
  @IsString()
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  @MaxLength(60)
  destination!: string;
  @Matches(CLOCK) startTime!: string;
  @Matches(CLOCK) endTime!: string;
  @IsOptional() @IsBoolean() optional?: boolean;
  @IsOptional() @IsEnum(FullDayTransfer) transfer?: FullDayTransfer;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(600)
  transferMinutes?: number | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  transferUsdCents?: number | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  transferPenCents?: number | null;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  tourRefIds!: string[];
}

export class FullDayPlanInputDto {
  @IsString() @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/) @MaxLength(80) slug!: string;
  @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(90) discountPercent?: number;
  @IsOptional() @IsInt() @Min(1) @Max(10) minTours?: number;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => FullDayBlockInputDto)
  blocks!: FullDayBlockInputDto[];
}

export class FullDayAvailabilityQuery {
  @IsISO8601({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
  @IsEnum(Currency) currency!: Currency;
}

export class FullDaySegmentDto {
  @IsUUID() blockId!: string;
  @IsUUID() departureId!: string;
}

export class FullDayQuoteRequestDto {
  @IsString() @MaxLength(80) planSlug!: string;
  @IsEnum(Currency) currency!: Currency;
  @IsInt() @Min(1) @Max(100) adults!: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) children?: number;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => FullDaySegmentDto)
  segments!: FullDaySegmentDto[];
}

export class FullDaySuggestionsQuery {
  @IsUUID() departureId!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) adults!: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  children?: number;
  @IsEnum(Currency) currency!: Currency;
}
