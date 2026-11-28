import { resolve } from 'node:path';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment and the defaults below.
}

const isProduction = process.env.NODE_ENV === 'production';

if (isProduction && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET is required in production');
}

const chainEnabled = (process.env.CHAIN_ENABLED ?? 'false') === 'true';

/** `unset` follows `fallback`; an explicit "true"/"false" wins. */
const flag = (value: string | undefined, fallback: boolean) =>
  value === undefined || value === '' ? fallback : value === 'true';

const tilcaiEnabled = (process.env.TILCAI_ENABLED ?? 'false') === 'true';
const tilcaiRelayerReady = Boolean(process.env.TILCAI_RELAYER_URL && process.env.TILCAI_RELAYER_API_KEY);

export const env = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '127.0.0.1',
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://willfolks:willfolks@127.0.0.1:5432/willfolks',
  databasePoolMax: Number(process.env.DATABASE_POOL_MAX ?? 10),
  cronSecret: process.env.CRON_SECRET ?? '',
  blobToken: process.env.BLOB_READ_WRITE_TOKEN ?? '',
  jwtSecret: process.env.JWT_SECRET ?? 'change-me-local-dev-secret',
  devLogin: (process.env.AUTH_DEV_LOGIN ?? String(!isProduction)) === 'true',
  aiVerifierMode: process.env.AI_VERIFIER_MODE === 'manual' ? ('manual' as const) : ('auto-approve' as const),
  publicUrl: (process.env.PUBLIC_URL ?? '').replace(/\/$/, ''),
  uploadsDir: resolve(process.env.UPLOADS_DIR ?? 'uploads'),
  /** Escrow on-chain en Solana. Con `CHAIN_ENABLED=false` el backend mantiene el libro simulado. */
  chain: {
    enabled: chainEnabled,
    name: process.env.CHAIN_NAME ?? 'solana-devnet',
    cluster: process.env.SOLANA_CLUSTER ?? 'devnet',
    id: Number(process.env.CHAIN_ID ?? 103),
    rpcUrl: process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com',
    explorerUrl: (process.env.SOLANA_EXPLORER_URL ?? 'https://explorer.solana.com').replace(/\/$/, ''),
    usdcMint: process.env.USDC_MINT ?? '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    escrowProgramId: process.env.ESCROW_PROGRAM_ID ?? '',
    attestorKey: process.env.ATTESTOR_PRIVATE_KEY ?? '',
    treasuryKey: process.env.TREASURY_PRIVATE_KEY ?? '',
    faucetUsdc: Number(process.env.FAUCET_USDC ?? 3),
    faucetSol: Number(process.env.FAUCET_SOL ?? 0.05),
    fiatDepositUsdc: Number(process.env.FIAT_DEPOSIT_USDC ?? 1),
    goalSeconds: Number(process.env.CHAIN_GOAL_SECONDS ?? 0),
    sweepMs: Number(process.env.CHAIN_SWEEP_MS ?? 15_000),
  },
  /**
   * Integracion con TilcAI. Con `TILCAI_ENABLED=false` el backend no la usa en absoluto.
   */
  tilcai: {
    enabled: tilcaiEnabled,
    apiUrl: (process.env.TILCAI_API_URL ?? '').replace(/\/$/, ''),
    apiKey: process.env.TILCAI_API_KEY ?? '',
    accountsApiKey: process.env.TILCAI_ACCOUNTS_API_KEY ?? '',
    environment: process.env.TILCAI_NETWORK === 'mainnet' ? ('mainnet' as const) : ('testnet' as const),
    relayerUrl: (process.env.TILCAI_RELAYER_URL ?? '').replace(/\/$/, ''),
    relayerApiKey: process.env.TILCAI_RELAYER_API_KEY ?? '',
    relayerId: process.env.TILCAI_RELAYER_ID || 'solana-devnet-relayer',
    vaultFaucet: flag(
      process.env.TILCAI_VAULT_FAUCET,
      flag(process.env.TILCAI_VAULT_FUNDS, tilcaiEnabled && Boolean(process.env.TILCAI_API_URL && process.env.TILCAI_API_KEY)),
    ),
    vaultDeposits: flag(
      process.env.TILCAI_VAULT_DEPOSITS,
      flag(process.env.TILCAI_VAULT_FUNDS, tilcaiEnabled && Boolean(process.env.TILCAI_API_URL && process.env.TILCAI_API_KEY)),
    ),
    relayValidation: flag(process.env.TILCAI_RELAY_VALIDATION, tilcaiEnabled && tilcaiRelayerReady),
    qr: {
      apiKey: process.env.TILCAI_QR_API_KEY || process.env.TILCAI_API_KEY || '',
      bobPerUsd: Number(process.env.QR_BOB_PER_USD ?? 11.89),
      minUsdc: Number(process.env.QR_MIN_USDC ?? 1),
      maxUsdc: Number(process.env.QR_MAX_USDC ?? 10),
      expiresMinutes: Number(process.env.QR_EXPIRES_MINUTES ?? 15),
    },
    judge: {
      enabled: flag(process.env.TILCAI_AI_JUDGE, false) && tilcaiEnabled && tilcaiRelayerReady,
      price: process.env.AI_JUDGE_PRICE ?? '0.01',
      payTo: process.env.AI_JUDGE_PAYTO ?? '',
      url: (process.env.AI_JUDGE_URL ?? '').replace(/\/$/, ''),
    },
  },
};
