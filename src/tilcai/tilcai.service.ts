import { Injectable } from '@nestjs/common';

import { env } from '../env.js';

@Injectable()
export class TilcaiService {
  get enabled(): boolean {
    return env.tilcai.enabled;
  }

  get vaultFaucet(): boolean {
    return env.tilcai.enabled && env.tilcai.vaultFaucet;
  }

  get vaultDeposits(): boolean {
    return env.tilcai.enabled && env.tilcai.vaultDeposits;
  }

  get relayValidation(): boolean {
    return env.tilcai.enabled && env.tilcai.relayValidation;
  }
}
