import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { MonetizationService } from './monetization.service';
import { KYCStatus } from '../kyc/schemas/kyc-profile.schema';

describe('MonetizationService safety controls', () => {
    const profileModel: any = { findOne: jest.fn(), findOneAndUpdate: jest.fn() };
    const walletModel: any = {};
    const transModel: any = {};
    const payoutModel: any = {};
    const giftModel: any = {};
    const tierModel: any = {};
    const subModel: any = {};
    const adModel: any = {};
    const userModel: any = { findById: jest.fn() };
    const kycService: any = { getProfile: jest.fn() };
    const connection: any = { startSession: jest.fn() };
    const notificationsService: any = { createNotification: jest.fn() };
    const service = new MonetizationService(
        profileModel, walletModel, transModel, payoutModel, giftModel,
        tierModel, subModel, adModel, userModel, kycService, connection, notificationsService,
    );

    it('does not mint coins without verified payment', async () => {
        await expect(service.buyCoins('user-id', { amount: 100, paymentMethodId: 'fake' } as any))
            .rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('does not create unpaid subscriptions', async () => {
        await expect(service.subscribe('user-id', 'tier-id'))
            .rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('does not create unverified ad earnings', async () => {
        await expect(service.trackAdImpression('creator-id', 'video-id', 100))
            .rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('rejects malformed withdrawal requests before touching the ledger', async () => {
        await expect(service.withdraw('not-an-object-id', { amount: 50, method: 'bank' } as any))
            .rejects.toBeInstanceOf(BadRequestException);
    });

    it('requires approved KYC before monetization can be enabled', async () => {
        userModel.findById.mockResolvedValue({
            createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
            isEmailVerified: true,
        });
        kycService.getProfile.mockResolvedValue({ status: KYCStatus.PENDING });
        await expect(service.enableMonetization('507f1f77bcf86cd799439011'))
            .rejects.toBeInstanceOf(BadRequestException);
        expect(profileModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
});
