import {
  Body, Controller, Get, Post, Query, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import * as argon2 from 'argon2';
import { User, UserDocument } from '../users/schemas/user.schema';
import { KYCProfile, KYCProfileDocument } from '../kyc/schemas/kyc-profile.schema';
import { KYCDocument, KYCDocumentDocument } from '../kyc/schemas/kyc-document.schema';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';

@Controller('admin')
export class AdminController {
  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(KYCProfile.name) private readonly kycProfiles: Model<KYCProfileDocument>,
    @InjectModel(KYCDocument.name) private readonly kycDocuments: Model<KYCDocumentDocument>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  @Post('auth/login')
  async login(@Body() body: { firstName?: string; lastName?: string; serviceNumber?: string; secretKey?: string }) {
    const firstName = this.config.get<string>('ADMIN_FIRST_NAME');
    const lastName = this.config.get<string>('ADMIN_LAST_NAME');
    const serviceNumber = this.config.get<string>('ADMIN_SERVICE_NUMBER');
    const secretHash = this.config.get<string>('ADMIN_SECRET_HASH');
    if (!firstName || !lastName || !serviceNumber || !secretHash) {
      throw new UnauthorizedException('Admin authentication is not configured on the server');
    }
    const validIdentity =
      (body.firstName || '').trim().toLowerCase() === firstName.trim().toLowerCase() &&
      (body.lastName || '').trim().toLowerCase() === lastName.trim().toLowerCase() &&
      (body.serviceNumber || '').trim() === serviceNumber.trim();
    const validSecret = typeof body.secretKey === 'string' && await argon2.verify(secretHash, body.secretKey);
    if (!validIdentity || !validSecret) throw new UnauthorizedException('Invalid admin credentials');

    const access_token = await this.jwt.signAsync({
      sub: 'femospace-super-admin',
      roles: ['admin'],
      adminRole: 'SUPER_ADMIN',
      firstName,
      lastName,
    });
    return {
      access_token,
      user: { id: 'femospace-super-admin', firstName, lastName, role: 'SUPER_ADMIN' },
    };
  }

  @Get('dashboard')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async dashboard() {
    const [totalUsers, activeUsers, suspendedUsers, verifiedEmails, creators, newUsersToday] = await Promise.all([
      this.users.countDocuments({}).exec(),
      this.users.countDocuments({ status: 'active' }).exec(),
      this.users.countDocuments({ status: 'suspended' }).exec(),
      this.users.countDocuments({ isEmailVerified: true }).exec(),
      this.users.countDocuments({ roles: 'creator' }).exec(),
      this.users.countDocuments({ createdAt: { $gte: new Date(new Date().setHours(0, 0, 0, 0)) } }).exec(),
    ]);
    return {
      source: 'mongodb',
      generatedAt: new Date().toISOString(),
      users: { total: totalUsers, active: activeUsers, suspended: suspendedUsers, emailVerified: verifiedEmails, creators, newToday: newUsersToday },
    };
  }

  @Get('users')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async listUsers(
    @Query('q') q = '',
    @Query('page') pageValue = '1',
    @Query('limit') limitValue = '25',
  ) {
    const page = Math.max(1, Number.parseInt(pageValue, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(limitValue, 10) || 25));
    const search = q.trim();
    const filter: Record<string, any> = {};
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      filter.$or = [
        { username: regex }, { email: regex }, { femoMail: regex },
        { 'phone.number': regex }, { femoId: Number.isNaN(Number(search)) ? -1 : Number(search) },
      ];
    }

    const [items, total] = await Promise.all([
      this.users.find(filter)
        .select([
          'femoId username email femoMail profile.firstName profile.lastName profile.avatarUrl',
          'profile.city profile.country profile.gender profile.birthday profile.bio',
          'phone.countryCode phone.number phone.verified isPhoneVerified isEmailVerified',
          'roles status createdAt updatedAt lastSeenAt isVip vipExpiresAt isCreatorCertified',
          'isOnboardingCompleted termsAccepted privacyAccepted',
        ].join(' '))
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.users.countDocuments(filter).exec(),
    ]);

    const userIds = items.map((user: any) => user._id);
    const [kycProfiles, documentCounts] = userIds.length
      ? await Promise.all([
          this.kycProfiles.find({ userId: { $in: userIds } })
            .select('userId status level approvedAt createdAt updatedAt submissionCount')
            .lean().exec(),
          this.kycDocuments.aggregate([
            { $match: { userId: { $in: userIds } } },
            { $group: { _id: '$userId', count: { $sum: 1 } } },
          ]).exec(),
        ])
      : [[], []];

    const kycByUser = new Map(kycProfiles.map((profile: any) => [String(profile.userId), profile]));
    const docsByUser = new Map(documentCounts.map((entry: any) => [String(entry._id), entry.count]));
    const enrichedItems = items.map((user: any) => {
      const kyc: any = kycByUser.get(String(user._id));
      return {
        ...user,
        kyc: {
          status: kyc?.status || 'NOT_STARTED',
          level: kyc?.level ?? null,
          approvedAt: kyc?.approvedAt || null,
          recordedSubmissions: kyc?.submissionCount ?? null,
          documentCount: docsByUser.get(String(user._id)) || 0,
        },
      };
    });

    return { source: 'mongodb', items: enrichedItems, total, page, limit, pages: Math.ceil(total / limit) };
  }
}
