import {
    Injectable,
    BadRequestException,
    ConflictException,
    InternalServerErrorException,
    Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User, UserDocument } from '../users/schemas/user.schema';
import { CreateStep1Dto } from './dto/create-step1.dto';
import { CreateStep2Dto } from './dto/create-step2.dto';
import { CreateStep3Dto } from './dto/create-step3.dto';
import { PasswordValidator } from '../common/utils/password-validator';
import { FemoIdGenerator } from '../common/utils/femo-id-generator';
import { FemoMailUtils } from '../common/utils/femo-mail.utils';
import * as argon2 from 'argon2';
import { ConfigService } from '@nestjs/config';
import { createHash, randomInt, randomBytes, timingSafeEqual } from 'crypto';
import { RegistrationSessionRecord, RegistrationSessionDocument } from './schemas/registration-session.schema';

@Injectable()
export class RegistrationService {
    private readonly logger = new Logger(RegistrationService.name);
    private readonly SESSION_EXPIRY_MS = 30 * 60 * 1000;

    constructor(
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        @InjectModel(RegistrationSessionRecord.name) private sessionModel: Model<RegistrationSessionDocument>,
        private readonly configService: ConfigService,
    ) { }

    async processStep1(dto: CreateStep1Dto): Promise<{ sessionToken: string }> {
        const birthDate = new Date(dto.birthday);
        if (Number.isNaN(birthDate.getTime())) throw new BadRequestException('Invalid birthday');
        const today = new Date();
        let age = today.getFullYear() - birthDate.getFullYear();
        const monthDiff = today.getMonth() - birthDate.getMonth();
        if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) age--;
        if (age < 13) throw new BadRequestException('You must be at least 13 years old to register');

