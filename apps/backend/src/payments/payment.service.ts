import { Injectable, InternalServerErrorException, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WalletService } from '../wallet/wallet.service';
import Stripe from 'stripe';

@Injectable()
export class PaymentService {
    private readonly stripeSecretKey: string;
    private readonly stripeWebhookSecret: string;
    private readonly stripe?: Stripe;

    constructor(
        private readonly walletService: WalletService,
        private readonly configService: ConfigService,
    ) {
        this.stripeSecretKey = this.configService.get<string>('STRIPE_SECRET_KEY') || '';
        this.stripeWebhookSecret = this.configService.get<string>('STRIPE_WEBHOOK_SECRET') || '';
        if (this.stripeSecretKey) {
            this.stripe = new Stripe(this.stripeSecretKey, { apiVersion: '2025-02-24-preview' as any });
        }
    }

    getBankDetails() {
        const bankName = this.configService.get<string>('BANK_NAME');
        const accountName = this.configService.get<string>('BANK_ACCOUNT_NAME');
        const accountNumber = this.configService.get<string>('BANK_ACCOUNT_NUMBER');
        if (!bankName || !accountName || !accountNumber) {
            throw new ServiceUnavailableException('Bank transfer details are not configured. Please contact support.');
        }
        return {
            bankName,
            accountName,
            accountNumber,
            branch: this.configService.get<string>('BANK_BRANCH') || '',
            swiftCode: this.configService.get<string>('BANK_SWIFT_CODE') || '',
            instructions: 'Include your FemoSpace transaction reference. Funds are credited only after manual verification.',
        };
    }

    async createStripeSession(userId: string, amount: number) {
        if (!Number.isFinite(amount) || amount < 1 || amount > 5000) {
            throw new BadRequestException('Deposit amount must be between 1 and 5000 USD');
        }
        if (!this.stripe) throw new ServiceUnavailableException('Stripe payments are not configured');
        if (!this.stripeWebhookSecret) throw new ServiceUnavailableException('Stripe deposits are disabled until webhook signature verification is configured');
        try {
            const frontendUrl = this.configService.get<string>('FRONTEND_URL');
            if (!frontendUrl) throw new ServiceUnavailableException('Frontend return URL is not configured');
            const session = await this.stripe.checkout.sessions.create({
                payment_method_types: ['card'],
                line_items: [{
                    price_data: {
                        currency: 'usd',
                        product_data: { name: 'Femo Wallet Deposit' },
                        unit_amount: Math.round(amount * 100),
                    },
                    quantity: 1,
                }],
                mode: 'payment',
                success_url: `${frontendUrl}/wallet?deposit=success`,
                cancel_url: `${frontendUrl}/wallet?deposit=cancelled`,
                metadata: { userId, type: 'wallet_deposit' },
            });
            if (!session.url) throw new InternalServerErrorException('Stripe did not return a checkout URL');
            return { url: session.url, sessionId: session.id };
        } catch (error) {
            if (error instanceof ServiceUnavailableException || error instanceof BadRequestException) throw error;
            throw new InternalServerErrorException('Unable to create Stripe checkout session');
        }
    }

    async createPayPalOrder(_userId: string, _amount: number) {
        throw new ServiceUnavailableException('PayPal is disabled until live credentials and webhook verification are configured');
    }

    async createBinanceOrder(_userId: string, _amount: number) {
        throw new ServiceUnavailableException('Binance Pay is disabled until live credentials and webhook verification are configured');
    }

    async handleStripeWebhook(rawBody: Buffer, signature: string) {
        if (!this.stripe || !this.stripeWebhookSecret) {
            throw new ServiceUnavailableException('Stripe webhook verification is not configured');
        }
        if (!signature || !rawBody) throw new BadRequestException('Stripe signature and raw request body are required');
        let event: Stripe.Event;
        try {
            event = this.stripe.webhooks.constructEvent(rawBody, signature, this.stripeWebhookSecret);
        } catch {
            throw new BadRequestException('Invalid Stripe webhook signature');
        }
        if (event.type === 'checkout.session.completed') {
            const checkout = event.data.object as Stripe.Checkout.Session;
            if (checkout.payment_status !== 'paid' || checkout.metadata?.type !== 'wallet_deposit' ||
                !checkout.metadata.userId || !checkout.id || !checkout.amount_total) {
                return { received: true, credited: false };
            }
            const amount = checkout.amount_total / 100;
            if (checkout.currency !== 'usd' || amount < 1 || amount > 5000) {
                throw new BadRequestException('Stripe payment amount or currency is invalid');
            }
            await this.walletService.creditVerifiedStripeDeposit(checkout.metadata.userId, amount, event.id, checkout.id);
            return { received: true, credited: true };
        }
        return { received: true, ignored: true };
    }
}
