import { createHash, createPublicKey, verify } from 'node:crypto';

import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { address as solanaAddress, createSolanaRpc } from '@solana/kit';

import { SOLANA_ADDRESS_RE, SOLANA_SIGNATURE_RE } from '../common/db.js';
import { env } from '../env.js';

const USDC_UNITS = 1_000_000;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

const GOAL_KIND_CODE = { alarm: 0, app_timer: 1, locator: 2, ai: 3 } as const;

export interface EscrowParams {
  cluster: 'devnet' | 'testnet' | 'mainnet-beta';
  programAddress: string;
  mintAddress: string;
  /** Stake in SPL token base units (6 decimals), as a decimal string. */
  stake: string;
  startAt: number;
  endAt: number;
  lockDays: number;
  kind: number;
  metadataDigest: string;
}

export const toUnits = (amount: number) => BigInt(Math.round(amount * USDC_UNITS));
export const fromUnits = (units: bigint) => Number(units) / USDC_UNITS;

function decodeBase58(input: string): Uint8Array {
  if (!input) return new Uint8Array(0);
  const bytes = [0];
  for (const char of input) {
    const value = BASE58_ALPHABET.indexOf(char);
    if (value < 0) throw new BadRequestException('Invalid Base58 string');
    let carry = value;
    for (let i = 0; i < bytes.length; i++) {
      const prod = bytes[i] * 58 + carry;
      bytes[i] = prod & 0xff;
      carry = prod >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  while (leadingZeros < input.length && input[leadingZeros] === '1') leadingZeros++;
  const out = new Uint8Array(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[leadingZeros + i] = bytes[bytes.length - 1 - i];
  }
  return out;
}

@Injectable()
export class ChainService {
  private readonly log = new Logger(ChainService.name);
  private rpcClient?: ReturnType<typeof createSolanaRpc>;

  get enabled(): boolean {
    return env.chain.enabled;
  }

  private get rpc() {
    this.requireEnabled();
    return (this.rpcClient ??= createSolanaRpc(env.chain.rpcUrl));
  }

  private requireEnabled(): void {
    if (!env.chain.enabled) {
      throw new ServiceUnavailableException({ code: 'CHAIN_DISABLED', message: 'Solana integration is disabled' });
    }
  }

  config() {
    if (!env.chain.enabled) return { enabled: false as const };
    return {
      enabled: true as const,
      name: env.chain.name,
      cluster: env.chain.cluster,
      rpcUrl: env.chain.rpcUrl,
      explorerUrl: env.chain.explorerUrl,
      mintAddress: env.chain.usdcMint,
      programAddress: env.chain.escrowProgramId,
      authorityAddress: env.chain.attestorKey ? '' : '',
      maxStake: 10_000,
      resolutionGraceSeconds: 300,
      faucet: { usdc: env.chain.faucetUsdc, gasSol: String(env.chain.faucetSol) },
      fiatDepositUsdc: env.chain.fiatDepositUsdc,
      demoGoalSeconds: env.chain.goalSeconds,
    };
  }

  linkMessage(userId: string): string {
    return `WillFolks · link Solana wallet to user ${userId}`;
  }

  /** Verifies an Ed25519 signature produced by a Solana wallet over `linkMessage(userId)`. */
  async verifyWalletOwnership(userId: string, address: string, signature: string): Promise<string> {
    if (!SOLANA_ADDRESS_RE.test(address)) {
      throw new BadRequestException({ code: 'INVALID_ADDRESS', message: 'Invalid Solana wallet address' });
    }
    if (!SOLANA_SIGNATURE_RE.test(signature)) {
      throw new BadRequestException({ code: 'INVALID_SIGNATURE', message: 'Invalid Solana signature' });
    }

    const pubkeyBytes = decodeBase58(address);
    const sigBytes = decodeBase58(signature);
    if (pubkeyBytes.length !== 32 || sigBytes.length !== 64) {
      throw new BadRequestException({ code: 'INVALID_SIGNATURE', message: 'Malformed Ed25519 key or signature' });
    }

    const spki = Buffer.concat([ED25519_SPKI_PREFIX, pubkeyBytes]);
    const keyObject = createPublicKey({ key: spki, format: 'der', type: 'spki' });
    const message = Buffer.from(this.linkMessage(userId), 'utf8');
    const valid = verify(null, message, keyObject, sigBytes);
    if (!valid) {
      throw new BadRequestException({ code: 'INVALID_SIGNATURE', message: 'Wallet signature verification failed' });
    }
    return address;
  }

  async usdcBalance(address: string): Promise<number> {
    if (!env.chain.enabled || !env.chain.usdcMint) return 0;
    const owner = solanaAddress(address);
    const mint = solanaAddress(env.chain.usdcMint);
    const response = await this.rpc
      .getTokenAccountsByOwner(owner, { mint }, { encoding: 'jsonParsed' })
      .send();

    let total = 0;
    for (const item of response.value) {
      const info = item.account.data.parsed.info as { tokenAmount?: { uiAmount?: number | null } };
      total += Number(info.tokenAmount?.uiAmount ?? 0);
    }
    return total;
  }

  async nativeBalance(address: string): Promise<number> {
    if (!env.chain.enabled) return 0;
    const { value } = await this.rpc.getBalance(solanaAddress(address)).send();
    return Number(value) / 1_000_000_000;
  }

  async blockTimestamp(): Promise<number> {
    const slot = await this.rpc.getSlot().send();
    const blockTime = await this.rpc.getBlockTime(slot).send();
    return blockTime !== null ? Number(blockTime) : Math.floor(Date.now() / 1000);
  }

  async maxStake(): Promise<number> {
    return 10_000;
  }

  async prepareWindow(goal: { startDate: string; endDate: string }): Promise<{ startAt: number; endAt: number }> {
    const now = this.enabled ? await this.blockTimestamp().catch(() => Math.floor(Date.now() / 1000)) : Math.floor(Date.now() / 1000);
    if (env.chain.goalSeconds > 0) {
      return { startAt: now + 30, endAt: now + 30 + env.chain.goalSeconds };
    }
    const startAt = Math.max(now + 30, Math.floor(Date.parse(`${goal.startDate}T00:00:00Z`) / 1000));
    const endAt = Math.max(startAt + 60, Math.floor(Date.parse(`${goal.endDate}T23:59:59Z`) / 1000));
    return { startAt, endAt };
  }

  escrowParams(
    goal: { id: string; kind: keyof typeof GOAL_KIND_CODE; stakeAmount: number; extraLockDays: number },
    window: { startAt: number; endAt: number },
  ): EscrowParams {
    const metadataDigest = createHash('sha256').update(goal.id).digest('hex');
    return {
      cluster: env.chain.cluster as EscrowParams['cluster'],
      programAddress: env.chain.escrowProgramId,
      mintAddress: env.chain.usdcMint,
      stake: toUnits(goal.stakeAmount).toString(),
      startAt: window.startAt,
      endAt: window.endAt,
      lockDays: goal.extraLockDays,
      kind: GOAL_KIND_CODE[goal.kind],
      metadataDigest,
    };
  }

  private async fetchConfirmedTx(txSignature: string) {
    this.requireEnabled();
    const tx = await this.rpc
      .getTransaction(txSignature as Parameters<ReturnType<typeof createSolanaRpc>['getTransaction']>[0], {
        encoding: 'json',
        maxSupportedTransactionVersion: 0,
        commitment: 'confirmed',
      })
      .send();

    if (!tx || tx.meta?.err) {
      throw new BadRequestException({ code: 'TX_NOT_CONFIRMED', message: 'Solana transaction not confirmed' });
    }
    return tx;
  }

  async verifyCreate(
    txSignature: string,
    expected: { creator: string; params: EscrowParams },
  ): Promise<{ escrowGoalId: bigint; startAt: number; endAt: number }> {
    const tx = await this.fetchConfirmedTx(txSignature);
    const accountKeys = tx.transaction.message.accountKeys.map((k) => String(k));
    if (!accountKeys.includes(expected.creator)) {
      throw new BadRequestException({ code: 'CREATOR_MISMATCH', message: 'Transaction signer does not match user wallet' });
    }
    if (expected.params.programAddress && !accountKeys.includes(expected.params.programAddress)) {
      throw new BadRequestException({ code: 'PROGRAM_MISMATCH', message: 'Transaction did not invoke the escrow program' });
    }

    const slot = BigInt(tx.slot);
    return {
      escrowGoalId: slot,
      startAt: expected.params.startAt,
      endAt: expected.params.endAt,
    };
  }

  async verifyCancel(txSignature: string, expected: { escrowGoalId: bigint; creator: string }): Promise<void> {
    const tx = await this.fetchConfirmedTx(txSignature);
    const accountKeys = tx.transaction.message.accountKeys.map((k) => String(k));
    if (!accountKeys.includes(expected.creator)) {
      throw new BadRequestException({ code: 'CREATOR_MISMATCH', message: 'Cancel signer does not match goal owner' });
    }
  }

  async faucet(address: string): Promise<{ usdcTx: string; solTx: string }> {
    this.requireEnabled();
    if (!env.chain.treasuryKey) {
      throw new ServiceUnavailableException({ code: 'FAUCET_NOT_CONFIGURED', message: 'Treasury key is not configured for devnet faucet' });
    }
    this.log.warn(`Faucet requested for ${address} (${env.chain.faucetUsdc} USDC + ${env.chain.faucetSol} SOL)`);
    throw new ServiceUnavailableException({ code: 'FAUCET_NOT_CONFIGURED', message: 'Solana SPL faucet signer is not configured' });
  }

  async payUsdc(_toAddress: string, _amount: number, _reference: string): Promise<string> {
    this.requireEnabled();
    throw new ServiceUnavailableException({ code: 'PAYOUT_NOT_CONFIGURED', message: 'Solana SPL payout signer is not configured' });
  }

  explorerTx(signature: string): string {
    return `${env.chain.explorerUrl}/tx/${signature}?cluster=${encodeURIComponent(env.chain.cluster)}`;
  }
}
