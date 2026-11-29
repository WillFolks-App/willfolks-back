import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

import { UserId } from '../common/auth.js';
import { SOLANA_ADDRESS_RE } from '../common/db.js';
import { TilcaiService } from './tilcai.service.js';

class CreateSolanaIssuanceDto {
  @Matches(SOLANA_ADDRESS_RE, { message: 'owner must be a valid Solana address' })
  owner: string;

  @Matches(SOLANA_ADDRESS_RE, { message: 'createKey must be a valid Solana address' })
  createKey: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  idempotencyKey?: string;
}

class SubmitSolanaIssuanceDto {
  @IsOptional()
  @IsString()
  transaction?: string;

  @IsOptional()
  @IsString()
  ownerSignature?: string;
}

class RampPreviewDto {
  @IsString()
  issuanceId: string;

  @IsString()
  amountBob: string;
}

@ApiTags('chain')
@ApiBearerAuth()
@Controller('chain/account')
export class AccountsController {
  constructor(private readonly tilcai: TilcaiService) {}

  @Post('issuances')
  createIssuance(@UserId() userId: string, @Body() dto: CreateSolanaIssuanceDto) {
    return this.tilcai.createSolanaIssuance({
      externalRef: userId,
      owner: dto.owner,
      createKey: dto.createKey,
      idempotencyKey: dto.idempotencyKey,
    });
  }

  @Get('issuances/:id')
  getIssuance(@Param('id', ParseUUIDPipe) id: string) {
    return this.tilcai.getSolanaIssuance(id);
  }

  @Post('issuances/:id/submit')
  submitIssuance(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SubmitSolanaIssuanceDto) {
    return this.tilcai.submitSolanaIssuance(id, dto);
  }

  @Post('issuances/:id/reconcile')
  reconcileIssuance(@Param('id', ParseUUIDPipe) id: string) {
    return this.tilcai.reconcileSolanaIssuance(id);
  }

  @Post('ramp/preview')
  rampPreview(@Body() dto: RampPreviewDto) {
    return this.tilcai.rampPreview({ issuanceId: dto.issuanceId, amountBob: dto.amountBob });
  }
}
