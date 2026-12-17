import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
    constructor(config: ConfigService, @InjectModel(User.name) private readonly users: Model<UserDocument>) {
        super({
            jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
            ignoreExpiration: false,
            secretOrKey: config.get<string>('JWT_ACCESS_SECRET') || 'secretKey',
        });
    }

    async validate(payload: any) {
        // The dedicated Super Admin and personnel tokens are not end-user accounts.
        if (payload.adminRole || payload.sub === 'femospace-super-admin' || !Types.ObjectId.isValid(String(payload.sub || ''))) {
            return { userId: payload.sub, sub: payload.sub, email: payload.email, roles: Array.isArray(payload.roles) ? payload.roles : ['user'], adminRole: payload.adminRole, adminId: payload.adminId, firstName: payload.firstName, lastName: payload.lastName, serviceNumber: payload.serviceNumber, department: payload.department, jobTitle: payload.jobTitle };
        }
        const user = await this.users.findById(payload.sub).select('status accountRestriction').lean().exec();
        if (!user || user.status === 'deleted') throw new UnauthorizedException('This FemoSpace account is unavailable');
        const restriction: any = user.accountRestriction;
        if (restriction?.expiresAt && new Date(restriction.expiresAt).getTime() <= Date.now()) {
            await this.users.updateOne({ _id: payload.sub, status: { $in: ['banned', 'suspended', 'blocked'] } }, { $set: { status: 'active', accountRestriction: null } }).exec();
            return { userId: payload.sub, sub: payload.sub, email: payload.email, roles: Array.isArray(payload.roles) ? payload.roles : ['user'], adminRole: payload.adminRole, adminId: payload.adminId, firstName: payload.firstName, lastName: payload.lastName, serviceNumber: payload.serviceNumber, department: payload.department, jobTitle: payload.jobTitle };
        }
        if (['banned', 'suspended', 'blocked'].includes(user.status)) {
            const label = user.status === 'banned' ? 'temporarily banned' : user.status === 'suspended' ? 'suspended' : 'blocked';
            throw new UnauthorizedException('Your account is ' + label + (restriction?.expiresAt ? ' until ' + new Date(restriction.expiresAt).toISOString() : ''));
        }
        return { userId: payload.sub, email: payload.email, roles: Array.isArray(payload.roles) ? payload.roles : ['user'], adminRole: payload.adminRole, adminId: payload.adminId, serviceNumber: payload.serviceNumber };
    }
}
