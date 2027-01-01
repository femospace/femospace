import { BadRequestException } from '@nestjs/common';
import { WalletService } from './wallet.service';

describe('WalletService safety checks', () => {
    const service = new WalletService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, { createNotification: jest.fn() } as any);

    it('rejects direct wallet credit from unverified payment methods', async () => {
        await expect(service.deposit('507f1f77bcf86cd799439011', 10, 'stripe'))
            .rejects.toBeInstanceOf(BadRequestException);
        await expect(service.deposit('507f1f77bcf86cd799439011', 10, 'paypal'))
            .rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects zero, negative and excessive deposits', async () => {
        await expect(service.deposit('507f1f77bcf86cd799439011', 0, 'bank-transfer'))
            .rejects.toBeInstanceOf(BadRequestException);
        await expect(service.deposit('507f1f77bcf86cd799439011', -1, 'bank-transfer'))
            .rejects.toBeInstanceOf(BadRequestException);
        await expect(service.deposit('507f1f77bcf86cd799439011', 5001, 'bank-transfer'))
            .rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects escrow release with invalid identifiers before database access', async () => {
        await expect(service.releaseEscrow('bad-order-id', 'bad-user-id'))
            .rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects escrow creation with invalid identifiers', async () => {
        await expect(service.holdInEscrow('bad-buyer', 'bad-seller', 10, 'bad-order'))
            .rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects invalid AI credit deductions', async () => {
        await expect(service.deductAICredits('bad-user-id', 0, 'test'))
            .rejects.toBeInstanceOf(BadRequestException);
    });
});
