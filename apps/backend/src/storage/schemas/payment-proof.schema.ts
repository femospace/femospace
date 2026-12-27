import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type PaymentProofDocument = PaymentProof & Document;

@Schema({ timestamps: true })
export class PaymentProof {
    @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
    userId: Types.ObjectId;

    @Prop({ required: true, unique: true, index: true })
    accessToken: string;

    @Prop({ required: true, enum: ['vip', 'wallet'], index: true })
    purpose: string;

    @Prop({ required: true })
    originalName: string;

    @Prop({ required: true })
    mimeType: string;

    @Prop({ required: true })
    size: number;

    @Prop({ type: Buffer, required: true, select: false })
    data: Buffer;
}

export const PaymentProofSchema = SchemaFactory.createForClass(PaymentProof);
