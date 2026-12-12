import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type VerificationRequestDocument = VerificationRequest & Document;

@Schema({ timestamps: true })
export class VerificationRequest {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, index: true })
  userId: string;

  @Prop({ type: String, enum: ['EMAIL', 'PHONE', 'KYC'], required: true, index: true })
  verificationType: string;

  @Prop({ type: String, enum: ['PENDING', 'VERIFIED', 'REJECTED', 'CANCELLED'], default: 'PENDING', index: true })
  status: string;

  @Prop({ required: true })
  requestedBy: string;

  @Prop()
  reason?: string;

  @Prop({ type: [String], default: [] })
  requestedDocuments: string[];

  @Prop()
  reviewedBy?: string;

  @Prop()
  reviewedAt?: Date;
}

export const VerificationRequestSchema = SchemaFactory.createForClass(VerificationRequest);
VerificationRequestSchema.index({ userId: 1, verificationType: 1, status: 1 });
