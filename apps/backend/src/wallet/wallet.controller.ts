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
    async submitBankTransferProof(@Req() req: any, @Body() body: { amount: number; proofUrl?: string; paymentUrl?: string; proofFileUrl?: string; reference: string }) {
        if (!Number.isFinite(body.amount) || body.amount <= 0 || body.amount > 5000) throw new BadRequestException('Invalid deposit amount');
        const proofFileUrl = String(body.proofFileUrl || '').trim();
        const legacyProofUrl = String(body.proofUrl || '').trim();
        const paymentUrl = String(body.paymentUrl || (legacyProofUrl && legacyProofUrl !== proofFileUrl && !legacyProofUrl.includes('/upload/payment-proof/') ? legacyProofUrl : '')).trim();
        if ((!paymentUrl || !/^https:\/\//i.test(paymentUrl) || paymentUrl.length > 2048) && (!proofFileUrl || !/^https:\/\//i.test(proofFileUrl) || proofFileUrl.length > 2048)) throw new BadRequestException('Enter a secure payment URL or upload a receipt file.');
        if (typeof body.reference !== 'string' || body.reference.trim().length < 3 || body.reference.length > 120) throw new BadRequestException('A valid bank reference is required');
        return await this.walletService.recordTransaction(
            req.user.userId,
            'deposit',
            body.amount,
            'bank-transfer',
            body.reference,
            'Manual Bank Transfer pending approval',
            { proofUrl: paymentUrl || proofFileUrl, paymentUrl: paymentUrl || undefined, proofFileUrl: proofFileUrl || undefined },
            'pending'
        );
    }

    @Post('transfer')
    async transfer(@Req() req: any, @Body() body: { recipientFemoId: number; amount: number; note?: string }) {
        return await this.walletService.transferByFemoId(req.user.userId, Number(body.recipientFemoId), Number(body.amount), body.note);
    }

    @Post('withdraw')
    async requestWithdrawal(@Req() req: any, @Body() body: { amount: number; method: string; details: any }) {
        return await this.walletService.requestWithdrawal(req.user.userId, body.amount, body.method as any, body.details);
    }

    @Post('transfer/respond')
    async respondToTransfer(@Req() req: any, @Body() body: { referenceId: string; accept: boolean }) {
        if (typeof body.accept !== 'boolean') throw new BadRequestException('Choose whether to accept or decline this transfer');
        return await this.walletService.respondToTransfer(req.user.userId, String(body.referenceId || ''), body.accept);
    }

    @Post('escrow/release')
    async manuallyReleaseEscrow(@Req() req: any, @Body() body: { orderId: string }) {
        await this.walletService.releaseEscrow(body.orderId, req.user.userId);
        return { success: true, message: 'Funds released to seller' };
    }
}
