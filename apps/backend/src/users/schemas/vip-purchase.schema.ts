import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type VipPurchaseDocument = VipPurchase & Document;

@Schema({ timestamps: true })
export class VipPurchase {
    @Prop({ required: true, type: Types.ObjectId, ref: 'User', index: true })
    userId: Types.ObjectId;

    @Prop({ required: true })
    amount: number;

    @Prop({ type: [String], default: [] })
    accountIds: string[];

    @Prop({ required: true, enum: ['card', 'paypal', 'crypto', 'wallet', 'stripe', 'binance', 'skrill', 'bank-transfer', 'payoneer', 'google'] })
    paymentMethod: string;

    @Prop({ required: true, enum: ['pending', 'completed', 'failed', 'refunded'], default: 'pending' })
    status: string;

    @Prop()
    transactionId: string;

    // Unique reservation key prevents two concurrent first-purchase discounts per account.
    @Prop({ sparse: true, unique: true })
    introOfferKey?: string;

    @Prop({ default: false })
    isIntroOffer: boolean;

    @Prop({ required: true })
    durationMonths: number; // 1, 3, 6, 12

    @Prop()
    expiresAt: Date;

    @Prop()
    proofUrl?: string;

    @Prop()
    paymentUrl?: string;

    @Prop()
    proofFileUrl?: string;

    @Prop()
    reviewReason?: string;

    @Prop()
    approvedAt?: Date;

    @Prop()
    rejectedAt?: Date;

    @Prop()
    reviewedById?: string;

    // Immutable reviewer snapshot so historical decisions retain the admin identity and title.
    @Prop()
    reviewedByName?: string;

    @Prop()
    reviewedByPosition?: string;

    @Prop()
    reviewedByRole?: string;
}

export const VipPurchaseSchema = SchemaFactory.createForClass(VipPurchase);
