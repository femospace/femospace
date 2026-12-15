import { Injectable, BadRequestException, NotFoundException, ServiceUnavailableException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { KYCProfile, KYCProfileDocument, KYCStatus, KYCLevel } from './schemas/kyc-profile.schema';
import { KYCDocument, KYCDocumentDocument, KYCDocumentType, KYCDocumentStatus } from './schemas/kyc-document.schema';
import { Notification } from '../notifications/schemas/notification.schema';
import { AuditService } from '../audit/audit.service';
import { SubmitLevel1Dto } from './dto/kyc.dto';

const PRIMARY_TYPES = [KYCDocumentType.DRIVING_LICENSE_FRONT, KYCDocumentType.PASSPORT, KYCDocumentType.NIC_FRONT];
const ADDITIONAL_TYPES = [KYCDocumentType.TAX_FORM, KYCDocumentType.BANK_STATEMENT, KYCDocumentType.UTILITY_BILL];

@Injectable()
export class KycService {
    constructor(
        @InjectModel(KYCProfile.name) private profileModel: Model<KYCProfileDocument>,
        @InjectModel(KYCDocument.name) private documentModel: Model<KYCDocumentDocument>,
        @InjectModel('User') private userModel: Model<any>,
        private readonly config: ConfigService,
        @InjectModel('VerificationRequest') private verificationRequests: Model<any>,
        @InjectModel(Notification.name) private readonly notificationModel: Model<any>,
        private readonly audit: AuditService,
    ) { }

    private getEncryptionKey(): Buffer {
        const raw = this.config.get<string>('KYC_ENCRYPTION_KEY');
        const key = raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
        if (key.length !== 32) throw new ServiceUnavailableException('KYC_ENCRYPTION_KEY must be a base64-encoded 32-byte key configured in Render');
        return key;
    }


    private encrypt(input: Buffer): Buffer {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.getEncryptionKey(), iv);
        const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
        return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    }

    private decrypt(input: Buffer): Buffer {
        if (input.length < 29) throw new ServiceUnavailableException('Stored KYC document is invalid');
        const iv = input.subarray(0, 12);
        const tag = input.subarray(12, 28);
        const encrypted = input.subarray(28);
        const decipher = createDecipheriv('aes-256-gcm', this.getEncryptionKey(), iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(encrypted), decipher.final()]);
    }

    async getProfile(userId: string): Promise<any> {
        let profile = await this.profileModel.findOne({ userId });
        if (!profile) {
            profile = await this.profileModel.create({
                userId,
                status: KYCStatus.NOT_STARTED,
                level: KYCLevel.LEVEL_1,
                riskScore: 0,
            });
        }
        const [documents, request] = await Promise.all([
            this.documentModel.find({ userId }).select('type status uploadedAt originalName mimeType').sort({ uploadedAt: 1 }).lean().exec(),
            this.verificationRequests.findOne({ userId, verificationType: 'KYC' }).sort({ createdAt: -1 }).select('status requestedDocuments reason').lean().exec(),
        ]);
        return { ...profile.toObject(), documents, requestedDocuments: request?.status === 'PENDING' ? (request?.requestedDocuments || []) : [], requestReason: request?.reason || '', requestStatus: request?.status || 'NOT_REQUESTED' };
    }

    async submitLevel1(userId: string, dto: SubmitLevel1Dto) {
        const profile = await this.getProfile(userId);
        // getProfile returns a plain response object (with documents/request metadata),
        // not a hydrated Mongoose document. Persist through the model instead of save().
        await this.profileModel.updateOne(
            { userId },
            {
                $set: {
                    'extractedData.fullName': dto.fullName,
                    'extractedData.dob': new Date(dto.dob),
                    'extractedData.country': dto.country,
                },
                $inc: { submissionCount: 1 },
            },
        ).exec();
        return this.getProfile(userId);
    }

    async uploadDocument(userId: string, type: KYCDocumentType, file: Express.Multer.File) {
        if (!Object.values(KYCDocumentType).includes(type)) throw new BadRequestException('Unsupported KYC document type');
        if (!file?.buffer?.length) throw new BadRequestException('A document file is required');
        if (file.size > 10 * 1024 * 1024) throw new BadRequestException('KYC files must be 10 MB or smaller');
        const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
        if (!allowed.includes(file.mimetype)) throw new BadRequestException('Only JPG, PNG, WebP and PDF files are accepted');
        // Every KYC capture (identity document or selfie) requires a live admin-issued request.
        // This is enforced server-side so a client cannot bypass the camera-page gate.
        const activeKycRequest = await this.verificationRequests.findOne({
            userId, verificationType: 'KYC', status: 'PENDING',
        }).select('_id requestedDocuments').lean().exec();
        if (!activeKycRequest) {
            throw new ForbiddenException('There is no active KYC request from FemoSpace Admin for this account.');
        }
        if (ADDITIONAL_TYPES.includes(type)) {
            const requested = await this.verificationRequests.findOne({
                userId, verificationType: 'KYC', status: 'PENDING', requestedDocuments: type,
            }).lean().exec();
            if (!requested) throw new ForbiddenException('This additional document was not requested by an administrator');
        }
        const contentHash = createHash('sha256').update(file.buffer).digest('hex');
        const encrypted = this.encrypt(file.buffer);
        const document = await this.documentModel.create({
            userId,
            type,
            fileDataEncrypted: encrypted,
            contentHash,
            storageProvider: 'MONGODB_ENCRYPTED',
            originalName: String(file.originalname || 'document').replace(/[\\/\\r\\n]/g, '_').slice(0, 120),
            mimeType: file.mimetype,
            status: KYCDocumentStatus.PENDING,
            uploadedAt: new Date(),
        });
        const allDocs = await this.documentModel.find({ userId }).select('type').lean().exec();
        const hasPassport = allDocs.some((doc: any) => doc.type === KYCDocumentType.PASSPORT);
        const hasDriverFront = allDocs.some((doc: any) => doc.type === KYCDocumentType.DRIVING_LICENSE_FRONT);
        const hasDriverBack = allDocs.some((doc: any) => doc.type === KYCDocumentType.DRIVING_LICENSE_BACK);
        const hasNicFront = allDocs.some((doc: any) => doc.type === KYCDocumentType.NIC_FRONT);
        const hasNicBack = allDocs.some((doc: any) => doc.type === KYCDocumentType.NIC_BACK);
        const hasIdentity = hasPassport || (hasDriverFront && hasDriverBack) || (hasNicFront && hasNicBack);
        const hasSelfie = allDocs.some((doc: any) => doc.type === KYCDocumentType.SELFIE);
        const nextStatus = hasIdentity && hasSelfie ? KYCStatus.DOCUMENTS_SUBMITTED : KYCStatus.PENDING;
        // Do not call save() on getProfile(): it returns a plain object, not a Mongoose document.
        await this.profileModel.updateOne({ userId }, { $set: { status: nextStatus } }).exec();
        await this.audit.log({ userId, action: 'KYC_DOCUMENT_UPLOADED', category: 'VERIFICATION', metadata: { documentType: type, documentId: String(document._id) }, status: 'SUCCESS' });
        if (ADDITIONAL_TYPES.includes(type)) {
            await this.verificationRequests.updateOne(
                { userId, verificationType: 'KYC', status: 'PENDING' },
                { $pull: { requestedDocuments: type } },
            ).exec();
        }
        return { success: true, document: { id: document._id, type: document.type, status: document.status, uploadedAt: document.uploadedAt } };
    }

    async getAdminDocument(documentId: string) {
        if (!Types.ObjectId.isValid(documentId)) throw new BadRequestException('Invalid document id');
        const document: any = await this.documentModel.findById(documentId).select('+fileDataEncrypted').lean().exec();
        if (!document) throw new NotFoundException('KYC document not found');
        if (!document.fileDataEncrypted) {
            throw new NotFoundException('This legacy KYC file is not stored in MongoDB. Please ask the user to upload it again.');
        }
        const stored: any = document.fileDataEncrypted;
        // Mongoose may return a Node Buffer or a BSON Binary. Never use Buffer.buffer
        // directly: it exposes the whole pooled ArrayBuffer, not the Buffer's byte range.
        let encrypted: Buffer;
        if (Buffer.isBuffer(stored)) {
            encrypted = Buffer.from(stored);
        } else if (stored && typeof stored.value === 'function') {
            encrypted = Buffer.from(stored.value(true));
        } else if (stored && stored.buffer && Buffer.isBuffer(stored.buffer)) {
            encrypted = Buffer.from(stored.buffer);
        } else if (stored instanceof Uint8Array) {
            encrypted = Buffer.from(stored);
        } else {
            throw new ServiceUnavailableException('Stored KYC document bytes could not be read from MongoDB');
        }
        const buffer = this.decrypt(encrypted);
        if (document.contentHash && createHash('sha256').update(buffer).digest('hex') !== document.contentHash) {
            throw new ServiceUnavailableException('Stored KYC document integrity check failed');
        }
        return { buffer, mimeType: document.mimeType || 'application/octet-stream', fileName: document.originalName || 'kyc-document' };
    }

    async adminReview(userId: string, adminId: string, status: KYCStatus, reason?: string) {
        const profile = await this.profileModel.findOne({ userId });
        if (!profile) throw new NotFoundException('KYC Profile not found');
        if (![KYCStatus.APPROVED, KYCStatus.REJECTED, KYCStatus.REQUIRES_RESUBMISSION].includes(status)) {
            throw new BadRequestException('Invalid KYC review decision');
        }
        if (status === KYCStatus.APPROVED) {
            const docs: any[] = await this.documentModel.find({ userId }).select('type status').lean().exec();
            const hasPassport = docs.some(doc => doc.type === KYCDocumentType.PASSPORT);
            const hasDriverFront = docs.some(doc => doc.type === KYCDocumentType.DRIVING_LICENSE_FRONT);
            const hasDriverBack = docs.some(doc => doc.type === KYCDocumentType.DRIVING_LICENSE_BACK);
            const hasNicFront = docs.some(doc => doc.type === KYCDocumentType.NIC_FRONT);
            const hasNicBack = docs.some(doc => doc.type === KYCDocumentType.NIC_BACK);
            const hasIdentity = hasPassport || (hasDriverFront && hasDriverBack) || (hasNicFront && hasNicBack);
            const hasSelfie = docs.some(doc => doc.type === KYCDocumentType.SELFIE);
            if (!hasIdentity || !hasSelfie) throw new BadRequestException('Approval requires a complete identity document and a selfie');
        }
        const now = new Date();
        profile.status = status;
        profile.reviewedBy = adminId;
        profile.rejectionReason = reason || undefined;
        if (status === KYCStatus.APPROVED) profile.approvedAt = now;
        await profile.save();
        const requestStatus = status === KYCStatus.APPROVED ? 'VERIFIED' : status === KYCStatus.REJECTED ? 'REJECTED' : 'PENDING';
        await this.verificationRequests.updateOne(
            { userId, verificationType: 'KYC', status: 'PENDING' },
            { $set: { status: requestStatus, reviewedBy: adminId, reviewedAt: now, reason: reason || '' } },
        ).exec();
        const notice = status === KYCStatus.APPROVED
            ? { type: 'kyc_approved', title: 'KYC Verification Approved', message: 'Your KYC documents have been reviewed and approved.' }
            : status === KYCStatus.REJECTED
                ? { type: 'kyc_rejected', title: 'KYC Verification Rejected', message: 'Your KYC verification was rejected. Reason: ' + (reason || 'Please contact support.') }
                : { type: 'document_resubmission_required', title: 'KYC Documents Need Resubmission', message: 'Please review and resubmit your KYC documents. Reason: ' + (reason || 'Please check the requested documents.') };
        await this.notificationModel.create({ userId, type: notice.type, category: 'system', title: notice.title, message: notice.message, entityType: 'verification', entityId: String(profile._id), priority: 'high', deliveryChannels: ['in-app'], isRead: false });
        await this.audit.log({ userId, action: 'KYC_REVIEW_' + status, category: 'VERIFICATION', metadata: { reviewerId: adminId, reason: reason || '' }, status: status === KYCStatus.APPROVED ? 'SUCCESS' : 'WARNING' });
        return profile;
    }

    async getPendingReviews() {
        return this.profileModel.find({ status: { $in: [KYCStatus.PENDING, KYCStatus.DOCUMENTS_SUBMITTED, KYCStatus.ADDITIONAL_DOCUMENTS_REQUESTED, KYCStatus.IN_REVIEW, KYCStatus.REQUIRES_RESUBMISSION] } })
            .populate('userId', 'email username')
            .sort({ updatedAt: -1 }).exec();
    }
}
