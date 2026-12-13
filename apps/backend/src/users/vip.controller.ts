import { Controller, Post, Get, Body, UseGuards, Req, Param, BadRequestException } from '@nestjs/common';
import { VipService } from './vip.service';
import { BuyVipDto } from './dto/buy-vip.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

@Controller('vip')
@UseGuards(JwtAuthGuard)
export class VipController {
    constructor(private readonly vipService: VipService) { }

    @Get('pricing')
    async getPricing() {
        const pricing = await this.vipService.getVipPricing();
        return {
            success: true,
            data: pricing,
        };
    }

    @Post('checkout/stripe')
    async createStripeCheckout(@Req() req: any, @Body() body: { durationMonths: number }) {
        return { success: true, data: await this.vipService.createStripeCheckout(req.user.userId, Number(body.durationMonths)) };
    }

    @Post('buy')
    async buyVip(@Req() req: any, @Body() buyVipDto: BuyVipDto) {
        if (buyVipDto.paymentMethod === 'stripe') throw new BadRequestException('Use secure Stripe checkout');
        if (!buyVipDto.proofUrl || !/^https:\/\//i.test(buyVipDto.proofUrl)) throw new BadRequestException('Payment proof URL is required');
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

    @Get('admin/pending')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async getPending() { return { success: true, data: await this.vipService.getPendingPurchases() }; }

    @Post('admin/:id/approve')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async approve(@Req() req: any, @Param('id') id: string) { return { success: true, data: await this.vipService.reviewPurchase(id, true, req.user.userId) }; }

    @Post('admin/:id/reject')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async reject(@Req() req: any, @Param('id') id: string, @Body() body: { reason?: string }) { return { success: true, data: await this.vipService.reviewPurchase(id, false, req.user.userId, body.reason) }; }

    @Get('admin/pending')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async getPending() { return { success: true, data: await this.vipService.getPendingPurchases() }; }

    @Post('admin/:id/approve')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async approve(@Req() req: any, @Param('id') id: string) { return { success: true, data: await this.vipService.reviewPurchase(id, true, req.user.userId) }; }

    @Post('admin/:id/reject')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async reject(@Req() req: any, @Param('id') id: string, @Body() body: { reason?: string }) { return { success: true, data: await this.vipService.reviewPurchase(id, false, req.user.userId, body.reason) }; }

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
