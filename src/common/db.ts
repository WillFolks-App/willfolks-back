import { DefaultNamingStrategy, ValueTransformer } from 'typeorm';

const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Base58 regex for Solana public keys (32-44 chars). */
export const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Base58 regex for Solana transaction signatures (64-88 chars). */
export const SOLANA_SIGNATURE_RE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

/** Maps camelCase properties onto snake_case database columns. */
export class SnakeNamingStrategy extends DefaultNamingStrategy {
  override columnName(propertyName: string, customName: string | undefined, embeddedPrefixes: string[]): string {
    return customName ?? snake([...embeddedPrefixes, propertyName].join('_'));
  }

  override joinColumnName(relationName: string, referencedColumnName: string): string {
    return snake(`${relationName}_${referencedColumnName}`);
  }
}

/** Postgres returns `numeric` as a string; amounts here fit safely in a double. */
export const numeric: ValueTransformer = {
  to: (value?: number | null) => value,
  from: (value?: string | null) => (value === null || value === undefined ? value : Number(value)),
};

/** `time` columns come back as HH:MM:SS; the API speaks HH:MM. */
export const hhmm: ValueTransformer = {
  to: (value?: string | null) => value,
  from: (value?: string | null) => (typeof value === 'string' ? value.slice(0, 5) : value),
};

export const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** Encodes bytes to Base58 (Solana format). */
export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const digits = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      const value = digits[i] * 256 + carry;
      digits[i] = value % 58;
      carry = Math.floor(value / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) leadingZeros++;
  return (
    '1'.repeat(leadingZeros) +
    digits
      .reverse()
      .map((digit) => BASE58_ALPHABET[digit])
      .join('')
  );
}

/** Random 64-byte Base58 signature standing in for a Solana transaction signature in simulated mode. */
export function simulatedTxHash(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  return encodeBase58(bytes);
}

/**
 * Drops the keys a request left out. DTO classes declare every field, so an instance
 * carries `undefined` for the absent ones, which would overwrite real values on assign.
 */
export function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;
}