        const sessionToken = this.generateSessionToken();
        await this.sessionModel.create({
            sessionToken,
            step1Data: dto,
            expiresAt: new Date(Date.now() + this.SESSION_EXPIRY_MS),
            emailOtpAttempts: 0,
            emailVerified: false,
        });
        return { sessionToken };
    }

    async processStep2(sessionToken: string, dto: CreateStep2Dto): Promise<{ sessionToken: string; emailVerificationRequired: boolean; message: string }> {
        const session = await this.validateSession(sessionToken);
        const email = String(dto.email || '').trim().toLowerCase();
        if (!this.isValidEmail(email)) throw new BadRequestException('Invalid email format');
        if (await this.userModel.findOne({ email }).exec()) throw new ConflictException('Email already registered');
        if (!PasswordValidator.passwordsMatch(dto.password, dto.confirmPassword)) throw new BadRequestException('Passwords do not match');
        if (!PasswordValidator.isValid(dto.password)) throw new BadRequestException(PasswordValidator.getValidationMessage());
        if (!dto.termsAccepted || !dto.privacyAccepted) throw new BadRequestException('You must accept Terms & Conditions and Privacy Policy');

        // Never persist a plaintext password in the registration session.
        session.step2Data = {
            email,
            passwordHash: await argon2.hash(dto.password),
            country: dto.country,
            termsAccepted: dto.termsAccepted,
            privacyAccepted: dto.privacyAccepted,
        };
        session.emailVerified = false;
        await this.sendRegistrationOtp(session, email);
        return { sessionToken, emailVerificationRequired: true, message: 'Verification code sent to your email' };
    }

    async verifyRegistrationEmail(sessionToken: string, code: string) {
        const session = await this.validateSession(sessionToken);
        if (!session.step2Data?.email || !session.emailOtpHash || !session.emailOtpExpiresAt) {
            throw new BadRequestException('Request a new verification code');
        }
        if (session.emailOtpExpiresAt.getTime() <= Date.now()) {
            throw new BadRequestException('Verification code expired. Request a new one.');
        }
        if (!/^\d{6}$/.test(String(code || ''))) throw new BadRequestException('Enter the 6-digit code');
        if ((session.emailOtpAttempts || 0) >= 5) throw new BadRequestException('Too many attempts. Request a new code.');

        const supplied = createHash('sha256').update(String(code)).digest();
        const expected = Buffer.from(session.emailOtpHash, 'hex');
        const matches = expected.length === supplied.length && timingSafeEqual(supplied, expected);
        if (!matches) {
            session.emailOtpAttempts = (session.emailOtpAttempts || 0) + 1;
            await session.save();
            throw new BadRequestException('Incorrect verification code');
        }

        session.emailVerified = true;
        session.emailOtpHash = undefined;
        session.emailOtpExpiresAt = undefined;
        await session.save();

        // Confirm the verification flag was actually persisted before telling
        // the client it may proceed to account finalization.
        const persistedSession = await this.sessionModel
            .findOne({ sessionToken })
            .select('emailVerified')
            .lean()
            .exec();
        if (persistedSession?.emailVerified !== true) {
            throw new InternalServerErrorException('Email verification could not be saved. Please try again.');
        }

        this.logger.log(`Registration email verified for ${session.step2Data.email}`);
        return { success: true, emailVerified: true, message: 'Email verified successfully' };
    }

    async resendRegistrationOtp(sessionToken: string) {
        const session = await this.validateSession(sessionToken);
        const email = session.step2Data?.email;
        if (!email) throw new BadRequestException('Complete account details first');
        if (session.emailVerified) return { success: true, message: 'Email already verified' };
        if (session.emailOtpLastSentAt && Date.now() - session.emailOtpLastSentAt.getTime() < 60_000) {
            throw new BadRequestException('Please wait 60 seconds before requesting another code');
        }
        await this.sendRegistrationOtp(session, email);
        return { success: true, message: 'A new verification code has been sent' };
    }

    private async sendRegistrationOtp(session: RegistrationSessionDocument, email: string) {
        const apiKey = this.configService.get<string>('RESEND_API_KEY');
        const from = this.configService.get<string>('RESEND_FROM_EMAIL');
        if (!apiKey || !from) throw new InternalServerErrorException('Email service is not configured');
        const code = randomInt(100000, 1000000).toString();
        const response = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                from,
                to: [email],
                subject: 'Your FemoSpace verification code',
                html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:28px;color:#202124"><h2>Verify your email</h2><p>Use this 6-digit code to complete your FemoSpace registration:</p><div style="font-size:32px;font-weight:700;letter-spacing:8px;padding:18px;background:#f3f4f6;border-radius:10px;text-align:center">${code}</div><p>This code expires in 10 minutes. If you did not request it, you can ignore this email.</p></div>`,
            }),
        });
        if (!response.ok) {
            const detail = await response.text();
            this.logger.error(`Resend email request failed: ${response.status} ${detail.slice(0, 300)}`);
            throw new InternalServerErrorException('Could not send verification email. Please try again later.');
        }
        session.emailOtpHash = createHash('sha256').update(code).digest('hex');
        session.emailOtpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
        session.emailOtpAttempts = 0;
        session.emailOtpLastSentAt = new Date();
        await session.save();
    }

    async processStep3(sessionToken: string, dto: CreateStep3Dto): Promise<any> {
        const session = await this.validateSession(sessionToken);
        const step1 = session.step1Data;
        const step2 = session.step2Data;
        if (!step2) throw new BadRequestException('Step 2 data is missing. Please complete Step 2 first.');
        if (!session.emailVerified) throw new BadRequestException('Please verify your email before completing registration');

        const femoMail = FemoMailUtils.formatEmail(dto.femoMailName);
        if (!FemoMailUtils.isValidFormat(femoMail)) throw new BadRequestException('Invalid Femo Mail format');
        if (await this.userModel.findOne({ femoMail }).exec()) throw new ConflictException('This Femo Mail is already taken');

        const userCount = await this.userModel.countDocuments();
        const femoId = FemoIdGenerator.generate(userCount);
        const username = step2.email.split('@')[0];
        const user = new this.userModel({
            femoId,
            email: step2.email,
            passwordHash: step2.passwordHash,
            username,
            femoMail,
            profile: {
                firstName: step1.firstName,
                lastName: step1.lastName,
                birthday: new Date(step1.birthday),
                gender: step1.gender,
                country: step2.country,
            },
            phone: dto.phoneCountryCode ? {
                countryCode: dto.phoneCountryCode,
                number: dto.phoneNumber,
                verified: false,
            } : null,
            termsAccepted: step2.termsAccepted,
            privacyAccepted: step2.privacyAccepted,
            isEmailVerified: true,
            isPhoneVerified: false,
        });
        await user.save();

        // Welcome email is best-effort: an email-provider outage must never undo
        // a successfully verified registration or prevent the user from signing in.
        await this.sendWelcomeEmail(user);

        await this.sessionModel.deleteOne({ sessionToken });
        this.logger.log(`User registered successfully: ${user._id} (Femo ID: ${femoId})`);
        return {
            success: true,
            userId: user._id,
            femoId: user.femoId,
            femoMail: user.femoMail,
            message: 'Registration completed successfully',
        };
    }

    private async sendWelcomeEmail(user: UserDocument): Promise<void> {
        if (user.welcomeEmailSentAt) return;

        const apiKey = this.configService.get<string>('RESEND_API_KEY');
        const from = this.configService.get<string>('RESEND_FROM_EMAIL');
        if (!apiKey || !from) {
            this.logger.warn(`Welcome email skipped for user ${user._id}: Resend is not configured`);
            return;
        }

        const firstName = String(user.profile?.firstName || 'there').trim();
        const fullName = [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ').trim() || firstName;
        const safeName = this.escapeHtml(fullName);
        const safeFemoId = this.escapeHtml(String(user.femoId));
        const safeFemoMail = this.escapeHtml(user.femoMail);
        const safeUsername = this.escapeHtml(user.username);
        const configuredWebsiteUrl = (this.configService.get<string>('FRONTEND_URL') || 'https://femospace.space').replace(/\/+$/, '');
        const websiteUrl = /^https:\/\//i.test(configuredWebsiteUrl) ? configuredWebsiteUrl : 'https://femospace.space';
        const safeWebsiteUrl = this.escapeHtml(websiteUrl);
        const subjectName = firstName.replace(/[\r\n]+/g, ' ').slice(0, 80);
        const subject = `Welcome to FemoSpace, ${subjectName} — your digital identity is ready`;

        const text = `Hi ${fullName},

Welcome to FemoSpace! Your email has been verified and your account is ready.

YOUR FEMOSPACE IDENTITY
Name: ${fullName}
Femo ID: ${user.femoId}
Femo Mail: ${user.femoMail}
Username: @${user.username}

You can share your name, Femo ID, Femo Mail and your FemoSpace profile with customers, colleagues, friends and business contacts so they can find and connect with you. Femo Mail is your FemoSpace identity; it is not your private sign-in email address.

WHAT YOU CAN DO ON FEMOSPACE
• Build a profile that represents you, your work or your brand.
• Publish posts and updates to introduce your ideas, services and work.
• Follow people, creators and businesses and grow your network.
• Connect and communicate with other members using FemoSpace messaging and Femo Mail.
• Explore creator and VIP features as you become eligible.

For business owners and professionals, FemoSpace can help you present your identity, share updates and build relationships in one social space. Keep your profile current and share its link when introducing your business.

Visit: ${websiteUrl}

A quick security reminder: never share your password or email verification codes.

Welcome aboard,
The FemoSpace Team
FemoSpace — a platform by SS Corporate Inc.`;

        const html = `
<div style="margin:0;padding:32px 14px;background:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#172033">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #e5eaf2">
    <div style="padding:30px 28px;background:linear-gradient(120deg,#101b3b,#263f83);color:#ffffff">
      <div style="font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#b9ccff">Your digital identity starts here</div>
      <h1 style="margin:12px 0 8px;font-size:30px;line-height:1.2">Welcome to FemoSpace</h1>
      <p style="margin:0;color:#e0e9ff;font-size:16px">Your email is verified. Your FemoSpace account is ready.</p>
    </div>
    <div style="padding:28px">
      <p style="font-size:16px;line-height:1.6">Hi <strong>${safeName}</strong>,</p>
      <p style="font-size:15px;line-height:1.7;color:#46536a">Thanks for joining FemoSpace — a place to build your digital identity, share what matters and connect with people, creators and businesses.</p>
      <div style="padding:20px;border:1px solid #dbe5f5;border-radius:14px;background:#f7f9fe">
        <h2 style="margin:0 0 14px;font-size:18px;color:#172b59">Your FemoSpace identity</h2>
        <p style="margin:8px 0;font-size:14px"><strong>Name:</strong> ${safeName}</p>
        <p style="margin:8px 0;font-size:14px"><strong>Femo ID:</strong> <span style="font-size:18px;font-weight:700;color:#2457c5">${safeFemoId}</span></p>
        <p style="margin:8px 0;font-size:14px"><strong>Femo Mail:</strong> <span style="font-weight:700;color:#2457c5">${safeFemoMail}</span></p>
        <p style="margin:8px 0;font-size:14px"><strong>Username:</strong> @${safeUsername}</p>
      </div>
      <p style="font-size:15px;line-height:1.7;color:#46536a">Share your name, Femo ID, Femo Mail and FemoSpace profile with customers, colleagues, friends and business contacts so they can find and connect with you. Femo Mail is your FemoSpace identity — it is not your private sign-in email address.</p>
      <h2 style="font-size:19px;color:#172b59;margin:26px 0 12px">Make FemoSpace work for you</h2>
      <ul style="padding-left:20px;color:#46536a;font-size:14px;line-height:1.8">
        <li><strong>Showcase your identity:</strong> build a profile for yourself, your work or your brand.</li>
        <li><strong>Share updates:</strong> publish posts to introduce your ideas, services and work.</li>
        <li><strong>Grow your network:</strong> follow people, creators and businesses.</li>
        <li><strong>Stay connected:</strong> communicate with other members through FemoSpace messaging and Femo Mail.</li>
        <li><strong>Explore more:</strong> discover creator and VIP features as you become eligible.</li>
      </ul>
      <div style="margin:24px 0;padding:16px;border-left:4px solid #3973e8;background:#f5f8ff;color:#46536a;font-size:14px;line-height:1.7">
        <strong>For business owners and professionals</strong><br/>
        Use your profile to introduce your brand, publish business updates and build relationships. Keep your profile current and share its link when you introduce your business.
      </div>
      <div style="text-align:center;margin:28px 0 20px">
        <a href="${safeWebsiteUrl}" style="display:inline-block;padding:14px 26px;border-radius:10px;background:#2457c5;color:#ffffff;text-decoration:none;font-weight:700">Explore FemoSpace</a>
      </div>
      <p style="font-size:12px;line-height:1.6;color:#778198">Security reminder: never share your password or email verification codes.</p>
      <p style="margin-top:24px;font-size:14px;line-height:1.7;color:#46536a">Welcome aboard,<br/><strong>The FemoSpace Team</strong></p>
    </div>
    <div style="padding:18px 28px;background:#f7f9fc;border-top:1px solid #e8edf5;text-align:center;color:#7b8496;font-size:12px;line-height:1.7">
      <strong style="color:#46536a">FemoSpace</strong> — a platform by SS Corporate Inc.<br/>
      <a href="${safeWebsiteUrl}" style="color:#2457c5;text-decoration:none">femospace.space</a>
    </div>
  </div>
</div>`;

        try {
            const response = await fetch('https://api.resend.com/emails', {
                method: 'POST',
                headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ from, to: [user.email], subject, html, text }),
            });

            if (!response.ok) {
                const detail = await response.text();
                this.logger.error(`Welcome email failed for user ${user._id}: ${response.status} ${detail.slice(0, 300)}`);
                return;
            }

            await this.userModel.updateOne(
                { _id: user._id, welcomeEmailSentAt: { $exists: false } },
                { $set: { welcomeEmailSentAt: new Date() } },
            ).exec();
            this.logger.log(`Welcome email sent for user ${user._id}`);
        } catch (error) {
            this.logger.error(`Welcome email request failed for user ${user._id}: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    private escapeHtml(value: string): string {
        return value.replace(/[&<>"']/g, (character) => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;',
        }[character] || character));
    }

    async getFemoMailSuggestions(username: string): Promise<string[]> {
        const existingMails = (await this.userModel.find({}, 'femoMail').exec()).map((u) => u.femoMail);
        return FemoMailUtils.generateSuggestions(username, existingMails);
    }

    async validateFemoMailAvailability(femoMailName: string): Promise<{ available: boolean; message: string }> {
        const femoMail = FemoMailUtils.formatEmail(femoMailName);
        if (!FemoMailUtils.isValidFormat(femoMail)) return { available: false, message: 'Invalid Femo Mail format' };
        const exists = await this.userModel.findOne({ femoMail }).exec();
        return exists
            ? { available: false, message: 'This Femo Mail is already taken' }
            : { available: true, message: 'Femo Mail is available' };
    }

    async validateEmailAvailability(email: string): Promise<{ available: boolean; message: string }> {
        const normalized = String(email || '').trim().toLowerCase();
        if (!this.isValidEmail(normalized)) return { available: false, message: 'Invalid email format' };
        const exists = await this.userModel.findOne({ email: normalized }).exec();
        return exists
            ? { available: false, message: 'Email already registered' }
            : { available: true, message: 'Email is available' };
    }

    getPasswordStrength(password: string): any {
        return PasswordValidator.calculateStrength(password);
    }

    private generateSessionToken(): string {
        return `reg_${randomBytes(32).toString('hex')}`;
    }

    private async validateSession(sessionToken: string): Promise<RegistrationSessionDocument> {
        if (!sessionToken) throw new BadRequestException('Session token is required');
        const session = await this.sessionModel.findOne({ sessionToken }).exec();
        if (!session) throw new BadRequestException('Invalid or expired session token');
        if (session.expiresAt.getTime() <= Date.now()) {
            await this.sessionModel.deleteOne({ sessionToken });
            throw new BadRequestException('Session expired. Please restart registration');
        }
        return session;
    }

    private isValidEmail(email: string): boolean {
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    }
}
