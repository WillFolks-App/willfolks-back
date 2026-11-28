import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import jsQRModule from 'jsqr';
import { PNG } from 'pngjs';
import qrcode from 'qrcode-generator';
import { DataSource } from 'typeorm';

import { ChainService } from '../chain/chain.service.js';
import { User, WalletTransaction } from '../entities/index.js';
import { env } from '../env.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { WalletService } from './wallet.service.js';

export interface QrPurchase {
  id: string;
  ticket: string;
  usdc: number;
  bob: number;
  bobPerUsd: number;
  expiresAt: string;
  modules: string[] | null;
  image: string;
}

export type QrPurchaseStatus =
  | { status: 'pending' | 'expired'; id: string }
  | { status: 'paid'; id: string; transaction: WalletTransaction };

interface Ticket {
  q: string;
  u: string;
  usdc: number;
  bob: number;
  exp: number;
}

const jsQR = jsQRModule.default;
const round2 = (value: number) => Math.round(value * 100) / 100;
const noteFor = (qrId: string) => `QR ${qrId}`;

interface Collection {
  id: string;
  status: 'PENDING' | 'PAID' | 'CANCELLED' | 'EXPIRED' | 'ERROR';
  provider: string;
  amount: string;
  qr_image?: string;
  expires_at: string;
  payment: { amount: string } | null;
}

/**
 * Buying SPL USDC with a Bolivian bank QR (QR Simple).
 */
@Injectable()
export class QrPurchaseService {
  private readonly log = new Logger(QrPurchaseService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly chain: ChainService,
    private readonly wallet: WalletService,
    private readonly notifications: NotificationsService,
  ) {}

  get enabled(): boolean {
    return env.tilcai.enabled && Boolean(env.tilcai.apiUrl && env.tilcai.qr.apiKey);
  }

  config() {
    const { bobPerUsd, minUsdc, maxUsdc, expiresMinutes } = env.tilcai.qr;
    return { enabled: this.enabled, currency: 'BOB' as const, bobPerUsd, minUsdc, maxUsdc, expiresMinutes };
  }

  async create(userId: string, usdc: number): Promise<QrPurchase> {
    this.requireEnabled();
    const { bobPerUsd, minUsdc, maxUsdc, expiresMinutes } = env.tilcai.qr;
    if (usdc < minUsdc || usdc > maxUsdc) {
      throw new BadRequestException({ code: 'QR_AMOUNT', message: `Between ${minUsdc} and ${maxUsdc} USDC` });
    }
    if (env.chain.enabled) {
      const user = await this.dataSource.manager.findOneOrFail(User, { where: { id: userId }, select: { id: true, walletAddress: true } });
      if (!user.walletAddress) throw new BadRequestException({ code: 'WALLET_REQUIRED', message: 'Link a wallet before buying' });
    }

    const bob = round2(usdc * bobPerUsd);
    const expires = new Date(Date.now() + expiresMinutes * 60_000);
    const data = await this.call<Collection>('POST', '/v1/qr', {
      amount: bob.toFixed(2),
      description: `WillFolks ${usdc} USDC`,
      reference: randomUUID(),
      expires_in_seconds: Math.round(expiresMinutes * 60),
      single_use: true,
      modify_amount: false,
    });
    const id = data.id;
    this.log.log(`QR ${id}: Bs ${bob.toFixed(2)} for ${usdc} USDC via ${data.provider} (user ${userId})`);
    return {
      id,
      ticket: this.sign({ q: id, u: userId, usdc, bob, exp: expires.getTime() }),
      usdc,
      bob,
      bobPerUsd,
      expiresAt: expires.toISOString(),
      modules: this.modules(data.qr_image ?? ''),
      image: data.qr_image ?? '',
    };
  }

