import { Injectable, ServiceUnavailableException } from '@nestjs/common';

import { env } from '../env.js';

export interface JudgeVerdict {
  approved: boolean;
  reason: string;
  payment: { transaction: string };
}

@Injectable()
export class JudgeService {
  get enabled(): boolean {
    return env.tilcai.judge.enabled;
  }

  async buy(_input: { title: string; prompt: string; photoUrl: string }): Promise<JudgeVerdict> {
    if (!this.enabled) {
      throw new ServiceUnavailableException('Paid AI judge is not enabled');
    }
    throw new ServiceUnavailableException('Paid AI judge requires x402 Solana settlement configuration');
  }
}
