import { Injectable, BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { KYCProfile, KYCProfileDocument, KYCStatus, KYCLevel } from './schemas/kyc-profile.schema';
import { KYCDocument, KYCDocumentDocument, KYCDocumentType, KYCDocumentStatus } from './schemas/kyc-document.schema';
import { SubmitLevel1Dto, SubmitLivenessDto } from './dto/kyc.dto';

@Injectable()
export class KycService {
    constructor(
        @InjectModel(KYCProfile.name) private profileModel: Model<KYCProfileDocument>,
        @InjectModel(KYCDocument.name) private documentModel: Model<KYCDocumentDocument>,
    ) { }

    async getProfile(userId: string): Promise<KYCProfileDocument> {
        let profile = await this.profileModel.findOne({ userId });
        if (!profile) {
            profile = await this.profileModel.create({
                userId,
                status: KYCStatus.NOT_STARTED,
                level: KYCLevel.LEVEL_1,
                riskScore: 0,
            });
        }
        return profile;
    }

    async submitLevel1(userId: string, dto: SubmitLevel1Dto) {
        const profile = await this.getProfile(userId);

        profile.extractedData = {
            ...profile.extractedData,
            fullName: dto.fullName,
            dob: new Date(dto.dob),
            country: dto.country,
        };

        await profile.save();
        return profile;
    }

    async uploadDocument(_userId: string, _type: KYCDocumentType, _filePath: string) {
        throw new ServiceUnavailableException('KYC document intake is disabled until secure object storage and encryption are configured');
    }

    async submitLiveness(_userId: string, _dto: SubmitLivenessDto) {
        throw new ServiceUnavailableException('Liveness verification is disabled until a trusted verification provider is configured');
    }

    async adminReview(userId: string, adminId: string, status: KYCStatus, reason?: string) {
        const profile = await this.profileModel.findOne({ userId });
        if (!profile) throw new NotFoundException('KYC Profile not found');

        if (status === KYCStatus.APPROVED) {
            throw new ServiceUnavailableException('KYC approval is disabled until secure document storage, AML screening and liveness verification are configured');
        }
        if (![KYCStatus.REJECTED, KYCStatus.REQUIRES_RESUBMISSION].includes(status)) {
            throw new BadRequestException('Invalid KYC review decision');
        }
        profile.status = status;
        profile.reviewedBy = adminId;
        if (status === KYCStatus.APPROVED) {
            profile.approvedAt = new Date();
            profile.level = KYCLevel.LEVEL_2; // Move to next level if approved
        }
        if (reason) {
            profile.rejectionReason = reason;
        }

        await profile.save();
        return profile;
    }

    async checkMonetizationEligibility(userId: string): Promise<boolean> {
        const profile = await this.profileModel.findOne({ userId });
        return profile?.status === KYCStatus.APPROVED;
    }

    async getPendingReviews() {
        return this.profileModel.find({ status: KYCStatus.PENDING }).populate('userId', 'email username');
    }
}
