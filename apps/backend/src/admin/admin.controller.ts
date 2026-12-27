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
import { StaffCertificate, StaffCertificateDocument } from './schemas/staff-certificate.schema';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AuditService } from '../audit/audit.service';

const PERSONNEL_SERVICE_CATEGORIES = [
  'Administration', 'Engineering & Development', 'Product & Design',
  'Customer Support', 'Trust & Safety', 'Content & Community', 'Marketing',
  'Finance & Accounting', 'Human Resources', 'Legal & Compliance',
  'KYC & Verification', 'Security', 'Operations', 'Quality Assurance',
  'Data & Analytics', 'Creator Partnerships', 'Sales & Business Development',
  'Cleaning & Janitorial Services',
  'Internal Tea & Hospitality Services',
] as const;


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
    @InjectModel(StaffCertificate.name) private readonly staffCertificates: Model<StaffCertificateDocument>,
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


  // Preserve the existing email alert for core account identity changes only.
  private async sendAccountChangeEmails(recipients: string[], details: string, user: any) {
    const apiKey = this.config.get<string>('RESEND_API_KEY');
    const from = this.config.get<string>('RESEND_FROM_EMAIL');
    const unique = [...new Set(recipients.map((v) => String(v || '').trim().toLowerCase()).filter((v) => /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(v)))];
    if (!apiKey || !from || !unique.length) return { sent: 0, failed: unique.length };
    const safe = (v: string) => String(v ?? 'Not set').replace(/[&<>"]/g, (ch) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch] || ch));
    const name = [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username || 'FemoSpace member';
    const html = '<div style="font-family:Arial;background:#eef2f8;padding:28px;color:#172033"><div style="max-width:640px;margin:auto;background:#fff;border-radius:18px;overflow:hidden"><header style="padding:30px;background:#19366c;color:white"><h1>FemoSpace account security update</h1><p>Your account identity details were changed by the FemoSpace Team.</p></header><main style="padding:30px"><p>Hello <b>' + safe(name) + '</b>,</p><pre style="white-space:pre-wrap;background:#f5f7fb;padding:18px;border-radius:12px">' + safe(details) + '</pre><p>If you have any questions, please contact FemoSpace Support.</p><b>The FemoSpace Team</b><br><a href="https://femospace.space/">femospace.space</a></main></div></div>';
    let sent = 0, failed = 0;
    for (const to of unique) {
      try {
        const res = await fetch('https://api.resend.com/emails', { method:'POST', headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'}, body:JSON.stringify({from,to:[to],subject:'Important: Your FemoSpace account details changed',text:'Hello '+name+',\\n\\n'+details+'\\n\\nIf you have any questions, contact FemoSpace Support.\\nThe FemoSpace Team',html}) });
        if (res.ok) sent++; else failed++;
      } catch (_) { failed++; }
    }
    return { sent, failed };
  }

  // Creates one detailed in-app notification for every individual Admin-edited profile field.
  private async notifyManagedUserOfChanges(userId: string, before: any, after: any, fields: string[]) {
    const tracked: Array<{ path: string; label: string }> = [
      { path: 'email', label: 'Email address' },
      { path: 'femoMail', label: 'Femo Mail' },
      { path: 'femoId', label: 'Femo ID' },
      { path: 'profile.firstName', label: 'First name' },
      { path: 'profile.lastName', label: 'Last name' },
      { path: 'username', label: 'Username' },
      { path: 'roles', label: 'Roles' },
      { path: 'vipExpiresAt', label: 'VIP expiry date' },
      { path: 'profile.city', label: 'City' },
      { path: 'profile.country', label: 'Country' },
      { path: 'profile.birthday', label: 'Birthday' },
      { path: 'profile.gender', label: 'Gender' },
      { path: 'profile.avatarUrl', label: 'Avatar image URL' },
      { path: 'profile.coverImage', label: 'Cover image URL' },
      { path: 'profile.skills', label: 'Skills' },
      { path: 'profile.socials', label: 'Social links' },
      { path: 'profile.bio', label: 'Bio' },
      { path: 'phone.countryCode', label: 'Phone country code' },
      { path: 'phone.number', label: 'Phone number' },
      { path: 'phone.verified', label: 'Phone verification status' },
      { path: 'isEmailVerified', label: 'Email verification status' },
      { path: 'isPhoneVerified', label: 'Phone verification status' },
      { path: 'isVip', label: 'VIP account status' },
      { path: 'isCreatorCertified', label: 'Creator certification status' },
      { path: 'isOnboardingCompleted', label: 'Onboarding status' },
      { path: 'termsAccepted', label: 'Terms acceptance status' },
      { path: 'privacyAccepted', label: 'Privacy acceptance status' },
      { path: 'preferences.languageCode', label: 'Language code' },
      { path: 'preferences.theme', label: 'Theme' },
    ];
    const read = (source: any, path: string) => path.split('.').reduce((value, key) => value?.[key], source);
    const printable = (value: any) => {
      if (value === undefined || value === null || value === '') return 'Not set';
      if (value instanceof Date) return value.toISOString();
      if (typeof value === 'object') return JSON.stringify(value, null, 2);
      return String(value);
    };
    const changed = tracked.filter(({ path }) => printable(read(before, path)) !== printable(read(after, path)));
    if (!changed.length) return { changed: false, notificationsCreated: 0 };
    const currentDetails = [
      'Name: ' + ([after.profile?.firstName, after.profile?.lastName].filter(Boolean).join(' ') || 'Not set'),
      'Username: @' + String(after.username || 'Not set'),
      'Femo ID: ' + String(after.femoId ?? 'Not set'),
      'Femo Mail: ' + String(after.femoMail || 'Not set'),
      'Email: ' + String(after.email || 'Not set'),
      'Phone: ' + [after.phone?.countryCode, after.phone?.number].filter(Boolean).join(' '),
      'Roles: ' + (Array.isArray(after.roles) ? after.roles.join(', ') : 'Not set'),
      'City: ' + String(after.profile?.city || 'Not set'),
      'Country: ' + String(after.profile?.country || 'Not set'),
      'Birthday: ' + printable(after.profile?.birthday),
      'Gender: ' + String(after.profile?.gender || 'Not set'),
      'Bio: ' + String(after.profile?.bio || 'Not set'),
      'Avatar image URL: ' + String(after.profile?.avatarUrl || 'Not set'),
      'Cover image URL: ' + String(after.profile?.coverImage || 'Not set'),
      'Skills: ' + printable(after.profile?.skills),
      'Social links: ' + printable(after.profile?.socials),
      'VIP: ' + (after.isVip ? 'Active' : 'Inactive'),
      'VIP expiry: ' + printable(after.vipExpiresAt),
      'Creator certified: ' + String(!!after.isCreatorCertified),
      'Onboarding completed: ' + String(!!after.isOnboardingCompleted),
      'Terms accepted: ' + String(!!after.termsAccepted),
      'Privacy accepted: ' + String(!!after.privacyAccepted),
      'Email verified: ' + String(!!after.isEmailVerified),
      'Phone verified: ' + String(!!after.isPhoneVerified),
      'Phone verification flag: ' + String(!!after.phone?.verified),
      'Language: ' + String(after.preferences?.languageCode || 'Not set'),
      'Theme: ' + String(after.preferences?.theme || 'Not set'),
    ].join('\n');
    let created = 0;
    for (const item of changed) {
      const oldValue = printable(read(before, item.path));
      const newValue = printable(read(after, item.path));
      const statement = 'The FemoSpace Team updated your ' + item.label + '.\n\n'+
        'වෙනස පිළිබඳ සම්පූර්ණ විස්තරය:\n' + item.label + '\nපෙර අගය: ' + oldValue +
        '\nනව අගය: ' + newValue + '\n\nඔබගේ වර්තමාන FemoSpace ගිණුම් විස්තර:\n' +
        currentDetails + '\n\nIf you have any questions or notice a problem, please contact FemoSpace Support.';
      try {
        await this.notifications.create({
          userId, type: 'admin_account_update', category: 'system',
          title: item.label + ' updated by FemoSpace Team',
          message: 'The FemoSpace Team updated your ' + item.label + '. Select View details to read the complete update statement.',
          details: statement, priority: 'high', deliveryChannels: ['in-app'], isRead: false,
        });
        created++;
      } catch (_) { /* Keep the profile update successful even if an individual notice fails. */ }
    }
    const emailPaths = ['email', 'femoMail', 'femoId', 'profile.firstName', 'profile.lastName'];
    const emailChanges = changed.filter((item) => emailPaths.includes(item.path));
    let emailDelivery = { sent: 0, failed: 0 };
    if (emailChanges.length) {
      const emailStatement = emailChanges.map((item) => item.label + ': "' + printable(read(before, item.path)) + '" -> "' + printable(read(after, item.path)) + '"').join('\\n');
      const oldEmail = String(before.email || '').trim().toLowerCase();
      const newEmail = String(after.email || '').trim().toLowerCase();
      emailDelivery = await this.sendAccountChangeEmails(oldEmail !== newEmail ? [oldEmail, newEmail] : [newEmail || oldEmail], emailStatement, after);
    }
    return { changed: true, changedFields: changed.map((item) => item.path), notificationsCreated: created, emailDelivery };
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
      const access_token = await this.jwt.signAsync({ sub:'femospace-super-admin', roles:['admin'], adminRole:'SUPER_ADMIN', firstName, lastName, serviceNumber });
      return { access_token, user:{ id:'femospace-super-admin', firstName, lastName, role:'SUPER_ADMIN' } };
    }
    const employee = await this.staff.findOne({serviceNumber:(body.serviceNumber||'').trim(),status:'ACTIVE'}).exec();
    if (employee && employee.firstName.toLowerCase()===(body.firstName||'').trim().toLowerCase() &&
      employee.lastName.toLowerCase()===(body.lastName||'').trim().toLowerCase() &&
      typeof body.secretKey==='string' && await argon2.verify(employee.passwordHash,body.secretKey)) {
      employee.lastLoginAt=new Date(); await employee.save();
      const access_token=await this.jwt.signAsync({sub:String(employee._id),adminId:String(employee._id),roles:['admin'],adminRole:employee.role,department:employee.department||'',jobTitle:employee.jobTitle||'',serviceNumber:employee.serviceNumber,firstName:employee.firstName,lastName:employee.lastName,email:employee.email});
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
    const current = await this.users.findById(id).select('_id email femoId femoMail username roles vipExpiresAt isVip isEmailVerified isPhoneVerified isCreatorCertified isOnboardingCompleted termsAccepted privacyAccepted profile.firstName profile.lastName profile.city profile.country profile.birthday profile.gender profile.avatarUrl profile.coverImage profile.skills profile.socials profile.fieldVisibility profile.bio phone.countryCode phone.number phone.verified preferences.languageCode preferences.theme').lean().exec();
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
      const trackedPaths: Array<{ path: string; label: string }> = [
        { path: 'email', label: 'Email address' }, { path: 'username', label: 'Username' },
        { path: 'femoMail', label: 'FemoMail' }, { path: 'roles', label: 'Roles' },
        { path: 'isEmailVerified', label: 'Email verification' }, { path: 'isPhoneVerified', label: 'Phone verification' },
        { path: 'isVip', label: 'VIP status' }, { path: 'vipExpiresAt', label: 'VIP expiry' },
        { path: 'isCreatorCertified', label: 'Creator certification' }, { path: 'isOnboardingCompleted', label: 'Onboarding completed' },
        { path: 'termsAccepted', label: 'Terms accepted' }, { path: 'privacyAccepted', label: 'Privacy accepted' },
        { path: 'profile.firstName', label: 'First name' }, { path: 'profile.lastName', label: 'Last name' },
        { path: 'profile.bio', label: 'Bio' }, { path: 'profile.city', label: 'City' }, { path: 'profile.country', label: 'Country' },
        { path: 'profile.gender', label: 'Gender' }, { path: 'profile.birthday', label: 'Birthday' },
        { path: 'profile.avatarUrl', label: 'Profile image' }, { path: 'profile.coverImage', label: 'Cover image' },
        { path: 'profile.skills', label: 'Skills' }, { path: 'profile.socials', label: 'Social links' },
        { path: 'phone.countryCode', label: 'Phone country code' }, { path: 'phone.number', label: 'Phone number' },
        { path: 'phone.verified', label: 'Phone verified flag' },
        { path: 'preferences.languageCode', label: 'Language' }, { path: 'preferences.theme', label: 'Theme' },
        { path: 'preferences.emailNotifications', label: 'Email notifications' }, { path: 'preferences.pushNotifications', label: 'Push notifications' },
      ];
      const readPath = (source: any, path: string) => path.split('.').reduce((value, key) => value?.[key], source);
      const serialize = (value: any): string => {
        if (value === undefined || value === null || value === '') return '(empty)';
        if (value instanceof Date) return value.toISOString();
        if (Array.isArray(value)) return JSON.stringify(value);
        if (typeof value === 'object') return JSON.stringify(value);
        if (typeof value === 'boolean') return value ? 'Yes' : 'No';
        return String(value);
      };
      const changed = trackedPaths.filter(({ path }) => serialize(readPath(current, path)) !== serialize(readPath(updated, path)));
      const fieldChanges = changed.map(({ path, label }) => ({
        field: label,
        previousValue: serialize(readPath(current, path)),
        newValue: serialize(readPath(updated, path)),
        operation: 'changed',
      }));
      const actorName = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'Admin';
      const targetName = [updated.profile?.firstName, updated.profile?.lastName].filter(Boolean).join(' ') || updated.username || 'FemoSpace user';
      req.adminActivityDetails = {
        activityDescription: fieldChanges.length
          ? 'Changed ' + fieldChanges.map((item) => item.field).join(', ') + ' for user ' + targetName
          : 'Submitted user profile update; no stored values changed',
        changeSummary: fieldChanges.map((item) => item.field).join(', '),
        fieldChanges,
        changedFieldCount: fieldChanges.length,
        targetRecordId: id,
        targetUserName: targetName,
        actorName,
        actorRole: String(req.user?.adminRole || 'ADMIN'),
      };
      await this.audit.log({
        userId: id,
        action: 'ADMIN_USER_PROFILE_UPDATED',
        category: 'USER_MANAGEMENT',
        metadata: { adminId, changedFields: fieldChanges.map((item) => item.field), changedAt: new Date().toISOString() },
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

  @Get('personnel/service-categories')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async personnelServiceCategories() {
    return { source: 'system', items: PERSONNEL_SERVICE_CATEGORIES };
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
    const serviceCategories = Array.isArray(body.serviceCategories)
      ? [...new Set(body.serviceCategories.map((value: any) => String(value).trim()).filter(Boolean))]
      : [];
    if (!serviceCategories.length || serviceCategories.some((value: string) => !PERSONNEL_SERVICE_CATEGORIES.includes(value as any))) {
      throw new BadRequestException('Select at least one valid service category');
    }
    const details = { ...body, serviceNumber, serviceCategories };
    delete details.secretKey;
    const hiredAt=body.hiredAt?new Date(body.hiredAt):new Date();
    const created=await this.staff.create({...details,passwordHash:await argon2.hash(secretKey),status:'ACTIVE',hiredAt,employmentHistory:[{role:body.role,department:body.department||'',jobTitle:body.jobTitle||'',serviceCategories,startDate:hiredAt}]});
    const out=created.toObject();delete (out as any).passwordHash;
    return { ...out, generatedCredentials: { serviceNumber, secretKey } };
  }

  @Patch('personnel/:id')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async updatePersonnel(@Param('id') id:string,@Body() body:any){
    const fields=['firstName','lastName','email','phone','avatarUrl','role','status','department','jobTitle','serviceCategories','address','dateOfBirth','gender','nationalId','emergencyContactName','emergencyContactPhone','education','experience','skills','notes','hiredAt'];
    const update:any={};for(const key of fields)if(body[key]!==undefined)update[key]=body[key];
    if (body.serviceCategories !== undefined) {
      if (!Array.isArray(body.serviceCategories)) throw new BadRequestException('Service categories must be a list');
      update.serviceCategories = [...new Set(body.serviceCategories.map((value: any) => String(value).trim()).filter(Boolean))];
      if (update.serviceCategories.some((value: string) => !PERSONNEL_SERVICE_CATEGORIES.includes(value as any))) {
        throw new BadRequestException('One or more service categories are invalid');
      }
    }
    const existing=await this.staff.findById(id).exec();
    if(!existing)throw new NotFoundException('Personnel record not found');
    const changedEmployment=['role','department','jobTitle','serviceCategories'].some(key=>body[key]!==undefined&&JSON.stringify(body[key])!==JSON.stringify((existing as any)[key]||''));
    if(changedEmployment){
      const history=[...((existing as any).employmentHistory||[])];
      if(history.length)history[history.length-1]={...history[history.length-1],endDate:new Date()};
      history.push({role:body.role??existing.role,department:body.department??existing.department??'',jobTitle:body.jobTitle??existing.jobTitle??'',serviceCategories:update.serviceCategories??(existing as any).serviceCategories??[],startDate:new Date()});
      update.employmentHistory=history;
    }
    if(body.secretKey){if(body.secretKey.length<12)throw new BadRequestException('Password must contain at least 12 characters');update.passwordHash=await argon2.hash(body.secretKey);}
    const item=await this.staff.findByIdAndUpdate(id,{$set:update},{new:true,runValidators:true}).select('-passwordHash').lean().exec();
    if(!item)throw new NotFoundException('Personnel record not found');return item;
  }


  @Get('personnel/:id/certificate-preview')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async personnelCertificatePreview(@Param('id') id:string) {
    if(!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid personnel record');
    const staff:any=await this.staff.findById(id).select('-passwordHash').lean().exec();
    if(!staff) throw new NotFoundException('Personnel record not found');
    const history=Array.isArray(staff.employmentHistory)?staff.employmentHistory:[];
    const now=new Date();
    const hiredAt=staff.hiredAt?new Date(staff.hiredAt):null;
    const yearsOfService=hiredAt?Math.max(0,(now.getTime()-hiredAt.getTime())/(365.2425*86400000)):null;
    return {source:'mongodb',employee:{...staff,employmentHistory:history},generatedAt:now,totalServiceDays:hiredAt?Math.max(0,Math.floor((now.getTime()-hiredAt.getTime())/86400000)):null,totalServiceYears:yearsOfService};
  }

  @Get('personnel/:id/certificates')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async listPersonnelCertificates(@Param('id') id:string) {
    if(!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid personnel record');
    const items=await this.staffCertificates.find({staffId:id}).sort({issuedAt:-1}).lean().exec();
    return {source:'mongodb',items,total:items.length};
  }

  @Post('personnel/:id/certificates/issue')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async issuePersonnelCertificate(@Param('id') id:string,@Body() body:any,@Req() req:any) {
    if(!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid personnel record');
    const staff:any=await this.staff.findById(id).select('-passwordHash').lean().exec();
    if(!staff) throw new NotFoundException('Personnel record not found');
    if(typeof body.signedBy!=='string'||!body.signedBy.trim()) throw new BadRequestException('Authorized signatory name is required');
    if(typeof body.signatureDataUrl!=='string'||(!body.signatureDataUrl.startsWith('data:image/png;base64,')&&!body.signatureDataUrl.startsWith('data:image/jpeg;base64,'))||body.signatureDataUrl.length>500000) throw new BadRequestException('A valid handwritten signature is required');
    if(typeof body.certificateBody!=='string'||body.certificateBody.trim().length<40||body.certificateBody.length>10000) throw new BadRequestException('Certificate statement is required');
    const counter=await this.connection.collection('system_counters').findOneAndUpdate(
      {_id:'staff_certificate_number'} as any,
      {$inc:{value:1},$setOnInsert:{createdAt:new Date()}} as any,
      {upsert:true,returnDocument:'after'} as any
    );
    const counterDoc=(counter as any)?.value?._id?(counter as any).value:counter;
    const serial=Number((counterDoc as any)?.value||1);
    const certificateNumber='FSC-'+new Date().getFullYear()+'-'+String(serial).padStart(6,'0');
    const issuedAt=new Date();
    const actor=req.user?.adminId||req.user?.userId||req.user?.sub||'SUPER_ADMIN';
    const certificate=await this.staffCertificates.create({
      certificateNumber,staffId:id,employeeSnapshot:staff,certificateBody:body.certificateBody.trim(),
      issuedAt,signedBy:body.signedBy.trim(),signatureDataUrl:body.signatureDataUrl,status:'ISSUED'
    });
    // Certificate issuance must not fail after the certificate has been durably saved.
    // Super-admin identities may be non-ObjectId strings; AuditLog.userId is an ObjectId.
    try {
      await this.audit.log({
        ...(Types.ObjectId.isValid(String(actor)) ? { userId: String(actor) } : {}),
        action:'STAFF_SERVICE_CERTIFICATE_ISSUED',
        category:'PERSONNEL',
        metadata:{certificateNumber,staffId:id,serviceNumber:staff.serviceNumber,signedBy:body.signedBy.trim(),actorAdminId:String(actor)},
        status:'SUCCESS'
      });
    } catch (auditError) {
      console.error('Certificate issued successfully, but audit logging failed:', auditError);
    }
    return {success:true,source:'mongodb',certificate};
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
      this.kycProfiles.find()
        .populate('userId', 'username email femoMail femoId phone profile.firstName profile.lastName')
        .sort({ updatedAt: -1 }).limit(500).lean().exec(),
      // Query document metadata directly rather than relying on aggregation/grouping.
      // This handles both ObjectId and legacy string userId records consistently.
      this.kycDocuments.find()
        .select('userId type status uploadedAt originalName mimeType storageProvider')
        .sort({ uploadedAt: -1 }).limit(3000).lean().exec(),
    ]);
    const docsByUser = new Map<string, any[]>();
    for (const doc of kycDocuments as any[]) {
      const key = String(doc.userId?._id || doc.userId || '');
      if (!key) continue;
      const list = docsByUser.get(key) || [];
      list.push({
        _id: String(doc._id),
        type: doc.type,
        status: doc.status,
        uploadedAt: doc.uploadedAt,
        originalName: doc.originalName,
        mimeType: doc.mimeType,
        storageProvider: doc.storageProvider || 'LEGACY',
      });
      docsByUser.set(key, list);
    }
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
    let emailDelivery: any = { sent: false, skipped: true };
    try {
      emailDelivery = await this.sendVerificationEmail(
        user.email,
        labels[verificationType],
        emailMessage[verificationType],
        verificationType === 'KYC' ? 'https://femospace.space/monetization/kyc' : `https://femospace.space/verify/contact?type=${verificationType.toLowerCase()}`,
        { name: [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username, femoId: String(user.femoId ?? 'Not assigned'), femoMail: user.femoMail || 'Not assigned', username: user.username },
      );
    } catch (error: any) {
      emailDelivery = { sent: false, error: String(error?.message || 'Email delivery failed') };
    }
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

  private canAccessTaskManagement(req: any): boolean {
    return ['SUPER_ADMIN', 'A_PLUS_ACCOUNTANT'].includes(String(req.user?.adminRole || ''));
  }

  private isTaskApprover(req: any): boolean { return String(req.user?.adminRole || '') === 'SUPER_ADMIN'; }

  @Get('tasks/activity')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async listAdminTaskActivity(@Req() req: any, @Query('q') q = '', @Query('category') category = '', @Query('limit') limit = '200') {
    if (!this.canAccessTaskManagement(req)) throw new ForbiddenException('Tasks are restricted to Super Admin and A+ Accountant');
    const parsedLimit = Math.min(5000, Math.max(1, Number.parseInt(limit, 10) || 200));
    const items = await this.audit.findAdminActivities({ limit: parsedLimit });
    const userIds = [...new Set(items.map((item: any) => String(item.metadata?.targetRecordId || '')).filter((id: string) => Types.ObjectId.isValid(id)))];
    const staffIds = [...new Set(items.map((item: any) => String(item.metadata?.actorAdminId || '')).filter((id: string) => Types.ObjectId.isValid(id)))];
    const [users, staff] = await Promise.all([
      userIds.length ? this.users.find({ _id: { $in: userIds } }).select('femoId username femoMail email phone.countryCode phone.number profile.firstName profile.lastName profile.avatarUrl').lean().exec() : [],
      staffIds.length ? this.staff.find({ _id: { $in: staffIds } }).select('firstName lastName serviceNumber role department jobTitle email phone avatarUrl').lean().exec() : [],
    ]);
    const userMap = new Map(users.map((user: any) => [String(user._id), user]));
    const staffMap = new Map(staff.map((employee: any) => [String(employee._id), employee]));
    const enriched = items.map((item: any) => {
      const metadata = item.metadata || {};
      return { ...item, metadata: { ...metadata, targetUser: userMap.get(String(metadata.targetRecordId || '')) || null, actorEmployee: staffMap.get(String(metadata.actorAdminId || '')) || null } };
    });
    const normalized = String(q || '').trim().toLowerCase();
    const filtered = enriched.filter((item: any) => {
      const metadata = item.metadata || {};
      const categoryMatch = !category || String(metadata.department || metadata.actorRole || '').toLowerCase().includes(String(category).toLowerCase());
      const user = metadata.targetUser || {};
      const text = [metadata.actorName, metadata.actorRole, metadata.department, metadata.method, metadata.endpoint, item.action, metadata.targetRecordId, user.username, user.femoId, user.femoMail, user.email, user.profile?.firstName, user.profile?.lastName].join(' ').toLowerCase();
      return categoryMatch && (!normalized || text.includes(normalized));
    });
    return { source: 'mongodb', items: filtered, total: filtered.length, generatedAt: new Date().toISOString() };
  }

  @Get('tasks/employees')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async listTaskEmployees(@Req() req: any) {
    if (!this.canAccessTaskManagement(req)) throw new ForbiddenException('Employee profiles are restricted to Super Admin and A+ Accountant');
    const [staff, counts] = await Promise.all([
      this.staff.find().select('-passwordHash').sort({ department: 1, role: 1, firstName: 1 }).lean().exec(),
      this.audit.countAdminActivitiesByEmployee(),
    ]);
    const countMap = new Map(counts.map((entry: any) => [String(entry._id), entry]));
    const employees = staff.map((employee: any) => {
      const count: any = countMap.get(String(employee._id)) || {};
      return { ...employee, taskCounts: { total: count.total || 0, currentMonth: count.currentMonth || 0, previousMonth: count.previousMonth || 0 } };
    });
    return { source: 'mongodb', employees, total: employees.length };
  }

  @Get('tasks/employees/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async getTaskEmployee(@Param('id') id: string, @Req() req: any) {
    if (!this.canAccessTaskManagement(req)) throw new ForbiddenException('Employee profiles are restricted to Super Admin and A+ Accountant');
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid employee ID');
    const employee: any = await this.staff.findById(id).select('-passwordHash').lean().exec();
    if (!employee) throw new NotFoundException('Employee not found');
    const activity = await this.audit.findAdminActivities({ actorAdminId: id, limit: 5000 });
    const counts = await this.audit.countAdminActivitiesByEmployee();
    const count: any = counts.find((entry: any) => String(entry._id) === id) || {};
    return { source: 'mongodb', employee, taskCounts: { total: count.total || 0, currentMonth: count.currentMonth || 0, previousMonth: count.previousMonth || 0 }, activity };
  }

  @Get('tasks')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async listTasks(@Req() req: any) {
    if (!this.canAccessTaskManagement(req)) throw new ForbiddenException('Tasks are restricted to Super Admin and A+ Accountant');
    const items = await this.tasks.find({}).sort({ createdAt: -1 }).lean().exec();
    return { source: 'mongodb', items, total: items.length };
  }

  @Post('tasks')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async createTask(@Req() req: any, @Body() body: any) {
    if (req.user?.adminRole !== 'SUPER_ADMIN') throw new ForbiddenException('Only Super Admin can create staff tasks');
    if (!body.title?.trim() || !body.description?.trim()) throw new BadRequestException('Task title and description are required');
    const id = String(req.user?.adminId || req.user?.sub || '');
    const name = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'Admin';
    const isSuperAdmin = req.user?.adminRole === 'SUPER_ADMIN';
    const assignToGroup = isSuperAdmin && body.assignToGroup === 'A_PLUS' ? 'A_PLUS' : 'ALL';
    const taskSource = body.taskSource === 'EMERGENCY' ? 'EMERGENCY' : 'ASSIGNED';
    const priority = ['NORMAL','HIGH','URGENT'].includes(body.priority) ? body.priority : 'NORMAL';
    const dueAt = body.dueAt ? new Date(body.dueAt) : null;
    if (dueAt && Number.isNaN(dueAt.getTime())) throw new BadRequestException('Invalid task deadline');
    return this.tasks.create({ title: body.title.trim(), description: body.description.trim(), createdById: id, createdByName: name, assignToGroup, approvalMode: isSuperAdmin && assignToGroup === 'A_PLUS' ? 'SUPER_ADMIN_ONLY' : 'A_PLUS_ALLOWED', status: 'OPEN', taskSource, priority, ...(dueAt ? { dueAt } : {}) });
  }

  @Patch('tasks/:id/claim')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async claimTask(@Param('id') id: string, @Req() req: any) {
    if (this.canAccessTaskManagement(req)) throw new ForbiddenException('Task inspection accounts cannot claim staff tasks');
    const staffId = String(req.user?.adminId || req.user?.sub || '');
    const name = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'Staff';
    const role = String(req.user?.adminRole || '');
    const isAPlus = ['SUPER_ADMIN','A_PLUS_ACCOUNTANT'].includes(role);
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
    if (this.canAccessTaskManagement(req)) throw new ForbiddenException('Task inspection accounts cannot submit staff tasks');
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
    if (!this.isTaskApprover(req)) throw new ForbiddenException('Only Super Admin can approve or reject staff tasks');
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


  @Delete('tasks/:id')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  async deleteStaffTask(@Param('id') id: string, @Req() req: any) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid task ID');
    const deleted = await this.tasks.findByIdAndDelete(id).lean().exec();
    if (!deleted) throw new NotFoundException('Task not found');
    await this.audit.log({
      action: 'ADMIN_STAFF_TASK_DELETED',
      category: 'ADMIN_ACTIVITY',
      metadata: {
        actorAdminId: String(req.user?.adminId || req.user?.sub || ''),
        actorName: [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'Super Admin',
        actorRole: 'SUPER_ADMIN',
        taskId: id,
        taskTitle: deleted.title,
        taskStatus: deleted.status,
      },
      status: 'SUCCESS',
    });
    return { success: true, deletedTaskId: id };
  }

  @Patch('users/:id/verification-review')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async reviewUserVerification(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid user id');
    const verificationType = String(body?.verificationType || '').toUpperCase();
    const decision = String(body?.decision || '').toUpperCase();
    if (!['EMAIL', 'PHONE', 'KYC'].includes(verificationType)) throw new BadRequestException('Choose EMAIL, PHONE or KYC verification');
    if (!['APPROVE', 'REJECT'].includes(decision)) throw new BadRequestException('Decision must be APPROVE or REJECT');
    const user = await this.users.findById(id).select('username email femoMail femoId isEmailVerified isPhoneVerified phone profile.firstName profile.lastName').exec();
    if (!user) throw new NotFoundException('User not found');
    const adminId = String(req.user?.adminId || req.user?.sub || 'admin');
    const adminName = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'FemoSpace Admin';
    const now = new Date();
    const approved = decision === 'APPROVE';
    const request: any = await this.verificationRequests.findOne({ userId: user._id, verificationType, status: 'PENDING' }).sort({ createdAt: -1 }).exec();
    if (!request && verificationType !== 'KYC') throw new NotFoundException('No pending verification request found for this method');
    if (verificationType === 'EMAIL') {
      await this.users.updateOne({ _id: user._id }, { $set: { isEmailVerified: approved } }).exec();
    } else if (verificationType === 'PHONE') {
      if (approved && !user.phone?.number) throw new BadRequestException('User has no phone number to verify');
      await this.users.updateOne({ _id: user._id }, { $set: { isPhoneVerified: approved, 'phone.verified': approved } }).exec();
    } else {
      if (approved) {
        const docs: any[] = await this.kycDocuments.find({ userId: String(user._id) }).select('type').lean().exec();
        const hasPassport = docs.some((doc: any) => doc.type === 'PASSPORT');
        const hasDriverFront = docs.some((doc: any) => doc.type === 'DRIVING_LICENSE_FRONT');
        const hasDriverBack = docs.some((doc: any) => doc.type === 'DRIVING_LICENSE_BACK');
        const hasNicFront = docs.some((doc: any) => doc.type === 'NIC_FRONT');
        const hasNicBack = docs.some((doc: any) => doc.type === 'NIC_BACK');
        const hasIdentity = hasPassport || (hasDriverFront && hasDriverBack) || (hasNicFront && hasNicBack);
        const hasSelfie = docs.some((doc: any) => doc.type === 'SELFIE');
        if (!hasIdentity || !hasSelfie) throw new BadRequestException('KYC approval requires a complete identity document and selfie');
      }
      await this.kycProfiles.findOneAndUpdate(
        { userId: String(user._id) },
        { $set: { status: approved ? 'APPROVED' : 'REJECTED', reviewedBy: adminId, approvedAt: approved ? now : null, rejectionReason: approved ? '' : String(body?.reason || 'Rejected by FemoSpace Admin').trim() } },
        { new: true, upsert: !approved, setDefaultsOnInsert: true } as any,
      ).exec();
    }
    if (request) {
      await this.verificationRequests.updateOne(
        { _id: request._id },
        { $set: { status: approved ? 'VERIFIED' : 'REJECTED', reviewedBy: adminId, reviewedAt: now, reason: String(body?.reason || '').trim() } },
      ).exec();
    }
    const label = verificationType === 'EMAIL' ? 'Email' : verificationType === 'PHONE' ? 'Phone' : 'KYC';
    const title = label + ' verification ' + (approved ? 'approved' : 'rejected');
    const notice: any = await this.notifications.create({
      userId: String(user._id),
      type: verificationType.toLowerCase() + '_verification_' + (approved ? 'approved' : 'rejected'),
      category: 'system',
      title: title,
      message: approved ? 'Your ' + label + ' verification has been approved by ' + adminName + '.' : 'Your ' + label + ' verification was rejected. Reason: ' + String(body?.reason || 'Please contact FemoSpace Account Center.'),
      senderId: 'femospace-account-center',
      senderName: 'FemoSpace Account Center',
      senderAvatarUrl: 'https://femospace.space/favicon.ico',
      entityType: 'verification',
      entityId: String(request?._id || user._id),
      priority: 'high',
      deliveryChannels: ['in-app'],
      isRead: false,
    });
    await this.audit.log({ userId: String(user._id), action: 'VERIFICATION_' + verificationType + '_' + decision, category: 'VERIFICATION', metadata: { adminId, adminName, reason: String(body?.reason || '') }, status: approved ? 'SUCCESS' : 'WARNING' });
    return { success: true, verificationType, decision, status: approved ? (verificationType === 'KYC' ? 'APPROVED' : 'VERIFIED') : 'REJECTED', notificationCreated: !!notice?._id, notificationId: notice?._id ? String(notice._id) : null };
  }

  @Post('users/:id/verification-contact')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async sendVerificationContact(@Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid user id');
    const user = await this.users.findById(id).select('username email femoMail femoId profile.firstName profile.lastName').lean().exec();
    if (!user) throw new NotFoundException('User not found');
    const messageText = String(body?.message || '').trim();
    const sendChat = body?.sendChat !== false;
    const sendNotification = body?.sendNotification !== false;
    if (!messageText || messageText.length > 5000) throw new BadRequestException('Enter a message up to 5,000 characters');
    if (!sendChat && !sendNotification) throw new BadRequestException('Choose chat message, notification, or both');
    const userObjectId = new Types.ObjectId(id);
    const now = new Date();
    const officialName = 'FemoSpace Account Center';
    const officialAvatar = 'https://femospace.space/favicon.ico';
    let chatId: string | null = null;
    let chatMessageId: string | null = null;
    if (sendChat) {
      const chats = this.connection.collection('chats');
      let chat: any = await chats.findOne({
        type: 'support',
        participants: userObjectId,
        name: officialName,
        'supportMeta.createdFrom': 'verification-hub',
      });
      if (!chat) {
        const created = await chats.insertOne({
          participants: [userObjectId],
          type: 'support',
          name: officialName,
          avatar: officialAvatar,
          description: 'Official FemoSpace verification support conversation',
          admins: [],
          supportMeta: { isSupport: true, status: 'open', createdFrom: 'verification-hub' },
          unreadCounts: { [id]: 0 },
          createdAt: now,
          updatedAt: now,
        });
        chat = await chats.findOne({ _id: created.insertedId });
      }
      chatId = String(chat._id);
      const messages = this.connection.collection('messages');
      const inserted = await messages.insertOne({
        chatId,
        senderId: 'femospace-account-center',
        content: messageText,
        type: 'text',
        metadata: { senderName: officialName, senderAvatarUrl: officialAvatar, officialAccount: true, senderRole: 'OFFICIAL_ACCOUNT' },
        status: 'sent',
        reactions: [],
        hiddenFor: [],
        seenBy: [],
        starredBy: [],
        createdAt: now,
        updatedAt: now,
      });
      chatMessageId = String(inserted.insertedId);
      await chats.updateOne({ _id: chat._id }, {
        $set: { lastMessage: { text: messageText.slice(0, 160), senderId: 'femospace-account-center', type: 'text', createdAt: now }, updatedAt: now },
        $inc: { [`unreadCounts.${id}`]: 1 },
      });
    }
    let notificationId: string | null = null;
    if (sendNotification) {
      const notice: any = await this.notifications.create({
        userId: id,
        type: 'verification_hub_message',
        category: 'system',
        title: 'Message from FemoSpace Account Center',
        message: messageText,
        senderName: officialName,
        senderAvatarUrl: officialAvatar,
        entityType: 'verification',
        entityId: id,
        priority: 'high',
        deliveryChannels: ['in-app'],
        isRead: false,
      });
      notificationId = notice?._id ? String(notice._id) : null;
    }
    return { success: true, chatId, chatMessageId, notificationId, sentChat: !!sendChat, sentNotification: !!sendNotification };
  }


  // Real Content Management: reads and mutates the same MongoDB collections used by the platform.
  private async adminContentRecord(kind: string, id: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid content ID');
    const collection = this.connection.collection(kind === 'video' ? 'videos' : 'posts');
    const item: any = await collection.findOne({ _id: new Types.ObjectId(id) });
    if (!item) throw new NotFoundException('Content not found');
    return { collection, item };
  }

  private async adminContentEnrich(kind: string, item: any) {
    const users = this.connection.collection('users');
    const entities = this.connection.collection('creatorentities');
    const ownerId = String(item.ownerId || item.creatorId || '');
    const entityType = String(item.ownerType || item.creatorEntity?.type || 'user').toLowerCase();
    let entity: any = item.creatorEntity || null;
    let authorId = String(item.creatorId || (entityType === 'user' ? ownerId : item.createdBy || item.userId || ''));
    if (entityType !== 'user' && ownerId && Types.ObjectId.isValid(ownerId)) {
      const found: any = await entities.findOne({ _id: new Types.ObjectId(ownerId) });
      if (found) {
        entity = { id: String(found._id), type: found.type || entityType, name: found.name, slug: found.slug, avatarUrl: found.avatarUrl, coverUrl: found.coverUrl, ownerId: String(found.ownerId || '') };
        authorId = String(found.ownerId || authorId);
      }
    }
    let author: any = null;
    if (authorId && Types.ObjectId.isValid(authorId)) {
      author = await users.findOne({ _id: new Types.ObjectId(authorId) }, { projection: { username: 1, email: 1, femoMail: 1, femoId: 1, profile: 1 } });
    }
    const id = String(item._id);
    const reportCollection = this.connection.collection('reports');
    const reportCount = await reportCollection.countDocuments({ $or: [{ contentId: id }, { postId: id }, { videoId: id }, { targetId: id }, { entityId: id }] }).catch(() => 0);
    const commentsCount = kind === 'post'
      ? Number(item.stats?.comments || await this.connection.collection('comments').countDocuments({ postId: item._id }).catch(() => 0))
      : Number(item.metrics?.comments || await this.connection.collection('comments').countDocuments({ videoId: item._id }).catch(() => 0));
    const stats = kind === 'video'
      ? { likes: Number(item.metrics?.likes ?? item.likes?.length ?? 0), comments: commentsCount, shares: Number(item.metrics?.shares || 0), saves: Number(item.metrics?.saves ?? item.savedBy?.length ?? 0), views: Number(item.metrics?.views || 0) }
      : { likes: Number(item.stats?.likes || 0), comments: commentsCount, shares: Number(item.stats?.shares || 0), saves: Number(item.stats?.saves ?? item.savedBy?.length ?? 0), views: Number(item.stats?.views || 0) };
    return {
      ...item, _id: id, contentKind: kind, entity, author: author ? {
        id: String(author._id), username: author.username, email: author.email, femoMail: author.femoMail, femoId: author.femoId,
        name: [author.profile?.firstName, author.profile?.lastName].filter(Boolean).join(' ') || author.username,
        avatarUrl: author.profile?.avatarUrl || author.avatarUrl || null,
      } : null,
      stats, reports: reportCount,
      createdAt: item.createdAt || item._id.getTimestamp?.() || null,
      moderationStatus: item.moderationStatus || (item.status === 'deleted' ? 'deleted' : item.isHidden ? 'hidden' : 'visible'),
    };
  }

  @Get('content')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async listManagedContent(@Query('q') q = '', @Query('type') type = 'all', @Query('ownerType') ownerType = 'all', @Query('status') status = 'all', @Query('page') pageValue = '1', @Query('limit') limitValue = '30') {
    const page = Math.max(1, Number.parseInt(pageValue, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(limitValue, 10) || 30));
    const skip = (page - 1) * limit;
    const query = String(q || '').trim();
    const regex = query ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
    const kinds = type === 'post' ? ['post'] : type === 'video' || type === 'reel' || type === 'live' ? ['video'] : ['post', 'video'];
    const results: any[] = [];
    for (const kind of kinds) {
      const collection = this.connection.collection(kind === 'video' ? 'videos' : 'posts');
      const filter: any = {};
      if (ownerType !== 'all') filter.ownerType = ownerType;
      if (status === 'hidden') filter.$or = [{ isHidden: true }, { moderationStatus: 'hidden' }];
      else if (status === 'deleted') filter.$or = [{ status: 'deleted' }, { moderationStatus: 'deleted' }];
      else if (status === 'visible') filter.$and = [{ isHidden: { $ne: true } }, { moderationStatus: { $ne: 'hidden' } }, { status: { $ne: 'deleted' } }];
      if (kind === 'video') {
        if (type === 'reel' || type === 'live') filter.type = type;
        else if (type === 'video') filter.type = { $in: ['video', 'live'] };
      } else if (type === 'reel' || type === 'live') continue;
      if (regex) filter.$and = [...(filter.$and || []), { $or: [{ title: regex }, { description: regex }, { content: regex }, { creatorId: regex }, { ownerId: regex }, { hashtags: regex }, { tags: regex }] }];
      const docs = await collection.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray();
      for (const doc of docs) results.push(await this.adminContentEnrich(kind, doc));
    }
    results.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    return { source: 'mongodb', items: results.slice(0, limit), page, limit, total: results.length, generatedAt: new Date().toISOString() };
  }

  @Get('content/:kind/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async getManagedContent(@Param('kind') kind: string, @Param('id') id: string) {
    if (!['post', 'video'].includes(kind)) throw new BadRequestException('Unsupported content type');
    const { item } = await this.adminContentRecord(kind, id);
    return { source: 'mongodb', item: await this.adminContentEnrich(kind, item) };
  }

  private async notifyContentOwner(kind: string, item: any, action: 'updated' | 'hidden' | 'restored' | 'deleted' | 'permanent_deleted', adminName: string, reason = '', changedFields: string[] = []) {
    try {
      let recipientId = String(item.creatorId || item.createdBy || item.userId || '');
      const ownerType = String(item.ownerType || item.creatorEntity?.type || 'user').toLowerCase();
      const ownerId = String(item.ownerId || '');
      if (ownerType !== 'user' && ownerId && Types.ObjectId.isValid(ownerId)) {
        const entity: any = await this.connection.collection('creatorentities').findOne(
          { _id: new Types.ObjectId(ownerId) },
          { projection: { ownerId: 1, createdBy: 1, userId: 1 } },
        );
        recipientId = String(entity?.ownerId || entity?.createdBy || entity?.userId || recipientId);
      } else if (!recipientId) {
        recipientId = ownerId;
      }
      if (!recipientId || !Types.ObjectId.isValid(recipientId)) return { sent: false, reason: 'No valid content owner' };
      const labels: Record<string, string> = {
        updated: 'Content updated by FemoSpace Admin',
        hidden: 'Your content was hidden by FemoSpace Admin',
        restored: 'Your content was restored by FemoSpace Admin',
        deleted: 'Your content was deleted by FemoSpace Admin',
        permanent_deleted: 'Your content was permanently deleted by FemoSpace Admin',
      };
      const contentType = kind === 'video'
        ? (item.type === 'live' ? 'Live' : item.type === 'reel' ? 'Reel' : 'Video')
        : (Array.isArray(item.media) && item.media.length ? 'Image post' : 'Text post');
      const contentTitle = String(item.title || item.description || item.content || contentType).slice(0, 240);
      const statement = [
        'FemoSpace Content Management notice',
        '',
        'Action: ' + action.toUpperCase(),
        'Content type: ' + contentType,
        'Content: ' + contentTitle,
        'Content ID: ' + String(item._id),
        'Admin: ' + adminName,
        'Date: ' + new Date().toISOString(),
        changedFields.length ? 'Changed fields: ' + changedFields.join(', ') : '',
        reason ? 'Reason: ' + reason : '',
        '',
        'If you have questions about this action, please contact FemoSpace Support.',
      ].filter(Boolean).join('\n');
      const notice: any = await this.notifications.create({
        userId: recipientId,
        type: 'admin_content_' + action,
        category: 'system',
        title: labels[action],
        message: action === 'updated'
          ? 'The FemoSpace Admin Team changed your ' + contentType.toLowerCase() + '. Select View details to see what changed.'
          : 'The FemoSpace Admin Team ' + (action === 'permanent_deleted' ? 'permanently deleted' : action) + ' your ' + contentType.toLowerCase() + '. Select View details for the full statement.',
        details: statement,
        senderId: 'femospace-admin',
        senderName: 'FemoSpace Admin',
        senderAvatarUrl: 'https://femospace.space/favicon.ico',
        entityType: 'content',
        entityId: String(item._id),
        priority: 'high',
        deliveryChannels: ['in-app'],
        isRead: false,
      });
      return { sent: !!notice?._id, notificationId: notice?._id ? String(notice._id) : null, recipientId };
    } catch (error) {
      return { sent: false, reason: error instanceof Error ? error.message : 'Notification creation failed' };
    }
  }

  @Patch('content/:kind/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async updateManagedContent(@Param('kind') kind: string, @Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!['post', 'video'].includes(kind)) throw new BadRequestException('Unsupported content type');
    const { collection, item } = await this.adminContentRecord(kind, id);
    const allowed = kind === 'video'
      ? ['title', 'description', 'url', 'thumbnailUrl', 'visibility', 'tags', 'duration']
      : ['content', 'visibility', 'hashtags', 'location', 'media', 'contentSafetyLevel'];
    const set: any = {};
    for (const key of allowed) if (body[key] !== undefined) set[key] = body[key];
    if (!Object.keys(set).length) throw new BadRequestException('No editable content fields supplied');
    if (set.visibility && !['public', 'followers', 'friends', 'members', 'subscribers', 'private', 'custom'].includes(set.visibility)) throw new BadRequestException('Invalid visibility');
    if (set.content !== undefined && (typeof set.content !== 'string' || set.content.length > 10000)) throw new BadRequestException('Post text must be 10,000 characters or fewer');
    if (set.title !== undefined && (typeof set.title !== 'string' || set.title.length > 300)) throw new BadRequestException('Title must be 300 characters or fewer');
    if (set.description !== undefined && (typeof set.description !== 'string' || set.description.length > 10000)) throw new BadRequestException('Description must be 10,000 characters or fewer');
    set.updatedAt = new Date();
    await collection.updateOne({ _id: item._id }, { $set: set });
    const adminName = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'FemoSpace Admin';
    await this.audit.log({ userId: String(item.ownerId || item.creatorId || ''), action: 'ADMIN_CONTENT_UPDATED', category: 'CONTENT_MODERATION', metadata: { contentId: id, contentKind: kind, adminId: String(req.user?.adminId || req.user?.sub || ''), adminName, changedFields: Object.keys(set), changedAt: new Date().toISOString() }, status: 'SUCCESS' });
    const notification = await this.notifyContentOwner(kind, item, 'updated', adminName, '', Object.keys(set));
    return { success: true, notification, source: 'mongodb', item: await this.adminContentEnrich(kind, { ...item, ...set }) };
  }

  @Patch('content/:kind/:id/moderation')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async moderateManagedContent(@Param('kind') kind: string, @Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!['post', 'video'].includes(kind)) throw new BadRequestException('Unsupported content type');
    const action = String(body.action || '').toLowerCase();
    if (!['hide', 'restore', 'delete', 'publish', 'archive'].includes(action)) throw new BadRequestException('Invalid moderation action');
    const { collection, item } = await this.adminContentRecord(kind, id);
    const now = new Date();
    const update: any = { updatedAt: now, moderationStatus: action === 'hide' ? 'hidden' : action === 'delete' ? 'deleted' : action === 'archive' ? 'archived' : 'visible', moderationNote: String(body.reason || '').slice(0, 2000), moderationBy: String(req.user?.adminId || req.user?.sub || 'admin'), moderationByName: [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'FemoSpace Admin', moderatedAt: now };
    if (kind === 'post') {
      if (action === 'delete') update.status = 'deleted';
      if (action === 'archive') update.status = 'archived';
      if (action === 'publish') update.status = 'published';
    } else {
      update.isHidden = action === 'hide' || action === 'delete' || action === 'archive';
    }
    await collection.updateOne({ _id: item._id }, { $set: update });
    await this.audit.log({ userId: String(item.ownerId || item.creatorId || ''), action: 'ADMIN_CONTENT_' + action.toUpperCase(), category: 'CONTENT_MODERATION', metadata: { contentId: id, contentKind: kind, adminId: String(req.user?.adminId || req.user?.sub || ''), adminName: update.moderationByName, reason: update.moderationNote, moderatedAt: now.toISOString() }, status: 'SUCCESS' });
    const notificationAction: 'hidden' | 'deleted' | 'restored' | null = action === 'hide' ? 'hidden' : action === 'delete' ? 'deleted' : action === 'restore' || action === 'publish' ? 'restored' : null;
    const notification = notificationAction ? await this.notifyContentOwner(kind, item, notificationAction, update.moderationByName, update.moderationNote) : { sent: false, reason: 'No user notification for this action' };
    return { success: true, action, notification, item: await this.adminContentEnrich(kind, { ...item, ...update }) };
  }

  @Delete('content/:kind/:id/permanent')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async permanentlyDeleteManagedContent(@Param('kind') kind: string, @Param('id') id: string, @Req() req: any, @Body() body: any) {
    if (!['post', 'video'].includes(kind)) throw new BadRequestException('Unsupported content type');
    const { collection, item } = await this.adminContentRecord(kind, id);
    const adminName = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || 'FemoSpace Admin';
    const reason = String(body?.reason || 'Permanently deleted by FemoSpace Admin').slice(0, 2000);
    const notification = await this.notifyContentOwner(kind, item, 'permanent_deleted', adminName, reason);
    const contentObjectId = item._id;
    const contentId = String(contentObjectId);
    const comments = this.connection.collection('comments');
    const reports = this.connection.collection('reports');
    const relatedComments = await comments.deleteMany(kind === 'post'
      ? { $or: [{ postId: contentObjectId }, { postId: contentId }, { entityId: contentId }] }
      : { $or: [{ videoId: contentObjectId }, { videoId: contentId }, { entityId: contentId }] });
    const relatedReports = await reports.deleteMany({ $or: [
      { contentId }, { postId: contentId }, { videoId: contentId }, { targetId: contentId }, { entityId: contentId },
    ] });
    const removed = await collection.deleteOne({ _id: contentObjectId });
    if (!removed.deletedCount) throw new NotFoundException('Content was already removed');
    await this.audit.log({
      userId: String(item.ownerId || item.creatorId || item.createdBy || item.userId || ''),
      action: 'ADMIN_CONTENT_PERMANENT_DELETE',
      category: 'CONTENT_MODERATION',
      metadata: {
        contentId, contentKind: kind, adminId: String(req.user?.adminId || req.user?.sub || ''),
        adminName, reason, deletedAt: new Date().toISOString(),
        deletedComments: relatedComments.deletedCount, deletedReports: relatedReports.deletedCount,
      },
      status: 'SUCCESS',
    });
    return { success: true, permanentlyDeleted: true, contentId, notification, deletedComments: relatedComments.deletedCount, deletedReports: relatedReports.deletedCount };
  }

}