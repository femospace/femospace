import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { PaymentService } from './payment.service';

describe('PaymentService safety checks', () => {
    const walletService = {
        creditVerifiedStripeDeposit: jest.fn(),
    } as any;
    // Isolate the database settings lookup so tests never require a live MongoDB instance.
    const connection = { collection: jest.fn(() => ({ findOne: jest.fn().mockResolvedValue(null) })) } as any;
    const configService = {
        get: jest.fn(() => undefined),
    } as any;
    let service: PaymentService;

    beforeEach(() => {
        jest.clearAllMocks();
        service = new PaymentService(walletService, configService, connection);
    });

    it('does not return fake PayPal orders', async () => {
        await expect(service.createPayPalOrder('user-id', 10))
            .rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('does not return fake Binance orders', async () => {
        await expect(service.createBinanceOrder('user-id', 10))
            .rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('rejects invalid Stripe deposit amounts before contacting the provider', async () => {
        await expect(service.createStripeSession('user-id', 0))
            .rejects.toBeInstanceOf(BadRequestException);
        await expect(service.createStripeSession('user-id', 5001))
            .rejects.toBeInstanceOf(BadRequestException);
    });

    it('fails closed when Stripe is not configured', async () => {
        await expect(service.createStripeSession('user-id', 10))
            .rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('does not create Stripe checkout sessions without webhook verification', async () => {
        const configured = new PaymentService(walletService, {
            get: (key: string) => key === 'STRIPE_SECRET_KEY' ? 'sk_test_placeholder' : key === 'FRONTEND_URL' ? 'https://femospace.space' : undefined,
        } as any, connection);
        await expect(configured.createStripeSession('user-id', 10))
            .rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    // Bank details are loaded from the configured database settings.
    it('does not publish placeholder bank account details', async () => {
        const details = await service.getBankDetails();
        expect(details.configured).toBe(false);
        expect(details.bankName).toBeNull();
        expect(details.accountNumber).toBeNull();
    });

    it('does not accept webhook payloads without configured signature verification', async () => {
        await expect(service.handleWebhook('stripe', Buffer.from('{}')))
            .rejects.toBeInstanceOf(ServiceUnavailableException);
    });
});
