import { BadGatewayException, BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';
import { safeEqualHex } from '../../common/helpers/secret-box';

/** Minimal Razorpay REST client (orders, payments, capture). RAZORPAY_API_BASE overrides the address for testing. */
export class RazorpayClient {
  private readonly base = (process.env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1').replace(/\/+$/, '');

  constructor(private readonly keyId: string, private readonly keySecret: string) {
    if (!keyId || !keySecret) throw new BadRequestException('Online payment keys are not set up for this mode.');
  }

  private async call(method: 'GET' | 'POST', path: string, body?: any): Promise<any> {
    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        method,
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000),
      });
    } catch (e: any) {
      throw new BadGatewayException(`Could not reach Razorpay (${e?.name === 'TimeoutError' ? 'timed out' : 'network error'}). Please try again.`);
    }
    const text = await res.text();
    let json: any = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
    if (res.status === 401) throw new BadRequestException('Razorpay rejected the keys. Check the Key ID and Key Secret.');
    if (!res.ok) {
      const msg = json?.error?.description || json?.error?.reason || `Razorpay error ${res.status}`;
      throw new BadGatewayException(`Razorpay: ${msg}`);
    }
    return json;
  }

  /** A harmless call that only succeeds with valid keys. */
  async testKeys() {
    await this.call('GET', '/orders?count=1');
    return true;
  }

  createOrder(amountPaise: number, receipt: string, notes: Record<string, string>) {
    return this.call('POST', '/orders', { amount: amountPaise, currency: 'INR', receipt: receipt.slice(0, 40), notes, payment_capture: 1 });
  }

  getPayment(paymentId: string) {
    return this.call('GET', `/payments/${encodeURIComponent(paymentId)}`);
  }

  getOrderPayments(orderId: string) {
    return this.call('GET', `/orders/${encodeURIComponent(orderId)}/payments`);
  }

  capture(paymentId: string, amountPaise: number) {
    return this.call('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, { amount: amountPaise, currency: 'INR' });
  }

  /** Checkout signature: HMAC-SHA256(order_id + "|" + payment_id, key secret). */
  static checkoutSignatureOk(orderId: string, paymentId: string, signature: string, keySecret: string) {
    const expected = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
    return safeEqualHex(expected, signature);
  }

  /** Webhook signature: HMAC-SHA256(raw request body, webhook secret). */
  static webhookSignatureOk(rawBody: Buffer | string, signature: string, webhookSecret: string) {
    const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
    return safeEqualHex(expected, signature);
  }
}
