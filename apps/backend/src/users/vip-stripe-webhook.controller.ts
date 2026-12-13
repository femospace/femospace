import { Controller, Post, Req, Headers, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { VipService } from './vip.service';

@Controller('vip/webhook')
export class VipStripeWebhookController {
  constructor(private readonly config: ConfigService, private readonly vipService: VipService) {}

  @Post('stripe')
  async stripeWebhook(@Req() req: any, @Headers('stripe-signature') signature: string) {
    const secret = this.config.get<string>('STRIPE_SECRET_KEY');
    const webhookSecret = this.config.get<string>('STRIPE_VIP_WEBHOOK_SECRET');
    if (!secret || !webhookSecret || !signature || !req.rawBody) {
      throw new BadRequestException('Stripe VIP webhook is not configured');
    }
    const stripe = new Stripe(secret, { apiVersion: '2025-02-24-preview' as any });
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(req.rawBody, signature, webhookSecret);
    } catch {
      throw new BadRequestException('Invalid Stripe webhook signature');
    }
    if (event.type === 'checkout.session.expired') {
      const session = event.data.object as Stripe.Checkout.Session;
      const purchaseId = session.metadata?.vipPurchaseId;
      if (purchaseId) await this.vipService.releaseExpiredCheckout(purchaseId);
    }
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.payment_status === 'paid') {
        const purchaseId = session.metadata?.vipPurchaseId;
        if (!purchaseId) throw new BadRequestException('VIP purchase reference is missing');
        await this.vipService.completePurchase(purchaseId, session.payment_intent?.toString() || session.id);
      }
    }
    return { received: true };
  }
}
