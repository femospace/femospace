import { Controller, Post, Get, Body, UseGuards, Req, Param, BadRequestException, Query } from '@nestjs/common';
import { VipService } from './vip.service';
import { BuyVipDto } from './dto/buy-vip.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';

@Controller('vip')
@UseGuards(JwtAuthGuard)
export class VipController {
    constructor(private readonly vipService: VipService) { }

    @Get('pricing')
    async getPricing(@Req() req: any) {
        const ids = typeof req.query.accountIds === 'string' ? req.query.accountIds.split(',').filter(Boolean) : ['profile'];
        const pricing = await this.vipService.getVipPricing(req.user.userId, ids);
        return {
            success: true,
            data: pricing,
        };
    }

    @Post('checkout/stripe')
    async createStripeCheckout(@Req() req: any, @Body() body: { durationMonths: number; accountIds?: string[] }) {
        return { success: true, data: await this.vipService.createStripeCheckout(req.user.userId, Number(body.durationMonths), body.accountIds || ['profile']) };
    }

    @Post('buy')
    async buyVip(@Req() req: any, @Body() buyVipDto: BuyVipDto & { accountIds?: string[] }) {
        if (buyVipDto.paymentMethod === 'stripe') throw new BadRequestException('Use secure Stripe checkout');
        const proofFileUrl = String(buyVipDto.proofFileUrl || '').trim();
        const legacyProofUrl = String(buyVipDto.proofUrl || '').trim();
        const paymentUrl = String(buyVipDto.paymentUrl || (legacyProofUrl && legacyProofUrl !== proofFileUrl && !legacyProofUrl.includes('/upload/payment-proof/') ? legacyProofUrl : '')).trim();
        if ((!paymentUrl || !/^https:\/\//i.test(paymentUrl)) && (!proofFileUrl || !/^https:\/\//i.test(proofFileUrl))) throw new BadRequestException('Enter a secure payment URL or upload a receipt file.');
        buyVipDto.paymentUrl = paymentUrl;
        buyVipDto.proofFileUrl = proofFileUrl;
        buyVipDto.proofUrl = paymentUrl || proofFileUrl;
        const purchase = await this.vipService.buyVip(req.user.userId, buyVipDto);
        return { success: true, message: 'Payment submitted; awaiting admin confirmation.', data: purchase };
    }

    @Get('status')
    async getStatus(@Req() req: any) {
        const userId = req.user.userId;
        const status = await this.vipService.getVipStatus(userId);
        return {
            success: true,
            data: status,
        };
    }

    @Get('admin/reviews')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async getAdminReviews(@Query('status') status = 'pending', @Query('q') q = '') {
        return { success: true, data: await this.vipService.getAdminReviews(status, q), source: 'mongodb' };
    }

    @Get('admin/pending')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async getPending() { return { success: true, data: await this.vipService.getPendingPurchases() }; }

    @Post('admin/:id/approve')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async approve(@Req() req: any, @Param('id') id: string) { return { success: true, data: await this.vipService.reviewPurchase(id, true, req.user.userId, { firstName: req.user.firstName, lastName: req.user.lastName, jobTitle: req.user.jobTitle, adminRole: req.user.adminRole }) }; }

    @Post('admin/:id/reject')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async reject(@Req() req: any, @Param('id') id: string, @Body() body: { reason?: string }) { return { success: true, data: await this.vipService.reviewPurchase(id, false, req.user.userId, { firstName: req.user.firstName, lastName: req.user.lastName, jobTitle: req.user.jobTitle, adminRole: req.user.adminRole }, body.reason) }; }

    @Get('history')
    async getHistory(@Req() req: any) {
        const userId = req.user.userId;
        const history = await this.vipService.getVipPurchaseHistory(userId);
        return {
            success: true,
            data: history,
        };
    }
}
