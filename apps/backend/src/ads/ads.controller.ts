import { Body, Controller, Get, Post, Param, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AdsService } from './ads.service';

@Controller('ads')
@UseGuards(JwtAuthGuard)
export class AdsController {
  constructor(private readonly ads:AdsService) {}
  private userId(req:any) { return String(req.user?.sub||req.user?.id||req.user?.userId||''); }
  @Post('campaigns') submit(@Req() req:any,@Body() body:any) { return this.ads.submit(this.userId(req),body); }
  @Get('campaigns/mine') mine(@Req() req:any) { return this.ads.mine(this.userId(req)); }
}

@Controller('admin/ads')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('admin')
export class AdminAdsController {
  constructor(private readonly ads:AdsService) {}
  @Get('campaigns') adminList(@Query('status') status?:string) { return this.ads.listAdmin(status); }
  @Post('campaigns/:id/review') review(@Req() req:any,@Param('id') id:string,@Body() body:any) { return this.ads.review(id,String(body?.action||''),String(body?.reason||''),req.user); }
}
