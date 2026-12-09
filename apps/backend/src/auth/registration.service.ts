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
            createdAt: new Date(),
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
        return { success: true, message: 'Email verified successfully' };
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
