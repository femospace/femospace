import { Injectable, ForbiddenException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { PasswordValidator } from '../common/utils/password-validator';
import { UsersService } from '../users/users.service';
import { SecurityService } from '../security/security.service';
import { AuditService } from '../audit/audit.service';
import { CreateUserDto } from '../users/dto/create-user.dto';
import { LoginDto } from './dto/login.dto';
import { LoginIdentifierDto } from './dto/login-identifier.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { getIdentifierQueryFilter, validateIdentifier } from './utils/identifier.utils';

@Injectable()
export class AuthService {
    constructor(
        private usersService: UsersService,
        private jwtService: JwtService,
        private configService: ConfigService,
        private securityService: SecurityService,
        private auditService: AuditService,
        private notificationsService: NotificationsService,
    ) { }


    private async assertAccountAllowed(user: any) {
        if (user.status === 'deleted') throw new ForbiddenException('This FemoSpace account has been permanently deleted.');
        if (!['banned', 'suspended', 'blocked'].includes(user.status)) return;
        const expiresAt = user.accountRestriction?.expiresAt ? new Date(user.accountRestriction.expiresAt) : null;
        if (expiresAt && expiresAt.getTime() <= Date.now()) {
            await this.usersService.update(user._id.toString(), { status: 'active', accountRestriction: null } as any);
            user.status = 'active';
            user.accountRestriction = null;
            return;
        }
        const label = user.status === 'banned' ? 'temporarily banned' : user.status === 'suspended' ? 'suspended' : 'blocked';
        throw new ForbiddenException('Your account is ' + label + (expiresAt ? ' until ' + expiresAt.toISOString() : '') +
            (user.accountRestriction?.reason ? '. Reason: ' + user.accountRestriction.reason : ''));
    }

    async register(createUserDto: CreateUserDto) {
        throw new ForbiddenException('Please use the email-verified registration process.');
        const hash = await argon2.hash(createUserDto.password);
        const user = await this.usersService.create(createUserDto, hash);

        const tokens = await this.getTokens(user._id.toString(), user.email, user.roles || ['user']);
        await this.updateRefreshToken(user._id.toString(), tokens.refresh_token);

        return {
            ...tokens,
            user: {
                id: user._id,
                femoId: user.femoId,
                femoMail: user.femoMail,
                email: user.email,
                username: user.username,
                profile: user.profile,
                birthday: user.profile?.birthday,
                gender: user.profile?.gender,
                country: user.profile?.country,
                bio: user.profile?.bio,
                city: user.profile?.city,
                createdAt: user.createdAt,
                isOnboardingCompleted: user.isOnboardingCompleted,
                isEmailVerified: user.isEmailVerified,
                isPhoneVerified: user.isPhoneVerified,
                avatarUrl: user.profile.avatarUrl,
                firstName: user.profile.firstName,
                lastName: user.profile.lastName,
                isUnder18: user.isUnder18,
                roles: user.roles || ['user'],
            },
        };
    }

    async login(loginDto: LoginDto, context: { ipAddress: string; userAgent: string; deviceId: string }) {
        const user = await this.usersService.findByEmail(loginDto.email);
        if (!user) {
            await this.auditService.log({ action: 'LOGIN_ATTEMPT', category: 'AUTH', status: 'FAILURE', metadata: { email: loginDto.email }, ...context });
            throw new ForbiddenException('Invalid credentials');
        }

        const passwordMatches = await argon2.verify(user.passwordHash, loginDto.password);
        if (!passwordMatches) {
            await this.auditService.log({ userId: user._id.toString(), action: 'LOGIN_ATTEMPT', category: 'AUTH', status: 'FAILURE', ...context });
            throw new ForbiddenException('Invalid credentials');
        }
        if (!user.isEmailVerified) {
            await this.auditService.log({ userId: user._id.toString(), action: 'LOGIN_ATTEMPT_EMAIL_UNVERIFIED', category: 'AUTH', status: 'FAILURE', ...context });
            throw new ForbiddenException('Email not verified. Please verify your email before logging in.');
        }

        await this.assertAccountAllowed(user);

        // Assess risk before proceeding
        const risk = await this.securityService.assessRisk(user._id.toString(), context);
        if (risk.action === 'BLOCK') {
            await this.auditService.log({ userId: user._id.toString(), action: 'LOGIN_BLOCKED', category: 'SECURITY', metadata: { risk }, ...context });
            throw new ForbiddenException('Access blocked due to security risk');
        }

        // If MFA enabled, return challenge instead of tokens
        if (user.security.mfaEnabled) {
            return {
                mfaRequired: true,
                userId: user._id.toString(),
            };
        }

        const tokens = await this.getTokens(user._id.toString(), user.email, user.roles || ['user']);

        // Save session
        await this.securityService.createSession({
            userId: user._id.toString(),
            deviceId: context.deviceId,
            ipAddress: context.ipAddress,
            userAgent: context.userAgent,
            refreshTokenHash: tokens.refresh_token,
            expiresInDays: 7
        });

        await this.auditService.log({ userId: user._id.toString(), action: 'LOGIN_SUCCESS', category: 'AUTH', status: 'SUCCESS', ...context });

        return {
            ...tokens,
            user: {
                id: user._id,
                femoId: user.femoId,
                femoMail: user.femoMail,
                email: user.email,
                username: user.username,
                profile: user.profile,
                birthday: user.profile?.birthday,
                gender: user.profile?.gender,
                country: user.profile?.country,
                bio: user.profile?.bio,
                city: user.profile?.city,
                createdAt: user.createdAt,
                mfaEnabled: user.security.mfaEnabled,
                isOnboardingCompleted: user.isOnboardingCompleted,
                isEmailVerified: user.isEmailVerified,
                isPhoneVerified: user.isPhoneVerified,
                avatarUrl: user.profile.avatarUrl,
                firstName: user.profile.firstName,
                lastName: user.profile.lastName,
                isUnder18: user.isUnder18,
                roles: user.roles || ['user'],
            },
        };
    }

    async logout(userId: string) {
        await this.usersService.update(userId, { 'security.refreshTokenHash': null } as any);
    }

    async loginMfa(userId: string, token: string, context: { ipAddress: string; userAgent: string; deviceId: string }) {
        const user = await this.usersService.findById(userId);
        if (!user || !user.security.mfaSecret) {
            throw new ForbiddenException('Invalid request');
        }
        await this.assertAccountAllowed(user);

        const isValid = await this.securityService.verifyMfaToken(token, user.security.mfaSecret);
        if (!isValid) {
            await this.auditService.log({ userId, action: 'MFA_VERIFY_FAILURE', category: 'AUTH', status: 'FAILURE', ...context });
            throw new ForbiddenException('Invalid MFA code');
        }

        const tokens = await this.getTokens(user._id.toString(), user.email, user.roles || ['user']);

        await this.securityService.createSession({
            userId: user._id.toString(),
            deviceId: context.deviceId,
            ipAddress: context.ipAddress,
            userAgent: context.userAgent,
            refreshTokenHash: tokens.refresh_token,
            expiresInDays: 7
        });

        await this.auditService.log({ userId: user._id.toString(), action: 'LOGIN_SUCCESS_MFA', category: 'AUTH', status: 'SUCCESS', ...context });

        return {
            ...tokens,
            user: {
                id: user._id,
                femoId: user.femoId,
                femoMail: user.femoMail,
                email: user.email,
                username: user.username,
                profile: user.profile,
                birthday: user.profile?.birthday,
                gender: user.profile?.gender,
                country: user.profile?.country,
                bio: user.profile?.bio,
                city: user.profile?.city,
                createdAt: user.createdAt,
                mfaEnabled: user.security.mfaEnabled,
                isOnboardingCompleted: user.isOnboardingCompleted,
                isEmailVerified: user.isEmailVerified,
                isPhoneVerified: user.isPhoneVerified,
                avatarUrl: user.profile.avatarUrl,
                firstName: user.profile.firstName,
                lastName: user.profile.lastName,
                isUnder18: user.isUnder18,
                roles: user.roles || ['user'],
            },
        };
    }

    async refreshTokens(rt: string) {
        try {
            const payload = await this.jwtService.verifyAsync(rt, {
                secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
            });

            const user = await this.usersService.findById(payload.sub);
            if (!user || !user.security.refreshTokenHash) throw new ForbiddenException('Access Denied');
            await this.assertAccountAllowed(user);

            const rtMatches = await argon2.verify(user.security.refreshTokenHash, rt);
            if (!rtMatches) throw new ForbiddenException('Access Denied'); // Reuse detection implied here if hash is different

            const tokens = await this.getTokens(user._id.toString(), user.email, user.roles || ['user']);
            await this.updateRefreshToken(user._id.toString(), tokens.refresh_token);

            return tokens;
        } catch (e) {
            throw new ForbiddenException('Access Denied');
        }
    }

    async updateRefreshToken(userId: string, rt: string) {
        const hash = await argon2.hash(rt);
        await this.usersService.update(userId, { 'security.refreshTokenHash': hash } as any);
    }

    async getTokens(userId: string, email: string, roles: string[] = ['user']) {
        const [at, rt] = await Promise.all([
            this.jwtService.signAsync(
                { sub: userId, email, roles: Array.isArray(roles) ? roles : ['user'] },
                {
                    secret: this.configService.get('JWT_ACCESS_SECRET'),
                    expiresIn: '15m',
                },
            ),
            this.jwtService.signAsync(
                { sub: userId, email, roles: Array.isArray(roles) ? roles : ['user'] },
                {
                    secret: this.configService.get('JWT_REFRESH_SECRET'),
                    expiresIn: '7d',
                },
            ),
        ]);

        return {
            access_token: at,
            refresh_token: rt,
        };
    }

    private async findPasswordResetUser(identifier: string) {
        const value = String(identifier || '').trim().toLowerCase();
        if (!value) return null;
        if (/^\d+$/.test(value)) return this.usersService.findByIdentifier({ femoId: Number(value) });
        if (value.endsWith('@femo.com')) return this.usersService.findByIdentifier({ femoMail: value });
        return this.usersService.findByEmail(value);
    }

    async forgotPassword(email: string) {
        return this.requestPasswordReset(email);
    }

    async requestPasswordReset(identifier: string) {
        const user = await this.findPasswordResetUser(identifier);
        // Always return the same response to avoid account enumeration.
        if (!user || !user.isEmailVerified) return { success: true };
        if (user.passwordResetLastSentAt && Date.now() - new Date(user.passwordResetLastSentAt).getTime() < 60_000) {
            return { success: true };
        }

        const apiKey = this.configService.get<string>('RESEND_API_KEY');
        const from = this.configService.get<string>('RESEND_FROM_EMAIL');
        if (!apiKey || !from) throw new BadRequestException('Email service is not configured');
        const code = randomInt(100000, 1000000).toString();
        const response = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                from,
                to: [user.email],
                subject: 'Reset your FemoSpace password',
                html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:28px;color:#202124"><h2>Password reset</h2><p>Use this one-time code to reset your FemoSpace password:</p><div style="font-size:32px;font-weight:700;letter-spacing:8px;padding:18px;background:#f3f4f6;border-radius:10px;text-align:center">${code}</div><p>This code expires in 10 minutes. If you did not request this, ignore this email.</p></div>`,
            }),
        });
        if (!response.ok) {
            const detail = await response.text();
            throw new BadRequestException(`Could not send password reset email: ${response.status} ${detail.slice(0, 180)}`);
        }

        await this.usersService.update(user._id.toString(), {
            passwordResetCodeHash: createHash('sha256').update(code).digest('hex'),
            passwordResetExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
            passwordResetAttempts: 0,
            passwordResetVerifiedAt: null,
            passwordResetLastSentAt: new Date(),
        } as any);
        return { success: true };
    }

    async verifyPasswordResetCode(identifier: string, code: string) {
        const user = await this.findPasswordResetUser(identifier);
        if (!user || !user.passwordResetCodeHash || !user.passwordResetExpiresAt) {
            throw new BadRequestException('Invalid or expired verification code');
        }
        if (new Date(user.passwordResetExpiresAt).getTime() <= Date.now()) {
            throw new BadRequestException('Verification code expired. Request a new one.');
        }
        if ((user.passwordResetAttempts || 0) >= 5) {
            throw new BadRequestException('Too many attempts. Request a new code.');
        }
        const codeText = String(code || '');
        const suppliedHash = createHash('sha256').update(codeText).digest();
        const expectedHash = Buffer.from(user.passwordResetCodeHash, 'hex');
        const hashMatches = expectedHash.length === suppliedHash.length && timingSafeEqual(suppliedHash, expectedHash);
        if (!/^\d{6}$/.test(codeText) || !hashMatches) {
            await this.usersService.update(user._id.toString(), {
                passwordResetAttempts: (user.passwordResetAttempts || 0) + 1,
            } as any);
            throw new BadRequestException('Invalid verification code');
        }
        await this.usersService.update(user._id.toString(), { passwordResetVerifiedAt: new Date() } as any);
        return { success: true, message: 'Code verified' };
    }

    async resetPassword(identifier: string, code: string, newPassword: string) {
        const user = await this.findPasswordResetUser(identifier);
        if (!user || !user.passwordResetCodeHash || !user.passwordResetExpiresAt || !user.passwordResetVerifiedAt) {
            throw new BadRequestException('Password reset authorization expired. Request a new code.');
        }
        const resetCode = String(code || '');
        const suppliedResetHash = createHash('sha256').update(resetCode).digest();
        const expectedResetHash = Buffer.from(user.passwordResetCodeHash, 'hex');
        const resetCodeMatches = /^\d{6}$/.test(resetCode) &&
            expectedResetHash.length === suppliedResetHash.length &&
            timingSafeEqual(suppliedResetHash, expectedResetHash);
        if (!resetCodeMatches ||
            Date.now() - new Date(user.passwordResetVerifiedAt).getTime() > 10 * 60 * 1000 ||
            new Date(user.passwordResetExpiresAt).getTime() <= Date.now()) {
            throw new BadRequestException('Password reset authorization expired. Request a new code.');
        }
        if (!PasswordValidator.isValid(newPassword)) {
            throw new BadRequestException(PasswordValidator.getValidationMessage());
        }
        const passwordHash = await argon2.hash(newPassword);
        await this.usersService.update(user._id.toString(), {
            passwordHash,
            'security.refreshTokenHash': null,
            'security.passwordChangedAt': new Date(),
            'security.loginAttempts': 0,
            'security.lockoutUntil': null,
            passwordResetCodeHash: null,
            passwordResetExpiresAt: null,
            passwordResetAttempts: 0,
            passwordResetVerifiedAt: null,
            passwordResetLastSentAt: null,
        } as any);
        return { success: true, message: 'Password reset successfully' };
    }

    /**
     * NEW LOGIN METHOD: Femo Space - Login with Femo ID or Femo Mail
     * 
     * Supports:
     * - Numeric femoId (e.g., 1000021)
     * - Femo Mail (e.g., ushan@femo.com)
     * 
     * Validates:
     * - Email must be verified before login
     * - Password must match bcrypt hash
     * - Implements rate limiting & brute-force protection
     */
    async loginWithIdentifier(
        loginDto: LoginIdentifierDto,
        context: { ipAddress: string; userAgent: string; deviceId: string },
    ) {
        // 1) Validate identifier format
        const validationResult = validateIdentifier(loginDto.identifier);
        if (!validationResult.valid) {
            throw new BadRequestException(validationResult.error);
        }

        // 2) Get MongoDB query filter based on identifier type
        const queryFilter = getIdentifierQueryFilter(loginDto.identifier);
        if (!queryFilter) {
            throw new BadRequestException('Invalid identifier format');
        }

        // 3) Find user by femoId or femoMail
        const user = await this.usersService.findByIdentifier(queryFilter);
        if (!user) {
            // Generic error for security (don't reveal if user exists)
            await this.auditService.log({
                action: 'LOGIN_ATTEMPT',
                category: 'AUTH',
                status: 'FAILURE',
                metadata: { identifier: loginDto.identifier },
                ...context,
            });
            throw new ForbiddenException('Invalid identifier or password');
        }

        await this.assertAccountAllowed(user);

        // Email verification is mandatory before issuing a session or token.
        if (!user.isEmailVerified) {
            await this.auditService.log({
                userId: user._id.toString(),
                action: 'LOGIN_ATTEMPT_EMAIL_UNVERIFIED',
                category: 'AUTH',
                status: 'FAILURE',
                ...context,
            });
            throw new ForbiddenException('Email not verified. Please verify your email before logging in.');
        }

        // 5) Check rate limiting / brute-force protection
        if (user.security.lockoutUntil && new Date() < new Date(user.security.lockoutUntil)) {
            await this.auditService.log({
                userId: user._id.toString(),
                action: 'LOGIN_ATTEMPT_LOCKED',
                category: 'SECURITY',
                status: 'FAILURE',
                ...context,
            });
            throw new ForbiddenException('Account temporarily locked due to multiple failed login attempts');
        }

        // 6) Verify password
        const passwordMatches = await argon2.verify(user.passwordHash, loginDto.password);
        if (!passwordMatches) {
            // Increment failed attempts
            const newAttempts = (user.security.loginAttempts || 0) + 1;
            const lockoutUntil = newAttempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null; // 15 min lockout

            await this.usersService.update(user._id.toString(), {
                'security.loginAttempts': newAttempts,
                'security.lockoutUntil': lockoutUntil,
            } as any);

            await this.auditService.log({
                userId: user._id.toString(),
                action: 'LOGIN_ATTEMPT',
                category: 'AUTH',
                status: 'FAILURE',
                metadata: { attemptNumber: newAttempts },
                ...context,
            });

            throw new ForbiddenException('Invalid identifier or password');
        }

        // 7) Assess security risk
        const risk = await this.securityService.assessRisk(user._id.toString(), context);
        if (risk.action === 'BLOCK') {
            await this.auditService.log({
                userId: user._id.toString(),
                action: 'LOGIN_BLOCKED',
                category: 'SECURITY',
                metadata: { risk },
                ...context,
            });
            throw new ForbiddenException('Access blocked due to security risk');
        }

        // 8) Reset failed attempts on successful login
        await this.usersService.update(user._id.toString(), {
            'security.loginAttempts': 0,
            'security.lockoutUntil': null,
            'security.lastLoginAt': new Date(),
            'security.lastLoginIp': context.ipAddress,
        } as any);

        // 9) Check if MFA is enabled
        if (user.security.mfaEnabled) {
            await this.auditService.log({
                userId: user._id.toString(),
                action: 'LOGIN_MFA_REQUIRED',
                category: 'AUTH',
                status: 'SUCCESS',
                ...context,
            });
            return {
                mfaRequired: true,
                userId: user._id.toString(),
                identifier: loginDto.identifier,
            };
        }

        // 10) Generate tokens
        const tokens = await this.getTokens(user._id.toString(), user.email, user.roles || ['user']);

        // 11) Create session
        await this.securityService.createSession({
            userId: user._id.toString(),
            deviceId: context.deviceId,
            ipAddress: context.ipAddress,
            userAgent: context.userAgent,
            refreshTokenHash: tokens.refresh_token,
            expiresInDays: 7,
        });

        // 12) Log successful login
        await this.auditService.log({
            userId: user._id.toString(),
            action: 'LOGIN_SUCCESS',
            category: 'AUTH',
            status: 'SUCCESS',
            metadata: { femoId: user.femoId, femoMail: user.femoMail },
            ...context,
        });

        await this.notificationsService.createNotification({
            userId: user._id.toString(), type: 'login', category: 'system', title: 'New sign-in',
            message: 'Your Femo Space account was signed in successfully.', priority: 'high',
        });

        // 13) Return response
        return {
            ...tokens,
            user: {
                id: user._id,
                femoId: user.femoId,
                femoMail: user.femoMail,
                email: user.email,
                username: user.username,
                mfaEnabled: user.security.mfaEnabled,
                isOnboardingCompleted: user.isOnboardingCompleted,
                isEmailVerified: user.isEmailVerified,
                isPhoneVerified: user.isPhoneVerified,
                profile: user.profile,
                birthday: user.profile?.birthday,
                gender: user.profile?.gender,
                country: user.profile?.country,
                bio: user.profile?.bio,
                city: user.profile?.city,
                createdAt: user.createdAt,
                avatarUrl: user.profile?.avatarUrl,
                firstName: user.profile?.firstName,
                lastName: user.profile?.lastName,
                isUnder18: user.isUnder18,
                roles: user.roles || ['user'],
            },
        };
    }
}
