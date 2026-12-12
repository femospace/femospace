import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { VerificationService } from './verification.service';

@Controller('verification')
@UseGuards(JwtAuthGuard)
export class VerificationController {
  constructor(private readonly verification: VerificationService) {}

  @Get('status')
  getStatus(@Req() req: any) {
    return this.verification.getStatus(req.user.userId);
  }

  @Post('email/send')
  sendEmail(@Req() req: any) {
    return this.verification.sendEmailCode(req.user.userId);
  }

  @Post('email/verify')
  verifyEmail(@Req() req: any, @Body() body: { code: string }) {
    return this.verification.verifyCode(req.user.userId, 'EMAIL', body?.code);
  }

  @Post('phone/send')
  sendPhone(@Req() req: any) {
    return this.verification.sendPhoneCode(req.user.userId);
  }

  @Post('phone/verify')
  verifyPhone(@Req() req: any, @Body() body: { code: string }) {
    return this.verification.verifyCode(req.user.userId, 'PHONE', body?.code);
  }
}
