import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { User, UserDocument } from '../users/schemas/user.schema';
import { ContactSupportService } from './contact-support.service';

@Controller('contact-support')
export class ContactSupportController {
  constructor(private readonly support: ContactSupportService, @InjectModel(User.name) private readonly users: Model<UserDocument>) {}

  @Post()
  async submit(@Body() body: any, @Req() req: any) {
    let user: any = null;
    const header = String(req.headers?.authorization || '');
    if (header.startsWith('Bearer ')) {
      try {
        const jwt = await import('@nestjs/jwt');
        const config = await import('@nestjs/config');
        void jwt; void config;
      } catch { /* Guest submission remains available. */ }
    }
    // User identity is resolved only by the authenticated companion endpoint.
    return this.support.submit(body, user);
  }

  @UseGuards(JwtAuthGuard)
  @Post('authenticated')
  async submitAuthenticated(@Body() body: any, @Req() req: any) {
    const userId = String(req.user?.userId || req.user?.id || req.user?.sub || '');
    const user = await this.users.findById(userId).select('email femoId femoMail username profile.firstName profile.lastName').lean().exec();
    if (!user) return this.support.submit(body, null);
    return this.support.submit(body, user);
  }

  @UseGuards(JwtAuthGuard)
  @Get('admin/requests')
  async list(@Req() req: any, @Query('status') status?: string) {
    this.assertAdmin(req); return this.support.list(status);
  }

  @UseGuards(JwtAuthGuard)
  @Get('admin/requests/:id')
  async get(@Req() req: any, @Param('id') id: string) {
    this.assertAdmin(req); return this.support.get(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('admin/requests/:id/accept')
  async accept(@Req() req: any, @Param('id') id: string) {
    this.assertAdmin(req); return this.support.accept(id, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Post('admin/requests/:id/replies')
  async reply(@Req() req: any, @Param('id') id: string, @Body() body: { message: string }) {
    this.assertAdmin(req); return this.support.reply(id, body?.message, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Put('admin/requests/:id/status')
  async status(@Req() req: any, @Param('id') id: string, @Body() body: { status: string }) {
    this.assertAdmin(req); return this.support.setStatus(id, body?.status);
  }

  private assertAdmin(req: any) {
    const roles = [req.user?.adminRole, req.user?.role, ...(Array.isArray(req.user?.roles) ? req.user.roles : [])].map((x: any) => String(x || '').toUpperCase().replace(/ /g,'_'));
    if (!roles.some((x: string) => ['SUPER_ADMIN','ADMIN','MANAGER','MANAGER_1','MANAGER_2','CEO','SUPPORT_AGENT'].includes(x))) {
      const id = String(req.user?.userId || req.user?.id || req.user?.sub || '');
      if (!req.user?.isAdmin && !req.user?.isStaff && !['femospace-super-admin'].includes(id)) throw new Error('Administrator access required');
    }
  }
}
