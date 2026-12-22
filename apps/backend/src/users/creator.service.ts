import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from './schemas/user.schema';
import { CreatorApplication, CreatorApplicationDocument } from './schemas/creator-application.schema';
import { ApplyCreatorDto } from './dto/apply-creator.dto';
import { CreatorEntity, CreatorEntityDocument } from '../creator-studio/schemas/creator-entity.schema';

@Injectable()
export class CreatorService {
    constructor(
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        @InjectModel(CreatorApplication.name) private creatorApplicationModel: Model<CreatorApplicationDocument>,
        @InjectModel(CreatorEntity.name) private creatorEntityModel: Model<CreatorEntityDocument>,
    ) { }

    async applyForCreatorCertification(userId: string, applyCreatorDto: ApplyCreatorDto & { accountId?: string }): Promise<CreatorApplicationDocument> {
        const user = await this.userModel.findById(userId);
        if (!user) {
            throw new NotFoundException('User not found');
        }

        const accountId = String(applyCreatorDto.accountId || 'profile');
        let entity: any = null;
        if (accountId !== 'profile') {
            if (!Types.ObjectId.isValid(accountId)) throw new BadRequestException('Invalid creator account.');
            entity = await this.creatorEntityModel.findOne({ _id: new Types.ObjectId(accountId), status: 'active', $or: [
                { ownerId: new Types.ObjectId(userId) },
                { members: { $elemMatch: { userId: new Types.ObjectId(userId), role: { $in: ['owner', 'admin'] }, status: 'active' } } },
            ] }).exec();
            if (!entity) throw new ForbiddenException('You can only certify creator accounts you own or administer.');
        }
        // Check if selected account is already certified
        if (accountId === 'profile' && user.isCreatorCertified || entity?.isCreatorCertified) {
            throw new BadRequestException('You are already a certified creator');
        }

        // Check if there's already a pending application
        const existingApplication = await this.creatorApplicationModel.findOne({
            userId: new Types.ObjectId(userId),
            ...(accountId === 'profile' ? { $or: [{ accountId: 'profile' }, { accountId: { $exists: false } }] } : { accountId }),
            status: 'pending',
        });

        if (existingApplication) {
            throw new BadRequestException('You already have a pending application');
        }

        // Create new application
        const application = new this.creatorApplicationModel({
            userId: new Types.ObjectId(userId),
            accountId,
            fullName: applyCreatorDto.fullName,
            reason: applyCreatorDto.reason,
            portfolioLinks: applyCreatorDto.portfolioLinks,
            femoEmailOrId: applyCreatorDto.femoEmailOrId,
            mobileNumber: applyCreatorDto.mobileNumber,
            creatorAccountName: entity?.name || applyCreatorDto.creatorAccountName,
            accountType: entity?.type || applyCreatorDto.accountType,
            creationDate: new Date(applyCreatorDto.creationDate),
            currentStatus: applyCreatorDto.currentStatus,
            status: 'pending',
        });

        return application.save();
    }

    async getMyApplication(userId: string, accountId = 'profile'): Promise<CreatorApplicationDocument | null> {
        return this.creatorApplicationModel
            .findOne({ userId: new Types.ObjectId(userId), ...(accountId === 'profile' ? { $or: [{ accountId: 'profile' }, { accountId: { $exists: false } }] } : { accountId }) })
            .sort({ createdAt: -1 })
            .exec();
    }

    async getAllApplications(status?: string): Promise<CreatorApplicationDocument[]> {
        const filter: any = {};
        if (status) {
            filter.status = status;
        }

        return this.creatorApplicationModel
            .find(filter)
            .populate('userId', 'username email profile femoId')
            .sort({ createdAt: -1 })
            .exec();
    }

    async approveApplication(applicationId: string, adminId: string): Promise<CreatorApplicationDocument> {
        const application = await this.creatorApplicationModel.findById(applicationId);
        if (!application) {
            throw new NotFoundException('Application not found');
        }

        if (application.status !== 'pending') {
            throw new BadRequestException('Application is not pending');
        }

        // Update application
        application.status = 'approved';
        application.reviewedBy = new Types.ObjectId(adminId);
        application.reviewedAt = new Date();
        await application.save();

        // Activate the badge only on the account selected in this application.
        if (!application.accountId || application.accountId === 'profile') {
            await this.userModel.findByIdAndUpdate(application.userId, { $set: { isCreatorCertified: true } });
        } else {
            if (!Types.ObjectId.isValid(application.accountId)) throw new BadRequestException('Application account is invalid.');
            await this.creatorEntityModel.findByIdAndUpdate(application.accountId, { $set: { isCreatorCertified: true } });
        }

        return application;
    }

    async rejectApplication(applicationId: string, adminId: string, reason?: string): Promise<CreatorApplicationDocument> {
        const application = await this.creatorApplicationModel.findById(applicationId);
        if (!application) {
            throw new NotFoundException('Application not found');
        }

        if (application.status !== 'pending') {
            throw new BadRequestException('Application is not pending');
        }

        // Update application
        application.status = 'rejected';
        application.reviewedBy = new Types.ObjectId(adminId);
        application.reviewedAt = new Date();
        if (reason) {
            application.rejectionReason = reason;
        }
        await application.save();

        return application;
    }
}
