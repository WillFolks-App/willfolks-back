import { HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

import { env } from '../env.js';

export interface CreateSolanaIssuanceInput {
  externalRef: string;
  owner: string;
  createKey: string;
  idempotencyKey?: string;
}

export interface SubmitSolanaIssuanceInput {
  transaction?: string;
  ownerSignature?: string;
}

export interface RampPreviewInput {
  issuanceId: string;
  amountBob: string;
}

@Injectable()
export class TilcaiService {
  private readonly log = new Logger(TilcaiService.name);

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

  get accountsEnabled(): boolean {
    return env.tilcai.enabled && Boolean(env.tilcai.apiUrl && (env.tilcai.accountsApiKey || env.tilcai.apiKey));
  }

  private get authKey(): string {
    return env.tilcai.accountsApiKey || env.tilcai.apiKey;
  }

  private requireConfigured(): void {
    if (!this.enabled || !env.tilcai.apiUrl) {
      throw new ServiceUnavailableException({ code: 'TILCAI_DISABLED', message: 'TilcAI integration is disabled' });
    }
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    opts?: { body?: unknown; auth?: boolean; idempotencyKey?: string },
  ): Promise<T> {
    this.requireConfigured();
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts?.auth !== false) {
      if (!this.authKey) {
        throw new ServiceUnavailableException({ code: 'TILCAI_KEY_MISSING', message: 'TilcAI API key is not configured' });
      }
      headers.authorization = `Bearer ${this.authKey}`;
    }
    if (opts?.idempotencyKey) {
      headers['idempotency-key'] = opts.idempotencyKey;
    }
    if (opts?.body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    let res: Response;
    try {
      res = await fetch(`${env.tilcai.apiUrl}${path}`, {
        method,
        headers,
        ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      this.log.warn(`TilcAI ${method} ${path}: ${error instanceof Error ? error.message : String(error)}`);
      throw new HttpException({ code: 'TILCAI_UNREACHABLE', message: 'TilcAI did not respond' }, HttpStatus.BAD_GATEWAY);
    }

    const data = (await res.json().catch(() => null)) as
      | (T & { error?: { code?: string; message?: string }; detail?: string })
      | null;
    if (!res.ok || !data) {
      const code = data?.error?.code ?? 'TILCAI_ERROR';
      const message = data?.detail ? `${data.error?.message ?? 'TilcAI error'} (${data.detail})` : (data?.error?.message ?? `HTTP ${res.status}`);
      this.log.warn(`TilcAI ${method} ${path}: HTTP ${res.status} ${code} ${message}`);
      const status =
        res.status === 400
          ? HttpStatus.BAD_REQUEST
          : res.status === 404
            ? HttpStatus.NOT_FOUND
            : res.status === 409
              ? HttpStatus.CONFLICT
              : HttpStatus.BAD_GATEWAY;
      throw new HttpException({ code, message }, status);
    }
    return data;
  }

  async status() {
    if (!this.enabled || !env.tilcai.apiUrl) {
      return {
        enabled: false,
        apiUrl: env.tilcai.apiUrl || null,
        network: env.tilcai.environment,
        health: null,
        solana: null,
      };
    }

    const [health, capabilities, x402] = await Promise.all([
      this.request<Record<string, unknown>>('GET', '/health', { auth: false }).catch((err: unknown) => ({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })),
      this.authKey
        ? this.request<Record<string, unknown>>('GET', '/v1/solana/capabilities').catch(() => null)
        : Promise.resolve(null),
      this.authKey
        ? this.request<Record<string, unknown>>('GET', '/v1/solana/x402/supported').catch(() => null)
        : Promise.resolve(null),
    ]);

    return {
      enabled: true,
      apiUrl: env.tilcai.apiUrl,
      network: env.tilcai.environment,
      accountsEnabled: this.accountsEnabled,
      vaultFaucet: this.vaultFaucet,
      vaultDeposits: this.vaultDeposits,
      relayValidation: this.relayValidation,
      health,
      solana: capabilities,
      x402,
    };
  }

  solanaCapabilities() {
    return this.request<Record<string, unknown>>('GET', '/v1/solana/capabilities');
  }

  x402Supported() {
    return this.request<Record<string, unknown>>('GET', '/v1/solana/x402/supported');
  }

  x402Verify(payload: Record<string, unknown>) {
    return this.request<Record<string, unknown>>('POST', '/v1/solana/x402/verify', { body: payload });
  }

  x402Settle(payload: Record<string, unknown>) {
    return this.request<Record<string, unknown>>('POST', '/v1/solana/x402/settle', { body: payload });
  }

  createSolanaIssuance(input: CreateSolanaIssuanceInput) {
    const idempotencyKey = input.idempotencyKey ?? `wf-sol-${input.externalRef}-${input.createKey.slice(0, 12)}`;
    return this.request<Record<string, unknown>>('POST', '/v1/accounts/solana/issuances', {
      body: { externalRef: input.externalRef, owner: input.owner, createKey: input.createKey },
      idempotencyKey,
    });
  }

  getSolanaIssuance(id: string) {
    return this.request<Record<string, unknown>>('GET', `/v1/accounts/solana/issuances/${encodeURIComponent(id)}`);
  }

  submitSolanaIssuance(id: string, body: SubmitSolanaIssuanceInput) {
    return this.request<Record<string, unknown>>('POST', `/v1/accounts/solana/issuances/${encodeURIComponent(id)}/submit`, { body });
  }

  reconcileSolanaIssuance(id: string) {
    return this.request<Record<string, unknown>>('POST', `/v1/accounts/solana/issuances/${encodeURIComponent(id)}/reconcile`, { body: {} });
  }

  rampPreview(input: RampPreviewInput) {
    return this.request<Record<string, unknown>>('POST', '/v1/solana/ramp/preview', { body: input });
  }
}
