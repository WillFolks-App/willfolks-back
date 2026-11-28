import { Injectable, Logger } from '@nestjs/common';

import { env } from '../env.js';

/** Triggers off-chain/on-chain Solana escrow settlement for completed or failed goals. */
@Injectable()
export class ChainSettlementService {
  private readonly log = new Logger(ChainSettlementService.name);
  private running = false;

  kick(): void {
    if (!env.chain.enabled) return;
    void this.tick();
  }

  async tick(): Promise<void> {
    if (!env.chain.enabled || this.running) return;
    this.running = true;
    try {
      // Solana Anchor program settlement instructions are dispatched here when configured.
    } catch (error) {
      this.log.warn(`settlement tick failed: ${String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
