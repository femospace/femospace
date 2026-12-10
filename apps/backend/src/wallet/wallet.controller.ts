import { Controller, Get, Post, Body, Req, UseGuards, BadRequestException } from '@nestjs/common';
import { WalletService } from './wallet.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@Controller('wallet')
@UseGuards(JwtAuthGuard)
export class WalletController {
    constructor(private readonly walletService: WalletService) { }

    @Get('me')
    async getWallet(@Req() req: any) {
        return await this.walletService.getWalletStats(req.user.userId);
    }

    @Get('transactions')
    async getTransactions(@Req() req: any) {
        return await this.walletService.getTransactions(req.user.userId);
    }

    @Post('deposit')
    async depositFunds(@Req() req: any, @Body() body: { amount: number; method: string; referenceId?: string }) {
        if (!Number.isFinite(body.amount) || body.amount <= 0 || body.amount > 5000) throw new BadRequestException('Deposit amount must be between 0 and 5000 USD');
        if (body.method !== 'bank-transfer') throw new BadRequestException('This payment method is not enabled for direct wallet deposits');
        return await this.walletService.deposit(req.user.userId, body.amount, 'bank-transfer', body.referenceId);
    }

    /**
     * Bank Transfer Proof Upload (Manual Verification)
     * In a real system, you'd use a file interceptor for the proof image.
     */
    @Post('bank-transfer/proof')
    async submitBankTransferProof(@Req() req: any, @Body() body: { amount: number; proofUrl: string; reference: string }) {
        if (!Number.isFinite(body.amount) || body.amount <= 0 || body.amount > 5000) throw new BadRequestException('Invalid deposit amount');
        if (typeof body.proofUrl !== 'string' || !/^https:\/\//i.test(body.proofUrl) || body.proofUrl.length > 2048) throw new BadRequestException('A valid HTTPS proof URL is required');
        if (typeof body.reference !== 'string' || body.reference.trim().length < 3 || body.reference.length > 120) throw new BadRequestException('A valid bank reference is required');
        return await this.walletService.recordTransaction(
            req.user.userId,
            'deposit',
            body.amount,
            'bank-transfer',
            body.reference,
            'Manual Bank Transfer pending approval',
            { proofUrl: body.proofUrl },
            'pending'
        );
    }

    @Post('withdraw')
    async requestWithdrawal(@Req() req: any, @Body() body: { amount: number; method: string; details: any }) {
        if (!Number.isFinite(body.amount) || body.amount <= 0 || body.amount > 5000) throw new BadRequestException('Invalid withdrawal amount');
        if (!['bank-transfer', 'paypal', 'payoneer', 'skrill'].includes(body.method)) throw new BadRequestException('Unsupported withdrawal method');
        if (!body.details || typeof body.details !== 'object' || Array.isArray(body.details)) throw new BadRequestException('Withdrawal details are required');
        return await this.walletService.recordTransaction(
            req.user.userId,
            'withdraw',
            body.amount,
            body.method as any,
            '',
            `Withdrawal request via ${body.method}`,
            body.details,
            'pending'
        );
    }

    @Post('escrow/release')
    async manuallyReleaseEscrow(@Req() req: any, @Body() body: { orderId: string }) {
        await this.walletService.releaseEscrow(body.orderId, req.user.userId);
        return { success: true, message: 'Funds released to seller' };
    }
}
