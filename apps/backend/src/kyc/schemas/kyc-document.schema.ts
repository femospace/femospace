import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type KYCDocumentDocument = KYCDocument & Document;

export enum KYCDocumentType {
    DRIVING_LICENSE_FRONT = 'DRIVING_LICENSE_FRONT',
    DRIVING_LICENSE_BACK = 'DRIVING_LICENSE_BACK',
    PASSPORT = 'PASSPORT',
    NIC_FRONT = 'NIC_FRONT',
    NIC_BACK = 'NIC_BACK',
    SELFIE = 'SELFIE',
    TAX_FORM = 'TAX_FORM',
    BANK_STATEMENT = 'BANK_STATEMENT',
    UTILITY_BILL = 'UTILITY_BILL',
}

export enum KYCDocumentStatus {
    PENDING = 'PENDING',
    VALID = 'VALID',
    INVALID = 'INVALID',
    EXPIRED = 'EXPIRED',
}

@Schema({ timestamps: true })
export class KYCDocument {
    @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
    userId: string;

    @Prop({ type: String, enum: KYCDocumentType, required: true })
    type: KYCDocumentType;

    // AES-256-GCM encrypted file bytes stored directly in MongoDB.
    @Prop({ type: Buffer, required: false, select: false })
    fileDataEncrypted?: Buffer;

    // Retained only to identify legacy records created by the previous external-storage implementation.
    @Prop({ required: false, select: false })
    filePathEncrypted?: string;

    @Prop({ type: String, enum: KYCDocumentStatus, default: KYCDocumentStatus.PENDING })
    status: KYCDocumentStatus;

    @Prop({ type: Object })
    ocrData?: any;

    @Prop({ type: Date })
    uploadedAt: Date;

    @Prop()
    originalName?: string;

    @Prop()
    mimeType?: string;

    // Confirms the encrypted MongoDB payload can be integrity-checked after decryption.
    @Prop({ type: String, select: false })
    contentHash?: string;

    @Prop({ type: String, default: 'MONGODB_ENCRYPTED' })
    storageProvider?: string;
}

export const KYCDocumentSchema = SchemaFactory.createForClass(KYCDocument);
