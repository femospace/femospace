import {
  Body, Controller, Get, Post, Patch, Delete, Param, Query, Req, UnauthorizedException, UseGuards, ForbiddenException, NotFoundException, BadRequestException, ConflictException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Model, Connection, Types } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { randomBytes } from 'crypto';
import { AdminStaff, AdminStaffDocument } from './schemas/admin-staff.schema';
import { AdminMessage, AdminMessageDocument } from './schemas/admin-message.schema';
import { AdminTask, AdminTaskDocument } from './schemas/admin-task.schema';
import { SuperAdminGuard } from './super-admin.guard';
import * as argon2 from 'argon2';
import { User, UserDocument } from '../users/schemas/user.schema';
import { KYCProfile, KYCProfileDocument } from '../kyc/schemas/kyc-profile.schema';
import { KYCDocument, KYCDocumentDocument } from '../kyc/schemas/kyc-document.schema';
import { VerificationRequest, VerificationRequestDocument } from './schemas/verification-request.schema';
import { Notification, NotificationDocument } from '../notifications/schemas/notification.schema';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AuditService } from '../audit/audit.service';

@Controller('admin')
export class AdminController {
  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(KYCProfile.name) private readonly kycProfiles: Model<KYCProfileDocument>,
    @InjectModel(KYCDocument.name) private readonly kycDocuments: Model<KYCDocumentDocument>,
    @InjectModel(AdminStaff.name) private readonly staff: Model<AdminStaffDocument>,
    @InjectModel(AdminMessage.name) private readonly messages: Model<AdminMessageDocument>,
    @InjectModel(AdminTask.name) private readonly tasks: Model<AdminTaskDocument>,
    @InjectModel(VerificationRequest.name) private readonly verificationRequests: Model<any>,
    @InjectModel(Notification.name) private readonly notifications: Model<NotificationDocument>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    @InjectConnection() private readonly connection: Connection,
    private readonly audit: AuditService,
  ) {}

  private async sendVerificationEmail(
    to: string,
    title: string,
    message: string,
    actionUrl: string,
    userDetails: { name: string; femoId: string; femoMail: string; username: string },
  ) {
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      throw new BadRequestException('User does not have a valid email address for verification notices');
    }
    const apiKey = this.config.get<string>('RESEND_API_KEY');
    const from = this.config.get<string>('RESEND_FROM_EMAIL');
    if (!apiKey || !from) {
      throw new BadRequestException('Resend is not configured. Set RESEND_API_KEY and RESEND_FROM_EMAIL on Render.');
    }
    const safe = (value: string) => String(value || 'Not available').replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char] || char));
    const detailsText = 'Name: ' + userDetails.name + '\nFemo ID: ' + userDetails.femoId + '\nFemo Mail: ' + userDetails.femoMail + '\nUsername: @' + userDetails.username;
    const html = '<div style="margin:0;padding:32px 12px;background:#eef2f8;font-family:Arial,Helvetica,sans-serif;color:#172033">' +
      '<div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e4e9f2;border-radius:18px;overflow:hidden">' +
      '<div style="padding:42px 38px;background:linear-gradient(135deg,#142653,#294b91);color:#ffffff">' +
      '<div style="font-size:13px;letter-spacing:3px;color:#cbd8f5;text-transform:uppercase">Your digital identity starts here</div>' +
      '<h1 style="font-size:34px;line-height:1.2;margin:22px 0 12px;color:#ffffff">' + safe(title) + '</h1>' +
      '<p style="font-size:18px;line-height:1.5;margin:0;color:#e7edff">Please review and complete the requested verification for your FemoSpace account.</p></div>' +
      '<div style="padding:34px 38px 38px"><p style="font-size:17px;line-height:1.6;margin:0 0 20px">Hi <strong>' + safe(userDetails.name) + '</strong>,</p>' +
      '<p style="font-size:16px;line-height:1.8;color:#526071;margin:0 0 24px">' + safe(message) + '</p>' +
      '<div style="padding:24px;border:1px solid #e0e7f2;border-radius:16px;background:#f7f9fd;margin:0 0 26px">' +
      '<h2 style="font-size:23px;color:#142653;margin:0 0 18px">Your FemoSpace identity</h2>' +
      '<p style="font-size:16px;line-height:1.8;margin:0"><strong>Name:</strong> ' + safe(userDetails.name) + '<br>' +
      '<strong>Femo ID:</strong> <span style="font-size:20px;font-weight:bold;color:#2460b7">' + safe(userDetails.femoId) + '</span><br>' +
      '<strong>Femo Mail:</strong> ' + safe(userDetails.femoMail) + '<br>' +
      '<strong>Username:</strong> @' + safe(userDetails.username) + '</p></div>' +
      '<p style="text-align:center;margin:28px 0"><a href="' + safe(actionUrl) + '" style="display:inline-block;padding:15px 28px;background:#0877ad;color:#ffffff;text-decoration:none;font-weight:bold;border-radius:28px">Continue to FemoSpace</a></p>' +
      '<p style="font-size:13px;line-height:1.7;color:#7b8492;margin:22px 0 0">If you did not expect this request, sign in to your account and contact FemoSpace Support. Do not share verification codes with anyone.</p>' +
      '<div style="border-top:1px solid #e8edf4;margin-top:28px;padding-top:22px;font-size:14px;line-height:1.8;color:#5d6878">' +
      '<strong style="color:#172033">The FemoSpace Team</strong><br><strong>FemoSpace</strong> — a platform by SS Corporate Inc.<br><a href="https://femospace.space/" style="color:#2460b7;text-decoration:none">femospace.space</a></div></div></div></div>';
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from, to: [to], subject: 'Verification required: ' + title + ' - FemoSpace',
        text: title + '\n\nHi ' + userDetails.name + ',\n\n' + message + '\n\n' + detailsText + '\n\nContinue to FemoSpace: ' + actionUrl + '\n\nThe FemoSpace Team\nFemoSpace — a platform by SS Corporate Inc.\nhttps://femospace.space/',
        html,
      }),
    });
    if (!response.ok) {
      const detail = await response.text();
      throw new BadRequestException('Resend could not send the verification email: ' + detail.slice(0, 160));
    }
    const result: any = await response.json().catch(() => ({}));
    return { sent: true, id: result.id || null, to };
  }


  // Sends an account-change security notice to the user's current and previous email addresses.
  private async sendAccountChangeEmails(recipients: string[], subject: string, details: string, user: any) {
    const apiKey = this.config.get<string>('RESEND_API_KEY');
    const from = this.config.get<string>('RESEND_FROM_EMAIL');
    const uniqueRecipients = [...new Set(recipients.map((value) => String(value || '').trim().toLowerCase()).filter((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)))];
    if (!uniqueRecipients.length) return { sent: 0, failed: 0, reason: 'No valid recipient email' };
    if (!apiKey || !from) return { sent: 0, failed: uniqueRecipients.length, reason: 'Resend is not configured' };
    const escape = (value: string) => String(value ?? 'Not available').replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char] || char));
    const name = [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username || 'FemoSpace member';
    const rows = details.split('\n').filter(Boolean).map((line) => '<tr><td style="padding:12px;border-bottom:1px solid #e8edf4;color:#526071">' + escape(line) + '</td></tr>').join('');
    const html = '<div style="margin:0;padding:30px 12px;background:#eef2f8;font-family:Arial,Helvetica,sans-serif;color:#172033"><div style="max-width:640px;margin:auto;background:#fff;border:1px solid #e3e9f2;border-radius:20px;overflow:hidden"><div style="padding:34px;background:linear-gradient(135deg,#142653,#315da8);color:#fff"><div style="font-size:12px;letter-spacing:3px;color:#d6e2ff">FEMOSPACE ACCOUNT SECURITY</div><h1 style="font-size:28px;margin:16px 0 8px">Your account details were updated</h1><p style="margin:0;color:#e5edff;line-height:1.6">An authorized FemoSpace Team administrator updated information on your account.</p></div><div style="padding:30px"><p style="font-size:16px">Hello <strong>' + escape(name) + '</strong>,</p><p style="line-height:1.7;color:#526071">The following changes were made to your FemoSpace account:</p><table style="width:100%;border-collapse:collapse;background:#f7f9fd;border:1px solid #e7edf5">' + rows + '</table><div style="margin-top:22px;padding:18px;border-radius:14px;background:#fff7e8;color:#79551c;line-height:1.7"><strong>Did not expect this change?</strong><br>If you have any questions or believe this change was not authorized, please contact FemoSpace Support immediately.</div><div style="margin-top:26px;padding-top:20px;border-top:1px solid #e8edf4;color:#687386;line-height:1.8"><strong style="color:#172033">The FemoSpace Team</strong><br>FemoSpace — a platform by SS Corporate Inc.<br><a href="https://femospace.space/" style="color:#2460b7">femospace.space</a></div></div></div></div>';
    let sent = 0, failed = 0;
    for (const to of uniqueRecipients) {
      try {
        const response = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to: [to], subject, text: 'Hello ' + name + ',\n\nFemoSpace Team updated your account details:\n' + details + '\n\nIf you have any questions, please contact FemoSpace Support.\n\nThe FemoSpace Team\nhttps://femospace.space/', html }) });
        if (response.ok) sent++; else failed++;
      } catch (_) { failed++; }
    }
    return { sent, failed };
  }

  private async notifyManagedUserOfChanges(userId: string, before: any, after: any, fields: string[]) {
    const labels: Record<string, string> = {
      email: 'Email address', femoMail: 'Femo Mail', femoId: 'Femo ID',
      'phone.countryCode': 'Phone country code', 'phone.number': 'Phone number',
      'profile.firstName': 'First name', 'profile.lastName': 'Last name',
    };
    const read = (source: any, path: string) => path.split('.').reduce((value, key) => value?.[key], source);
    const tracked = ['email', 'femoMail', 'femoId', 'phone.countryCode', 'phone.number', 'profile.firstName', 'profile.lastName'];
    const changes = tracked.filter((path) => {
      const left = String(read(before, path) ?? '');
      const right = String(read(after, path) ?? '');
      return left !== right;
    });
    if (!changes.length) return { changed: false, emailDelivery: { sent: 0, failed: 0 } };
    const lines = changes.map((path) => labels[path] + ': "' + String(read(before, path) ?? 'Not set') + '" → "' + String(read(after, path) ?? 'Not set') + '"');
    const identityDetails = [
      'Name: ' + ([after.profile?.firstName, after.profile?.lastName].filter(Boolean).join(' ') || 'Not set'),
      'Femo ID: ' + String(after.femoId ?? 'Not set'),
      'Femo Mail: ' + String(after.femoMail || 'Not set'),
      'Email: ' + String(after.email || 'Not set'),
      'Phone: ' + ([after.phone?.countryCode, after.phone?.number].filter(Boolean).join(' ') || 'Not set'),
      'Username: @' + String(after.username || 'Not set'),
    ];
    const fullStatement = 'FemoSpace Team updated your account information.\n\nChanges made:\n' + lines.join('\n') + '\n\nYour current FemoSpace account details:\n' + identityDetails.join('\n') + '\n\nIf you have any questions or believe this change was not authorized, please contact FemoSpace Support.';
    try {
      await this.notifications.create({
        userId, type: 'admin_account_update', category: 'system',
        title: 'Your account details were updated',
        message: 'FemoSpace Team changed: ' + changes.map((path) => labels[path]).join(', ') + '. Tap to view the full statement.',
        details: fullStatement, priority: 'high', deliveryChannels: ['in-app'],
      });
    } catch (_) { /* Preserve the saved account update; email/audit delivery is reported separately. */ }
    const oldEmail = String(before.email || '').trim().toLowerCase();
    const newEmail = String(after.email || '').trim().toLowerCase();
    const recipients = oldEmail !== newEmail ? [oldEmail, newEmail] : [newEmail || oldEmail];
    const emailDelivery = await this.sendAccountChangeEmails(recipients, 'Important: Your FemoSpace account details changed', fullStatement, after);
    return { changed: true, changedFields: changes, emailDelivery };
  }

  private async nextServiceNumber(): Promise<string> {
    const counters = this.connection.collection('system_counters');
    const key = 'admin_service_number';
    await counters.updateOne({ _id: key } as any, { $setOnInsert: { value: 2468001760 } }, { upsert: true });
    const counter = await counters.findOneAndUpdate({ _id: key } as any, { $inc: { value: 240 } }, { returnDocument: 'after' });
    return String(counter?.value ?? 2468002000).padStart(12, '0');
  }

  @Post('auth/login')
  async login(@Body() body: { firstName?: string; lastName?: string; serviceNumber?: string; secretKey?: string }) {
    const firstName = this.config.get<string>('ADMIN_FIRST_NAME');
    const lastName = this.config.get<string>('ADMIN_LAST_NAME');
    const serviceNumber = this.config.get<string>('ADMIN_SERVICE_NUMBER');
    const secretHash = this.config.get<string>('ADMIN_SECRET_HASH');
    const isSuperIdentity = !!firstName && !!lastName && !!serviceNumber &&
      (body.firstName || '').trim().toLowerCase() === firstName.trim().toLowerCase() &&
      (body.lastName || '').trim().toLowerCase() === lastName.trim().toLowerCase() &&
      (body.serviceNumber || '').trim() === serviceNumber.trim();
    if (isSuperIdentity && secretHash && typeof body.secretKey === 'string' && await argon2.verify(secretHash, body.secretKey)) {
      const access_token = await this.jwt.signAsync({ sub:'femospace-super-admin', roles:['admin'], adminRole:'SUPER_ADMIN', firstName, lastName });
      return { access_token, user:{ id:'femospace-super-admin', firstName, lastName, role:'SUPER_ADMIN' } };
    }
    const employee = await this.staff.findOne({serviceNumber:(body.serviceNumber||'').trim(),status:'ACTIVE'}).exec();
    if (employee && employee.firstName.toLowerCase()===(body.firstName||'').trim().toLowerCase() &&
      employee.lastName.toLowerCase()===(body.lastName||'').trim().toLowerCase() &&
      typeof body.secretKey==='string' && await argon2.verify(employee.passwordHash,body.secretKey)) {
      employee.lastLoginAt=new Date(); await employee.save();
      const access_token=await this.jwt.signAsync({sub:String(employee._id),adminId:String(employee._id),roles:['admin'],adminRole:employee.role,department:employee.department||'',jobTitle:employee.jobTitle||'',firstName:employee.firstName,lastName:employee.lastName,email:employee.email});
      return {access_token,user:{id:String(employee._id),firstName:employee.firstName,lastName:employee.lastName,role:employee.role,department:employee.department||'',jobTitle:employee.jobTitle||''}};
    }
    throw new UnauthorizedException('Invalid admin credentials');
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
      const normalized = search.replace(/^@/, '').replace(/\s+/g, ' ').trim();
      const escapeRegex = (value: string) => value.split('').map((char) => '.*+?^$()|[]'.includes(char) || char === String.fromCharCode(92) ? String.fromCharCode(92) + char : char).join('');
      const regex = new RegExp(escapeRegex(normalized), 'i');

      // Search multi-word names as one combined first+last name. This prevents
      // unrelated users matching one word through username and another through surname.
      const alternatives: Record<string, any>[] = [
        { username: regex },
        { email: regex },
        { femoMail: regex },
        { 'profile.firstName': regex },
        { 'profile.lastName': regex },
        {
          $expr: {
            $regexMatch: {
              input: {
                $concat: [
                  { $ifNull: ['$profile.firstName', ''] },
                  ' ',
                  { $ifNull: ['$profile.lastName', ''] },
                ],
              },
              regex: escapeRegex(normalized),
              options: 'i',
            },
          },
        },
      ];

      const digits = normalized.replace(/[\s()+-]/g, '');
      if (/^\d+$/.test(digits)) {
        alternatives.push({ femoId: Number(digits) });
        alternatives.push({
          $expr: {
            $regexMatch: {
              input: {
                $concat: [
                  { $ifNull: ['$phone.countryCode', ''] },
                  { $ifNull: ['$phone.number', ''] },
                ],
              },
              regex: escapeRegex(digits),
            },
          },
        });
      }
      filter.$or = alternatives;
    }
    const [items, total] = await Promise.all([
      this.users.find(filter)
        .select([
          'femoId username email femoMail profile.firstName profile.lastName profile.avatarUrl',
          'profile.city profile.country profile.gender profile.birthday profile.bio profile.coverImage profile.skills profile.socials profile.fieldVisibility',
          'phone.countryCode phone.number phone.verified isPhoneVerified isEmailVerified',
          'roles status accountRestriction createdAt updatedAt lastSeenAt isVip vipExpiresAt isCreatorCertified',
          'isOnboardingCompleted termsAccepted privacyAccepted preferences.languageCode preferences.theme preferences.emailNotifications preferences.pushNotifications',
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
  @Patch('users/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async updateManagedUser(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid user ID');
    const current = await this.users.findById(id).select('_id email femoId femoMail username profile.firstName profile.lastName phone.countryCode phone.number').lean().exec();
    if (!current) throw new NotFoundException('User not found');

    const update: Record<string, any> = {};
    const copy = (source: any, key: string, target: string) => {
      if (source && Object.prototype.hasOwnProperty.call(source, key)) update[target] = source[key];
    };

    // Account identity and account-state fields. Immutable IDs and credentials are deliberately excluded.
    for (const key of ['email', 'username', 'femoMail', 'isEmailVerified', 'isPhoneVerified',
      'isVip', 'vipExpiresAt', 'isCreatorCertified', 'isOnboardingCompleted', 'termsAccepted', 'privacyAccepted']) {
      copy(body, key, key);
    }
    if (body.roles !== undefined) {
      if (!Array.isArray(body.roles) || body.roles.some((role: any) => !['user', 'creator', 'vip', 'moderator'].includes(String(role)))) {
        throw new BadRequestException('Roles may contain only user, creator, vip or moderator. Admin access cannot be granted here.');
      }
      update.roles = [...new Set(body.roles.map((role: string) => String(role)))];
    }

    const profileFields = ['firstName', 'lastName', 'avatarUrl', 'coverImage', 'bio', 'city', 'country',
      'gender', 'birthday', 'skills', 'socials', 'fieldVisibility'];
    for (const key of profileFields) copy(body.profile, key, 'profile.' + key);
    const phoneFields = ['countryCode', 'number', 'verified'];
    for (const key of phoneFields) copy(body.phone, key, 'phone.' + key);
    const preferenceFields = ['languageCode', 'theme', 'emailNotifications', 'pushNotifications'];
    for (const key of preferenceFields) copy(body.preferences, key, 'preferences.' + key);

    if (!Object.keys(update).length) throw new BadRequestException('No supported user fields were supplied');
    if (update.email !== undefined) {
      if (typeof update.email !== 'string') throw new BadRequestException('Enter a valid email address');
      update.email = update.email.trim().toLowerCase();
      // Correct whitespace-aware email validation (single escaped regex tokens).
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(update.email)) {
        throw new BadRequestException('Enter a valid email address');
      }
      // A changed email must be verified again; never carry verification from the old address.
      if (update.email !== String((current as any).email || '').trim().toLowerCase()) {
        update.isEmailVerified = false;
      }
    }
    // A changed phone number must be verified again.
    const nextCountryCode = update['phone.countryCode'] !== undefined ? String(update['phone.countryCode']).trim() : String((current as any).phone?.countryCode || '').trim();
    const nextPhoneNumber = update['phone.number'] !== undefined ? String(update['phone.number']).trim() : String((current as any).phone?.number || '').trim();
    const oldCountryCode = String((current as any).phone?.countryCode || '').trim();
    const oldPhoneNumber = String((current as any).phone?.number || '').trim();
    if (nextCountryCode !== oldCountryCode || nextPhoneNumber !== oldPhoneNumber) {
      update['phone.verified'] = false;
      update.isPhoneVerified = false;
    }
    if (update.username !== undefined) {
      if (typeof update.username !== 'string') throw new BadRequestException('Username must be text');
      update.username = update.username.trim().replace(/^@/, '').toLowerCase();
      if (!/^[a-z0-9_]{3,30}$/.test(update.username)) throw new BadRequestException('Username must be 3–30 characters and use letters, numbers or underscores');
    }
    if (update.femoMail !== undefined) {
      if (typeof update.femoMail !== 'string' || !update.femoMail.trim()) {
        throw new BadRequestException('FemoMail cannot be empty');
      }
      update.femoMail = update.femoMail.trim().toLowerCase();
    }
    if (update['profile.gender'] !== undefined && !['Male', 'Female', 'Non-binary', 'Other', 'Prefer not to say'].includes(update['profile.gender'])) {
      throw new BadRequestException('Invalid profile gender');
    }
    if (update['preferences.theme'] !== undefined && !['light', 'dark', 'auto'].includes(update['preferences.theme'])) {
      throw new BadRequestException('Theme must be light, dark or auto');
    }
    if (update['profile.birthday'] !== undefined) {
      if (update['profile.birthday'] === null || update['profile.birthday'] === '') delete update['profile.birthday'];
      else {
        const birthday = new Date(update['profile.birthday']);
        if (Number.isNaN(birthday.getTime())) throw new BadRequestException('Invalid birthday');
        update['profile.birthday'] = birthday;
      }
    }
    if (update.vipExpiresAt) {
      const expiry = new Date(update.vipExpiresAt);
      if (Number.isNaN(expiry.getTime())) throw new BadRequestException('Invalid VIP expiry date');
      update.vipExpiresAt = expiry;
    }
    if (update['profile.skills'] !== undefined && (!Array.isArray(update['profile.skills']) || update['profile.skills'].some((v: any) => typeof v !== 'string'))) {
      throw new BadRequestException('Skills must be a list of text values');
    }
    for (const key of ['profile.socials', 'profile.fieldVisibility']) {
      if (update[key] !== undefined && (!update[key] || typeof update[key] !== 'object' || Array.isArray(update[key]))) {
        throw new BadRequestException(key + ' must be an object');
      }
    }

    const uniquenessChecks: Record<string, any>[] = [];
    for (const key of ['email', 'username', 'femoMail']) {
      if (typeof update[key] === 'string') uniquenessChecks.push({ [key]: update[key].trim() });
    }
    if (uniquenessChecks.length) {
      const duplicate = await this.users.findOne({ _id: { $ne: id }, $or: uniquenessChecks }).select('_id').lean().exec();
      if (duplicate) throw new ConflictException('Email, username or FemoMail is already used by another account');
    }

    try {
      const updated = await this.users.findByIdAndUpdate(id, { $set: update }, { new: true, runValidators: true })
        .select('-passwordHash -security -passwordResetCodeHash -passwordResetExpiresAt -passwordResetVerifiedAt')
        .lean().exec();
      if (!updated) throw new NotFoundException('User not found');
      const adminId = String(req.user?.adminId || req.user?.sub || req.user?.userId || 'admin');
      await this.audit.log({
        userId: id,
        action: 'ADMIN_USER_PROFILE_UPDATED',
        category: 'USER_MANAGEMENT',
        metadata: { adminId, changedFields: Object.keys(update), changedAt: new Date().toISOString() },
        status: 'SUCCESS',
      });
      const changeNotice = await this.notifyManagedUserOfChanges(id, current, updated, Object.keys(update));
      return { source: 'mongodb', success: true, user: updated, changedFields: Object.keys(update), changeNotice };
    } catch (error: any) {
      if (error?.code === 11000) throw new ConflictException('A unique account field is already used by another user');
      throw error;
    }
  }


  @Patch('users/:id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async setManagedUserStatus(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid user ID');
    const user = await this.users.findById(id).select('_id femoId status').lean().exec();
    if (!user) throw new NotFoundException('User not found');
    const action = String(body.action || '').toUpperCase();
    const now = new Date();
    let status = 'active';
    let restriction: any = null;
    if (action === 'BANNED') {
      const days = Number(body.durationDays);
      if (!Number.isInteger(days) || days < 1 || days > 365) throw new BadRequestException('Ban duration must be between 1 and 365 days');
      status = 'banned';
      restriction = { type: 'BANNED', startedAt: now, expiresAt: new Date(now.getTime() + days * 86400000), durationDays: days, reason: String(body.reason || '').trim(), setBy: String(req.user?.adminId || req.user?.userId || 'admin') };
    } else if (action === 'SUSPENDED') {
      const years = Number(body.durationYears);
      if (!Number.isInteger(years) || years < 1 || years > 5) throw new BadRequestException('Suspension duration must be between 1 and 5 years');
      status = 'suspended';
      const expiresAt = new Date(now); expiresAt.setFullYear(expiresAt.getFullYear() + years);
      restriction = { type: 'SUSPENDED', startedAt: now, expiresAt, durationYears: years, reason: String(body.reason || '').trim(), setBy: String(req.user?.adminId || req.user?.userId || 'admin') };
    } else if (action === 'BLOCKED') {
      const minutes = Number(body.durationMinutes || 0);
      const days = Number(body.durationDays || 0);
      if (minutes) {
        if (!Number.isInteger(minutes) || minutes < 30 || minutes > 1440 || minutes % 30 !== 0) throw new BadRequestException('Block duration must be in 30-minute steps, up to 24 hours');
      } else if (!Number.isInteger(days) || days < 2 || days > 5) {
        throw new BadRequestException('After 24 hours, block duration must be 2 to 5 days');
      }
      const durationMs = minutes ? minutes * 60000 : days * 86400000;
      status = 'blocked';
      restriction = { type: 'BLOCKED', startedAt: now, expiresAt: new Date(now.getTime() + durationMs), durationMinutes: minutes || null, durationDays: days || (minutes === 1440 ? 1 : null), reason: String(body.reason || '').trim(), setBy: String(req.user?.adminId || req.user?.userId || 'admin') };
    } else if (action !== 'ACTIVE') {
      throw new BadRequestException('Action must be ACTIVE, BANNED, SUSPENDED or BLOCKED');
    }
    const updated = await this.users.findByIdAndUpdate(id, { $set: { status, accountRestriction: restriction } }, { new: true, runValidators: true })
      .select('femoId username email status accountRestriction').lean().exec();
    await this.audit.log({ userId: id, action: 'ADMIN_USER_STATUS_CHANGED', category: 'USER_MANAGEMENT',
      metadata: { adminId: String(req.user?.adminId || req.user?.userId || 'admin'), status, restriction, changedAt: now.toISOString() }, status: 'SUCCESS' });
    try {
      const title = action === 'ACTIVE' ? 'Account access restored' : action === 'BANNED' ? 'Temporary account ban' : action === 'SUSPENDED' ? 'Account suspended' : 'Temporary account block';
      const message = action === 'ACTIVE'
        ? 'Your FemoSpace account is active again.'
        : 'Your FemoSpace account status was changed to ' + status + '. ' +
          (restriction?.expiresAt ? 'Access is expected to be restored after ' + restriction.expiresAt.toISOString() + '. ' : '') +
          (restriction?.reason ? 'Reason: ' + restriction.reason : '');
      await this.notifications.create({ userId: id, type: 'account_status', category: 'system', title, message, priority: 'high', deliveryChannels: ['in-app'] });
    } catch (_) { /* Account status remains authoritative even if an in-app notice cannot be stored. */ }
    return { source: 'mongodb', success: true, user: updated };
  }

  @Patch('users/:id/femo-id')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async changeManagedUserFemoId(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid user ID');
    const femoId = Number(body.femoId);
    if (!Number.isSafeInteger(femoId) || femoId < 1) throw new BadRequestException('Femo ID must be a positive whole number');
    const current = await this.users.findById(id).select('_id femoId email femoMail username profile.firstName profile.lastName phone.countryCode phone.number').lean().exec();
    if (!current) throw new NotFoundException('User not found');
    const duplicate = await this.users.findOne({ femoId, _id: { $ne: id } }).select('_id').lean().exec();
    if (duplicate) throw new ConflictException('That Femo ID is already assigned to another user');
    const updated = await this.users.findByIdAndUpdate(id, { $set: { femoId } }, { new: true, runValidators: true })
      .select('femoId username email femoMail profile.firstName profile.lastName phone.countryCode phone.number').lean().exec();
    await this.audit.log({ userId: id, action: 'SUPER_ADMIN_FEMO_ID_CHANGED', category: 'USER_MANAGEMENT',
      metadata: { adminId: String(req.user?.userId || 'femospace-super-admin'), oldFemoId: current.femoId, newFemoId: femoId }, status: 'SUCCESS' });
    const changeNotice = await this.notifyManagedUserOfChanges(id, current, updated, ['femoId']);
    return { source: 'mongodb', success: true, user: updated, changeNotice };
  }

  @Delete('users/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async permanentlyDeleteManagedUser(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid user ID');
    if (body.confirm !== 'DELETE') throw new BadRequestException('Send confirm: DELETE to permanently remove this account');
    const user = await this.users.findById(id).select('_id femoId username email').lean().exec();
    if (!user) throw new NotFoundException('User not found');
    if (String(req.user?.userId || '') === id) throw new ForbiddenException('You cannot permanently delete your own account');
    await this.audit.log({ userId: id, action: 'ADMIN_USER_PERMANENTLY_DELETED', category: 'USER_MANAGEMENT',
      metadata: { adminId: String(req.user?.adminId || req.user?.userId || 'admin'), femoId: user.femoId, username: user.username, email: user.email }, status: 'SUCCESS' });
    await Promise.all([
      this.kycProfiles.deleteMany({ userId: id }).exec(),
      this.kycDocuments.deleteMany({ userId: id }).exec(),
      this.verificationRequests.deleteMany({ userId: id }).exec(),
      this.notifications.deleteMany({ userId: id }).exec(),
    ]);
    await this.users.deleteOne({ _id: id }).exec();
    return { source: 'mongodb', success: true, permanentlyDeleted: true, femoId: user.femoId };
  }

  @Get('personnel/next-credentials')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async nextPersonnelCredentials() {
    const counters = this.connection.collection('system_counters');
    const current: any = await counters.findOne({ _id: 'admin_service_number' } as any);
    const next = current?.value ? current.value + 240 : 2468002000;
    return { serviceNumber: String(next).padStart(12, '0') };
  }

  @Get('personnel')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async listPersonnel(){const items=await this.staff.find().select('-passwordHash').sort({createdAt:-1}).lean().exec();return {source:'mongodb',items,total:items.length};}

  @Post('personnel')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async createPersonnel(@Body() body:any){
    for(const key of ['firstName','lastName','email','role'])if(typeof body[key]!=='string'||!body[key].trim())throw new BadRequestException(key+' is required');
    if(!['MANAGER_1','MANAGER_2','CEO','ADMIN','MANAGER','A_PLUS_ACCOUNTANT','SUPPORT_AGENT','COMPLAINT_SPECIALIST','GENERAL_STAFF'].includes(body.role))throw new BadRequestException('Invalid role');
    const secretKey = randomBytes(32).toString('base64url');
    const serviceNumber = await this.nextServiceNumber();
    const details = { ...body, serviceNumber };
    delete details.secretKey;
    const created=await this.staff.create({...details,passwordHash:await argon2.hash(secretKey),status:'ACTIVE',hiredAt:body.hiredAt?new Date(body.hiredAt):new Date()});
    const out=created.toObject();delete (out as any).passwordHash;
    return { ...out, generatedCredentials: { serviceNumber, secretKey } };
  }

  @Patch('personnel/:id')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async updatePersonnel(@Param('id') id:string,@Body() body:any){
    const fields=['firstName','lastName','email','phone','role','status','department','jobTitle','address','dateOfBirth','gender','nationalId','emergencyContactName','emergencyContactPhone','education','experience','skills','notes','hiredAt'];
    const update:any={};for(const key of fields)if(body[key]!==undefined)update[key]=body[key];
    if(body.secretKey){if(body.secretKey.length<12)throw new BadRequestException('Password must contain at least 12 characters');update.passwordHash=await argon2.hash(body.secretKey);}
    const item=await this.staff.findByIdAndUpdate(id,{$set:update},{new:true,runValidators:true}).select('-passwordHash').lean().exec();
    if(!item)throw new NotFoundException('Personnel record not found');return item;
  }

  @Get('admin-list')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async adminList(){return {source:'mongodb',items:await this.staff.find().select('firstName lastName email serviceNumber role status lastLoginAt').sort({createdAt:-1}).lean().exec()};}

  @Get('messages')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async listAdminMessages(){return {source:'mongodb',items:await this.messages.find().sort({createdAt:-1}).limit(200).lean().exec()};}

  @Post('messages')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async sendAdminMessage(@Body() body:any){
    if(!body.subject?.trim()||!body.body?.trim())throw new BadRequestException('Subject and message are required');
    let recipientName='All active admins',recipientId=null;
    if(body.recipientId){const recipient=await this.staff.findById(body.recipientId).exec();if(!recipient)throw new NotFoundException('Admin recipient not found');recipientName=recipient.firstName+' '+recipient.lastName;recipientId=recipient._id;}
    return this.messages.create({recipientId,recipientName,subject:body.subject.trim(),body:body.body.trim(),senderName:'Super Admin',senderId:'femospace-super-admin'});
  }

  @Get('my-messages')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async myAdminMessages(@Req() req:any){
    if(req.user?.adminRole==='SUPER_ADMIN')return {source:'mongodb',items:await this.messages.find().sort({createdAt:-1}).limit(100).lean().exec()};
    const id=req.user?.adminId;
    if(!id)throw new ForbiddenException('Admin account required');
    return {source:'mongodb',items:await this.messages.find({$or:[{recipientId:id},{recipientId:null}]}).sort({createdAt:-1}).limit(100).lean().exec()};
  }

  @Patch('messages/:id/read')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async markAdminMessageRead(@Param('id') id:string,@Req() req:any){
    const filter:any={_id:id};
    if(req.user?.adminRole!=='SUPER_ADMIN')filter.$or=[{recipientId:req.user?.adminId},{recipientId:null}];
    const item=await this.messages.findOneAndUpdate(filter,{$set:{status:'READ'}},{new:true}).lean().exec();
    if(!item)throw new NotFoundException('Message not found');return item;
  }



  @Get('verifications')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async listVerifications() {
    const requests = await this.verificationRequests.find()
      .populate('userId', 'username email femoMail femoId phone isEmailVerified isPhoneVerified profile.firstName profile.lastName')
      .sort({ createdAt: -1 }).limit(500).lean().exec();
    const [kycProfiles, kycDocuments] = await Promise.all([
      this.kycProfiles.find().populate('userId', 'username email femoMail femoId phone profile.firstName profile.lastName').sort({ updatedAt: -1 }).limit(500).lean().exec(),
      this.kycDocuments.aggregate([
        { $group: { _id: '$userId', documents: { $push: { _id: '$_id', type: '$type', status: '$status', uploadedAt: '$uploadedAt', originalName: '$originalName', mimeType: '$mimeType' } } } }
      ]).exec(),
    ]);
    const docsByUser = new Map(kycDocuments.map((entry: any) => [String(entry._id), entry.documents]));
    return {
      source: 'mongodb',
      requests,
      kyc: kycProfiles.map((profile: any) => ({ ...profile, documents: docsByUser.get(String(profile.userId?._id || profile.userId)) || [] })),
      generatedAt: new Date().toISOString(),
    };
  }

  @Post('users/:id/verification-request')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async requestUserVerification(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    const verificationType = String(body?.verificationType || '').toUpperCase();
    if (!['EMAIL', 'PHONE', 'KYC'].includes(verificationType)) {
      throw new BadRequestException('verificationType must be EMAIL, PHONE or KYC');
    }
    const user = await this.users.findById(id).select('username email femoMail femoId phone isEmailVerified isPhoneVerified profile.firstName profile.lastName').exec();
    if (!user) throw new NotFoundException('User not found');
    if (verificationType === 'PHONE' && !user.phone?.number) {
      throw new BadRequestException('User has no phone number on record');
    }
    const adminId = String(req.user?.adminId || req.user?.userId || 'admin');
    const request: any = await this.verificationRequests.findOneAndUpdate(
      { userId: user._id, verificationType, status: 'PENDING' },
      { $set: { requestedBy: adminId, reason: String(body?.reason || '').trim() } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).exec();
    // A repeat request must reopen the actual verification state, not just create a notice.
    if (verificationType === 'EMAIL') {
      await this.users.updateOne({ _id: user._id }, { $set: { isEmailVerified: false } }).exec();
    } else if (verificationType === 'PHONE') {
      await this.users.updateOne(
        { _id: user._id },
        { $set: { isPhoneVerified: false, 'phone.verified': false } },
      ).exec();
    }
    if (verificationType === 'KYC') {
      await this.kycProfiles.findOneAndUpdate(
        { userId: user._id } as any,
        { $set: { status: 'PENDING' }, $setOnInsert: { level: 1, riskScore: 0 } } as any,
        { new: true, upsert: true, setDefaultsOnInsert: true } as any,
      ).exec();
    }
    const labels: Record<string, string> = { EMAIL: 'Email Verification', PHONE: 'Phone Verification', KYC: 'KYC Verification' };
    const emailMessage: Record<string, string> = {
      EMAIL: 'The FemoSpace team has requested you to verify the email address registered to your account. Sign in and complete the email verification using the code sent to your email.',
      PHONE: 'The FemoSpace team has requested you to verify the phone number registered to your account. Sign in and complete phone verification using the code sent to your phone.',
      KYC: 'The FemoSpace team has requested identity (KYC) verification for your account. Sign in to FemoSpace and submit the requested identity information and documents.',
    };
    const emailDelivery = await this.sendVerificationEmail(
      user.email,
      labels[verificationType],
      emailMessage[verificationType],
      verificationType === 'KYC' ? 'https://femospace.space/monetization/kyc' : `https://femospace.space/verify/contact?type=${verificationType.toLowerCase()}`,
      { name: [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username, femoId: String(user.femoId ?? 'Not assigned'), femoMail: user.femoMail || 'Not assigned', username: user.username },
    );
    await this.notifications.create({
      userId: String(user._id),
      type: `${verificationType.toLowerCase()}_verification_requested`,
      category: 'system',
      title: `${labels[verificationType]} Requested`,
      message: 'Please open this notification and complete the requested verification.',
      entityType: 'verification',
      entityId: String(request._id),
      priority: 'high',
      deliveryChannels: ['in-app'],
      isRead: false,
    });
    return { source: 'mongodb', request, notificationCreated: true, emailDelivery };
  }


  @Post('users/:id/kyc/additional-documents')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async requestAdditionalKycDocuments(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    const allowed = ['TAX_FORM', 'BANK_STATEMENT', 'UTILITY_BILL'];
    const requested = Array.isArray(body?.documentTypes)
      ? [...new Set(body.documentTypes.map((value: any) => String(value).toUpperCase()).filter((value: string) => allowed.includes(value)))]
      : [];
    if (!requested.length) throw new BadRequestException('Choose at least one supported additional document');
    const reason = String(body?.reason || '').trim();
    if (!reason) throw new BadRequestException('A reason is required when requesting additional documents');
    const user = await this.users.findById(id).select('username email femoMail femoId profile.firstName profile.lastName').exec();
    if (!user) throw new NotFoundException('User not found');
    const adminId = String(req.user?.adminId || req.user?.sub || 'admin');
    const request: any = await this.verificationRequests.findOneAndUpdate(
      { userId: user._id, verificationType: 'KYC', status: 'PENDING' },
      { $set: { requestedBy: adminId, reason, requestedDocuments: requested } },
      { new: true, upsert: true, setDefaultsOnInsert: true } as any,
    ).exec();
    await this.kycProfiles.findOneAndUpdate(
      { userId: user._id } as any,
      { $set: { status: 'ADDITIONAL_DOCUMENTS_REQUESTED' } } as any,
      { new: true } as any,
    ).exec();
    const emailDelivery = await this.sendVerificationEmail(
      user.email,
      'Additional KYC Documents Required',
      'The FemoSpace team needs additional documents to complete your identity verification: ' + requested.join(', ') + '. Reason: ' + reason + '. Please sign in and upload the requested documents.',
      'https://femospace.space/monetization/kyc',
      { name: [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username, femoId: String(user.femoId ?? 'Not assigned'), femoMail: user.femoMail || 'Not assigned', username: user.username },
    );
    await this.notifications.create({
      userId: String(user._id),
      type: 'additional_document_required',
      category: 'system',
      title: 'Additional KYC Documents Required',
      message: 'Please submit: ' + requested.join(', ') + '. Reason: ' + reason,
      entityType: 'verification',
      entityId: String(request._id),
      priority: 'high',
      deliveryChannels: ['in-app'],
      isRead: false,
    });
    await this.audit.log({ userId: String(user._id), action: 'KYC_ADDITIONAL_DOCUMENTS_REQUESTED', category: 'VERIFICATION', metadata: { adminId, documentTypes: requested, reason }, status: 'SUCCESS' });
    return { source: 'mongodb', request, notificationCreated: true, emailDelivery };
  }

  private isTaskApprover(req: any): boolean {
    return ['SUPER_ADMIN','MANAGER','MANAGER_1','MANAGER_2','CEO','A_PLUS_ACCOUNTANT'].includes(req.user?.adminRole);
  }

  @Get('tasks')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async listTasks(@Req() req: any) {
    const id = String(req.user?.adminId || req.user?.sub || '');
    const role = String(req.user?.adminRole || '');
    const isAPlus = ['SUPER_ADMIN','MANAGER','MANAGER_1','MANAGER_2','CEO','A_PLUS_ACCOUNTANT'].includes(role);
    const filter = isAPlus ? {} : { $or: [{ $and: [{ status: 'OPEN' }, { assignToGroup: { $ne: 'A_PLUS' } }] }, { assigneeId: id }] };
    const items = await this.tasks.find(filter).sort({ createdAt: -1 }).lean().exec();
    return { source: 'mongodb', items, total: items.length };
  }

  @Post('tasks')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async createTask(@Req() req: any, @Body() body: any) {
    if (!this.isTaskApprover(req)) throw new ForbiddenException('Only Super Admin and A+ staff can create tasks');
    if (!body.title?.trim() || !body.description?.trim()) throw new BadRequestException('Task title and description are required');
    const id = String(req.user?.adminId || req.user?.sub || '');
    const name = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'Admin';
    const isSuperAdmin = req.user?.adminRole === 'SUPER_ADMIN';
    const assignToGroup = isSuperAdmin && body.assignToGroup === 'A_PLUS' ? 'A_PLUS' : 'ALL';
    return this.tasks.create({ title: body.title.trim(), description: body.description.trim(), createdById: id, createdByName: name, assignToGroup, approvalMode: isSuperAdmin && assignToGroup === 'A_PLUS' ? 'SUPER_ADMIN_ONLY' : 'A_PLUS_ALLOWED', status: 'OPEN' });
  }

  @Patch('tasks/:id/claim')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async claimTask(@Param('id') id: string, @Req() req: any) {
    const staffId = String(req.user?.adminId || req.user?.sub || '');
    const name = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'Staff';
    const role = String(req.user?.adminRole || '');
    const isAPlus = ['SUPER_ADMIN','MANAGER','MANAGER_1','MANAGER_2','CEO','A_PLUS_ACCOUNTANT'].includes(role);
    const eligibility: any = { _id: id, status: 'OPEN' };
    if (!isAPlus) eligibility.assignToGroup = { $ne: 'A_PLUS' };
    const item = await this.tasks.findOneAndUpdate(eligibility, { $set: { status: 'IN_PROGRESS', assigneeId: staffId, assigneeName: name } }, { new: true }).lean().exec();
    if (!item) throw new BadRequestException('This task is no longer available to claim');
    return item;
  }

  @Patch('tasks/:id/submit')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async submitTask(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    const staffId = String(req.user?.adminId || req.user?.sub || '');
    if (typeof body.submission !== 'string' || !body.submission.trim()) throw new BadRequestException('Please add your task result before submitting');
    const item = await this.tasks.findOneAndUpdate({ _id: id, assigneeId: staffId, status: 'IN_PROGRESS' }, { $set: { status: 'SUBMITTED', submission: body.submission.trim(), submittedAt: new Date() } }, { new: true }).lean().exec();
    if (!item) throw new ForbiddenException('Only the staff member who claimed this task can submit it');
    return item;
  }

  @Patch('tasks/:id/review')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async reviewTask(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!this.isTaskApprover(req)) throw new ForbiddenException('Only Super Admin and A+ staff can approve or reject tasks');
    if (!['APPROVED','REJECTED'].includes(body.decision)) throw new BadRequestException('Decision must be APPROVED or REJECTED');
    const existing = await this.tasks.findOne({ _id: id, status: 'SUBMITTED' }).select('approvalMode').lean().exec();
    if (!existing) throw new BadRequestException('Only submitted tasks can be reviewed');
    if (existing.approvalMode === 'SUPER_ADMIN_ONLY' && req.user?.adminRole !== 'SUPER_ADMIN') {
      throw new ForbiddenException('This task was assigned by Super Admin and can only be approved by Super Admin');
    }
    const reviewerId = String(req.user?.adminId || req.user?.sub || '');
    const reviewerName = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'Approver';
    const reviewFilter: any = { _id: id, status: 'SUBMITTED' };
    if (existing.approvalMode === 'SUPER_ADMIN_ONLY') reviewFilter.approvalMode = 'SUPER_ADMIN_ONLY';
    const item = await this.tasks.findOneAndUpdate(reviewFilter, { $set: { status: body.decision, reviewNote: String(body.reviewNote || '').trim(), reviewedById: reviewerId, reviewedByName: reviewerName, reviewedAt: new Date() } }, { new: true }).lean().exec();
    if (!item) throw new BadRequestException('Only submitted tasks can be reviewed');
    return item;
  }

}