  async confirm(userId: string, rawTicket: string): Promise<QrPurchaseStatus> {
    this.requireEnabled();
    const ticket = this.verify(rawTicket, userId);
    const id = ticket.q;

    const credited = await this.credited(userId, id);
    if (credited) return { status: 'paid', id, transaction: credited };

    const state = await this.call<Collection>('GET', `/v1/qr/${encodeURIComponent(id)}`);
    const paid = state.status === 'PAID' ? Number(state.payment?.amount ?? state.amount) : 0;
    if (state.status !== 'PAID' || paid + 0.005 < ticket.bob) {
      const expired =
        state.status === 'CANCELLED' ||
        state.status === 'EXPIRED' ||
        state.status === 'ERROR' ||
        (state.status === 'PENDING' && Date.now() > ticket.exp);
      return { status: expired ? 'expired' : 'pending', id };
    }

    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`wf-qr-${id}`]);
      const again = await manager.findOneBy(WalletTransaction, { userId, type: 'deposit', note: noteFor(id) });
      if (again) return { status: 'paid' as const, id, transaction: again };

      let txHash: string | undefined;
      if (env.chain.enabled) {
        const user = await manager.findOneOrFail(User, { where: { id: userId }, select: { id: true, walletAddress: true } });
        if (!user.walletAddress) throw new BadRequestException({ code: 'WALLET_REQUIRED', message: 'Link a wallet before buying' });
        txHash = await this.chain.payUsdc(user.walletAddress, ticket.usdc, `wf-qr-${id}`);
      }
      const transaction = await this.wallet.record(manager, {
        userId,
        type: 'deposit',
        amount: ticket.usdc,
        method: 'fiat',
        note: noteFor(id),
        ...(txHash ? { txHash } : {}),
      });
      await this.notifications.push(
        manager,
        userId,
        'wallet',
        'deposit',
        { amount: ticket.usdc, reference: transaction.referenceCode },
        { transactionId: transaction.id },
      );
      return { status: 'paid' as const, id, transaction };
    });
  }

  private credited(userId: string, id: string) {
    return this.dataSource.manager.findOneBy(WalletTransaction, { userId, type: 'deposit', note: noteFor(id) });
  }

  private requireEnabled() {
    if (!this.enabled) throw new ServiceUnavailableException({ code: 'QR_DISABLED', message: 'QR purchases are not available' });
  }

  modules(base64Png: string): string[] | null {
    try {
      const png = PNG.sync.read(Buffer.from(base64Png, 'base64'));
      const read = jsQR(new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length), png.width, png.height);
      if (!read) return null;
      const qr = qrcode(0, 'H');
      qr.addData(read.data, 'Byte');
      qr.make();
      const size = qr.getModuleCount();
      return Array.from({ length: size }, (_, row) =>
        Array.from({ length: size }, (_, col) => (qr.isDark(row, col) ? '1' : '0')).join(''),
      );
    } catch (error) {
      this.log.warn(`could not read the QR image: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  private mac(body: string) {
    return createHmac('sha256', `wf-qr:${env.jwtSecret}`).update(body).digest('base64url');
  }

  private sign(ticket: Ticket): string {
    const body = Buffer.from(JSON.stringify(ticket)).toString('base64url');
    return `${body}.${this.mac(body)}`;
  }

  private verify(raw: string, userId: string): Ticket {
    const [body, mac] = String(raw).split('.');
    const expected = body ? this.mac(body) : '';
    const ok = Boolean(body && mac && mac.length === expected.length && timingSafeEqual(Buffer.from(mac), Buffer.from(expected)));
    let ticket: Ticket | null = null;
    try {
      ticket = ok ? (JSON.parse(Buffer.from(body!, 'base64url').toString()) as Ticket) : null;
    } catch {
      ticket = null;
    }
    if (!ticket || ticket.u !== userId) throw new BadRequestException({ code: 'QR_TICKET', message: 'Unknown purchase' });
    return ticket;
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${env.tilcai.apiUrl}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${env.tilcai.qr.apiKey}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      this.log.warn(`QR ${method} ${path}: ${error instanceof Error ? error.message : String(error)}`);
      throw new HttpException({ code: 'QR_UNREACHABLE', message: 'The QR service did not answer' }, HttpStatus.BAD_GATEWAY);
    }
    const answer = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
    if (!res.ok || !answer) {
      const detail = answer?.error ? `${answer.error.code ?? ''} ${answer.error.message ?? ''}`.trim() : '';
      this.log.warn(`QR ${method} ${path}: HTTP ${res.status} ${detail}`);
      const status = res.status === 404 ? HttpStatus.NOT_FOUND : res.status === 400 ? HttpStatus.BAD_REQUEST : HttpStatus.BAD_GATEWAY;
      throw new HttpException(
        {
          code: res.status === 401 || res.status === 403 ? 'QR_SERVICE' : (answer?.error?.code ?? 'QR_SERVICE'),
          message: answer?.error?.message ?? `HTTP ${res.status}`,
        },
        status,
      );
    }
    return answer;
  }
}
