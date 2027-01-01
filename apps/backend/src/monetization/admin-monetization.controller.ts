import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { MonetizationService } from './monetization.service';

@Controller('admin/monetization')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class AdminMonetizationController {
    constructor(private readonly monetization: MonetizationService) {}

    @Get('overview')
    overview() {
        return this.monetization.getAdminMonetizationOverview();
    }

    @Get('payouts')
    payouts(@Query('status') status = 'pending') {
        return this.monetization.getAdminPayouts(status);
    }

    @Post('payouts/:id/review')
    review(@Req() req: any, @Param('id') id: string, @Body() body: { action: string; reason?: string }) {
        return this.monetization.reviewPayout(id, String(body?.action || ''), String(body?.reason || ''), req.user);
    }
}
