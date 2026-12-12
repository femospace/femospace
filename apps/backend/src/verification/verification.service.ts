import { BadRequestException, Injectable, InternalServerErrorException, ServiceUnavailableException, HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { User, UserDocument } from '../users/schemas/user.schema';
import { VerificationOtp } from './schemas/verification-otp.schema';
import { VerificationRequest } from '../admin/schemas/verification-request.schema';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class VerificationService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(VerificationOtp.name) private readonly otps: Model<any>,
    @InjectModel(VerificationRequest.name) private readonly requests: Model<any>,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  private hash(code: string) {
    const pepper = this.config.get<string>('JWT_ACCESS_SECRET') || '';
    return createHash('sha256').update(pepper + ':' + code).digest('hex');
  }

  async getStatus(userId: string) {
    const user: any = await this.users.findById(userId).select('email isEmailVerified phone isPhoneVerified').lean().exec();
    if (!user) throw new BadRequestException('User not found');
    const [emailRequest, phoneRequest, kycRequest] = await Promise.all([
      this.requests.findOne({ userId, verificationType: 'EMAIL' }).sort({ createdAt: -1 }).lean().exec(),
      this.requests.findOne({ userId, verificationType: 'PHONE' }).sort({ createdAt: -1 }).lean().exec(),
      this.requests.findOne({ userId, verificationType: 'KYC' }).sort({ createdAt: -1 }).lean().exec(),
    ]);
    return {
      email: { address: user.email, verified: !!user.isEmailVerified, requestStatus: emailRequest?.status || 'NOT_REQUESTED' },
      phone: { countryCode: user.phone?.countryCode || '', number: user.phone?.number || '', verified: !!(user.isPhoneVerified || user.phone?.verified), requestStatus: phoneRequest?.status || 'NOT_REQUESTED' },
      kyc: { requestStatus: kycRequest?.status || 'NOT_REQUESTED' },
    };
  }

  private async assertRequested(userId: string, type: 'EMAIL'|'PHONE') {
    const request = await this.requests.findOne({ userId, verificationType: type, status: 'PENDING' }).lean().exec();
    if (!request) throw new BadRequestException('There is no pending admin request for this verification');
  }

  async sendEmailCode(userId: string) {
    await this.assertRequested(userId, 'EMAIL');
    const user: any = await this.users.findById(userId).select('email isEmailVerified').exec();
    if (!user) throw new BadRequestException('User not found');
    if (user.isEmailVerified) throw new BadRequestException('Email is already verified');
    const apiKey = this.config.get<string>('RESEND_API_KEY');
    const from = this.config.get<string>('RESEND_FROM_EMAIL');
    if (!apiKey || !from) throw new ServiceUnavailableException('Email provider is not configured');
    const existing = await this.otps.findOne({ userId, verificationType: 'EMAIL' }).lean().exec();
    if (existing?.lastSentAt && Date.now() - new Date(existing.lastSentAt).getTime() < 60_000) {
      throw new HttpException('Please wait 60 seconds before requesting another code', HttpStatus.TOO_MANY_REQUESTS);
    }
    const code = randomInt(100000, 1000000).toString();
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from, to: [user.email], subject: 'Your FemoSpace email verification code',
        html: '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:28px;color:#202124"><h2>Verify your FemoSpace email</h2><p>Your six-digit verification code is:</p><div style="font-size:32px;font-weight:700;letter-spacing:8px;padding:18px;background:#f3f4f6;border-radius:10px;text-align:center">' + code + '</div><p>This code expires in 10 minutes. Do not share it with anyone.</p></div>',
      }),
    });
    if (!response.ok) {
      const detail = await response.text();
      throw new InternalServerErrorException('Email provider rejected the message: ' + detail.slice(0, 180));
    }
    await this.otps.findOneAndUpdate(
      { userId, verificationType: 'EMAIL' },
      { $set: { codeHash: this.hash(code), expiresAt: new Date(Date.now() + 10 * 60_000), attempts: 0, lastSentAt: new Date(), verifiedAt: null } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).exec();
    await this.audit.log({ userId, action: 'EMAIL_OTP_SENT', category: 'VERIFICATION', metadata: { channel: 'email' }, status: 'SUCCESS' });
    return { success: true, message: 'Verification code sent to the registered email address' };
  }

  async sendPhoneCode(userId: string) {
    await this.assertRequested(userId, 'PHONE');
    const user: any = await this.users.findById(userId).select('phone isPhoneVerified').exec();
    if (!user) throw new BadRequestException('User not found');
    if (user.isPhoneVerified || user.phone?.verified) throw new BadRequestException('Phone is already verified');
    const sid = this.config.get<string>('TWILIO_ACCOUNT_SID');
    const token = this.config.get<string>('TWILIO_AUTH_TOKEN');
    const from = this.config.get<string>('TWILIO_FROM_NUMBER');
    if (!sid || !token || !from) throw new ServiceUnavailableException('SMS provider is not configured. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER to Render.');
    const digits = String(user.phone?.countryCode || '').replace(/\D/g, '') + String(user.phone?.number || '').replace(/\D/g, '');
    if (digits.length < 8) throw new BadRequestException('A valid phone number is required');
    const to = '+' + digits;
    const existing = await this.otps.findOne({ userId, verificationType: 'PHONE' }).lean().exec();
    if (existing?.lastSentAt && Date.now() - new Date(existing.lastSentAt).getTime() < 60_000) {
      throw new HttpException('Please wait 60 seconds before requesting another code', HttpStatus.TOO_MANY_REQUESTS);
    }
    const code = randomInt(100000, 1000000).toString();
    const form = new URLSearchParams({ To: to, From: from, Body: 'Your FemoSpace phone verification code is ' + code + '. It expires in 10 minutes. Do not share it.' });
    const response = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(sid) + '/Messages.json', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(sid + ':' + token).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    if (!response.ok) {
      const detail = await response.text();
      throw new InternalServerErrorException('SMS provider rejected the message: ' + detail.slice(0, 180));
    }
    await this.otps.findOneAndUpdate(
      { userId, verificationType: 'PHONE' },
      { $set: { codeHash: this.hash(code), expiresAt: new Date(Date.now() + 10 * 60_000), attempts: 0, lastSentAt: new Date(), verifiedAt: null } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).exec();
    await this.audit.log({ userId, action: 'PHONE_OTP_SENT', category: 'VERIFICATION', metadata: { channel: 'sms' }, status: 'SUCCESS' });
    return { success: true, message: 'Verification code sent by SMS' };
  }

  async verifyCode(userId: string, type: 'EMAIL'|'PHONE', code: string) {
    if (!/^\d{6}$/.test(String(code || ''))) throw new BadRequestException('Enter the six-digit code');
    const otp: any = await this.otps.findOne({ userId, verificationType: type }).exec();
    if (!otp || otp.verifiedAt) throw new BadRequestException('No active verification code. Request a new code.');
    if (otp.expiresAt.getTime() <= Date.now()) throw new BadRequestException('Verification code expired. Request a new code.');
    if (otp.attempts >= 5) throw new HttpException('Too many incorrect attempts. Request a new code later.', HttpStatus.TOO_MANY_REQUESTS);
    const supplied = Buffer.from(this.hash(String(code)), 'hex');
    const expected = Buffer.from(otp.codeHash, 'hex');
    const matches = supplied.length === expected.length && timingSafeEqual(supplied, expected);
    if (!matches) {
      otp.attempts += 1;
      await otp.save();
      await this.audit.log({ userId, action: type + '_OTP_FAILED', category: 'VERIFICATION', metadata: { attempts: otp.attempts }, status: 'FAILURE' });
      throw new BadRequestException('Incorrect verification code');
    }
    const now = new Date();
    if (type === 'EMAIL') {
      await this.users.updateOne({ _id: userId }, { $set: { isEmailVerified: true } }).exec();
    } else {
      await this.users.updateOne({ _id: userId }, { $set: { isPhoneVerified: true, 'phone.verified': true } }).exec();
    }
    await this.otps.updateOne({ _id: otp._id }, { $set: { verifiedAt: now, codeHash: 'USED' } }).exec();
    await this.requests.updateOne(
      { userId, verificationType: type, status: 'PENDING' },
      { $set: { status: 'VERIFIED', reviewedBy: 'USER_SELF_VERIFICATION', reviewedAt: now } },
    ).exec();
    await this.audit.log({ userId, action: type + '_VERIFIED', category: 'VERIFICATION', metadata: { method: 'OTP' }, status: 'SUCCESS' });
    return { success: true, status: 'VERIFIED', message: type === 'EMAIL' ? 'Email verified successfully' : 'Phone verified successfully' };
  }
}
