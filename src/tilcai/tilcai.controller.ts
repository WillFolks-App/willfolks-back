import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { Public } from '../common/auth.js';
import { TilcaiService } from './tilcai.service.js';

@ApiTags('tilcai')
@Controller('tilcai')
export class TilcaiController {
  constructor(private readonly tilcai: TilcaiService) {}

  @Public()
  @Get('status')
  status() {
    return this.tilcai.status();
  }

  @Public()
  @Get('solana/capabilities')
  capabilities() {
    return this.tilcai.solanaCapabilities();
  }

  @Public()
  @Get('solana/x402/supported')
  x402Supported() {
    return this.tilcai.x402Supported();
  }
}
