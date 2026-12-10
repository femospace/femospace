import { Controller, Get, Post, Body, Req, UseGuards, Param, BadRequestException, RawBodyRequest } from '@nestjs/common';
import { Request } from 'express';
import { PaymentService } from './payment.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@Controller('payments')
export class PaymentController {
    constructor(private readonly paymentService: PaymentService) { }

    @Get('bank-details')
    @UseGuards(JwtAuthGuard)
    async getBankDetails() {
        return this.paymentService.getBankDetails();
    }

    @Get('methods')
    async getSupportedMethods() {
        return [
            { id: 'stripe', name: 'Visa / Mastercard', icon: 'credit-card', enabled: Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET) },
            { id: 'bank-transfer', name: 'Direct Bank Transfer', icon: 'bank', enabled: Boolean(process.env.BANK_NAME && process.env.BANK_ACCOUNT_NAME && process.env.BANK_ACCOUNT_NUMBER), manualVerification: true },
            { id: 'paypal', name: 'PayPal', icon: 'paypal', enabled: false },
            { id: 'binance', name: 'Binance Crypto', icon: 'bitcoin', enabled: false },
            { id: 'skrill', name: 'Skrill', icon: 'wallet', enabled: false },
            { id: 'payoneer', name: 'Payoneer', icon: 'check-circle', enabled: false },
        ];
    }

    @Post('create-session/:provider')
    @UseGuards(JwtAuthGuard)
    async createPaymentSession(@Req() req: any, @Param('provider') provider: string, @Body() body: { amount: number }) {
        if (provider === 'stripe') {
            return this.paymentService.createStripeSession(req.user.userId, body.amount);
        } else if (provider === 'paypal') {
            return this.paymentService.createPayPalOrder(req.user.userId, body.amount);
        } else if (provider === 'binance') {
            return this.paymentService.createBinanceOrder(req.user.userId, body.amount);
        }
        throw new BadRequestException('Unsupported payment provider');
    }

    /**
     * Unified Webhook endpoint for all providers.
     * In a real system, you'd use raw body for signature verification.
     */
    @Post('webhook/stripe')
    async handleStripeWebhook(@Req() req: RawBodyRequest<Request>) {
        if (!req.rawBody) throw new BadRequestException('Raw request body is required for Stripe verification');
        return this.paymentService.handleStripeWebhook(req.rawBody, req.headers['stripe-signature'] as string);
    }
}
