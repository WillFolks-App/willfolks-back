import { generateKeyPairSync, sign } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { encodeBase58, simulatedTxHash, SOLANA_ADDRESS_RE, SOLANA_SIGNATURE_RE } from '../common/db.js';
import { ChainService } from './chain.service.js';

describe('ChainService (Solana)', () => {
  const service = new ChainService();

  it('exposes Solana network configuration', () => {
    const config = service.config();
    if (config.enabled) {
      expect(config.name).toBe('solana-devnet');
      expect(config.cluster).toBe('devnet');
      expect(config.mintAddress).toMatch(SOLANA_ADDRESS_RE);
    } else {
      expect(config).toEqual({ enabled: false });
    }
  });

  it('generates valid Base58 simulated transaction signatures', () => {
    const sig = simulatedTxHash();
    expect(sig).toMatch(SOLANA_SIGNATURE_RE);
  });

  it('verifies a valid Ed25519 wallet ownership signature and rejects invalid ones', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ format: 'der', type: 'spki' });
    const rawPubkey = new Uint8Array(spki.subarray(-32));
    const address = encodeBase58(rawPubkey);

    const userId = '550e8400-e29b-41d4-a716-446655440000';
    const message = Buffer.from(service.linkMessage(userId), 'utf8');
    const signature = encodeBase58(new Uint8Array(sign(null, message, privateKey)));

    await expect(service.verifyWalletOwnership(userId, address, signature)).resolves.toBe(address);
    await expect(service.verifyWalletOwnership('other-user-id', address, signature)).rejects.toThrow(BadRequestException);
    await expect(service.verifyWalletOwnership(userId, 'not-a-solana-address', signature)).rejects.toThrow(BadRequestException);
  });
});
