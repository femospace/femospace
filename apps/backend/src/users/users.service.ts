import { Injectable, ConflictException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from './schemas/user.schema';
import { CreateUserDto } from './dto/create-user.dto';
import { LegalService } from '../legal/legal.service';

@Injectable()
export class UsersService {
    constructor(
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        private legalService: LegalService,
    ) { }

    async create(createUserDto: CreateUserDto, passwordHash: string): Promise<UserDocument> {
        const existingUser = await this.userModel.findOne({ email: createUserDto.email });
        if (existingUser) throw new ConflictException('Email already exists');

        const createdUser = new this.userModel({
            email: createUserDto.email,
            passwordHash,
            profile: {
                firstName: createUserDto.firstName,
                lastName: createUserDto.lastName,
                birthday: new Date(createUserDto.birthday),
                gender: createUserDto.gender,
                country: createUserDto.country,
            },
            security: { loginAttempts: 0 },
            termsAccepted: createUserDto.termsAccepted,
            privacyAccepted: createUserDto.privacyAccepted,
            username: this.generateHandle(createUserDto),
            roles: ['user'],
            isUnder18: this.calculateIsUnder18(new Date(createUserDto.birthday)),
            lastSeenAt: new Date(),
        });

        const user = await createdUser.save();
        await this.legalService.acceptLegal({
            userId: user._id.toString(),
            termsVersion: '1.0.0',
            privacyVersion: '1.0.0',
            language: 'en',
            ip: 'unknown',
            device: 'unknown',
        });
        return user;
    }

    async findByEmail(email: string): Promise<UserDocument | null> {
        return this.userModel.findOne({ email }).exec();
    }

    async findById(id: string): Promise<UserDocument | null> {
        // Non-database identities (for example sys-admin) must never reach Mongoose _id casts.
        if (typeof id !== 'string' || !Types.ObjectId.isValid(id)) return null;
        return this.userModel.findById(id).exec();
    }

    async findByUsername(username: string): Promise<UserDocument | null> {
        const normalized = username.trim().replace(/^@/, '').toLowerCase();
        return this.userModel.findOne({
            $or: [{ username: normalized }, { username: `@${normalized}` }],
        }).exec();
    }

    async findPublicByUsername(username: string): Promise<Record<string, any> | null> {
        const normalized = username.trim().replace(/^@/, '').toLowerCase();
        const user = await this.userModel.findOne({
            $or: [{ username: normalized }, { username: `@${normalized}` }],
        }).select('-passwordHash -email -publicEmail -phoneNumber -phone -security').lean().exec() as any;
        if (!user) return null;
        const visibility = user.profile?.fieldVisibility || {};
        for (const field of ['femoMail', 'birthday', 'gender', 'country', 'city', 'bio', 'skills', 'socials']) {
            if (visibility[field] === false) {
                if (field === 'femoMail') delete user.femoMail;
                else if (user.profile) delete user.profile[field];
            }
        }
        if (visibility.website === false) delete user.website;
        if (user.profile) delete user.profile.fieldVisibility;
        return user;
    }

    async findByIdentifier(
        filter: { femoId: number } | { femoMail: string },
    ): Promise<UserDocument | null> {
        return this.userModel.findOne(filter).exec();
    }

    async isUsernameAvailable(value: string, userId: string): Promise<boolean> {
        const username = value.trim().replace(/^@/, '').toLowerCase();
        if (!/^[a-z0-9_]{3,30}$/.test(username)) return false;
        const existing = await this.userModel.findOne({ _id: { $ne: userId }, username: { $in: [username, `@${username}`] } }).select('_id').lean().exec();
        return !existing;
    }

    async update(id: string, updateData: Partial<User>): Promise<UserDocument | null> {
        if (typeof id !== 'string' || !Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid user ID');
        const updates: Record<string, any> = { ...(updateData as Record<string, any>) };
        const bioValue = updates['profile.bio'] ?? updates.profile?.bio;
        if (typeof bioValue === 'string') {
            const wordCount = bioValue.trim() ? bioValue.trim().split(/\s+/).length : 0;
            if (wordCount > 120) throw new BadRequestException('Bio cannot exceed 120 words');
        }
        // Legal identity details originate from registration and are immutable after signup.
        for (const key of ['femoId', 'femoMail', 'email', 'profile.firstName', 'profile.lastName', 'profile.birthday', 'profile.gender', 'profile.country']) {
            delete updates[key];
        }
        if (updates.profile && typeof updates.profile === 'object') {
            for (const key of ['firstName', 'lastName', 'birthday', 'gender', 'country']) delete updates.profile[key];
            if (Object.keys(updates.profile).length === 0) delete updates.profile;
        }
        if (typeof updates.username === 'string') {
            const username = updates.username.trim().replace(/^@/, '').toLowerCase();
            if (!/^[a-z0-9_]{3,30}$/.test(username)) {
                throw new BadRequestException('Username must be 3–30 characters and contain only letters, numbers or underscores');
            }
            const existing = await this.userModel.findOne({
                _id: { $ne: id },
                $or: [{ username }, { username: `@${username}` }],
            }).select('_id').lean().exec();
            if (existing) throw new ConflictException('Username is already taken');
            updates.username = username;
        }
        return this.userModel.findByIdAndUpdate(id, { $set: updates }, { new: true, runValidators: true }).exec();
    }

    private generateHandle(dto: CreateUserDto): string {
        const base = (dto.firstName + dto.lastName).toLowerCase().replace(/[^a-z0-9]/g, '');
        const random = Math.floor(Math.random() * 10000).toString().padStart(4, '0');
        return `@${base}${random}`;
    }

    private calculateIsUnder18(birthday: Date): boolean {
        const ageDifMs = Date.now() - birthday.getTime();
        const ageDate = new Date(ageDifMs);
        return Math.abs(ageDate.getUTCFullYear() - 1970) < 18;
    }
}