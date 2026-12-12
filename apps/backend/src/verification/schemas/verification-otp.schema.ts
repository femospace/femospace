import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type VerificationOtpDocument = VerificationOtp & Document;

@Schema({ timestamps: true })
export class VerificationOtp {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, index: true })
  userId: string;

  @Prop({ type: String, enum: ['EMAIL', 'PHONE'], required: true })
  verificationType: string;

  @Prop({ required: true })
  codeHash: string;

  @Prop({ required: true })
  expiresAt: Date;

  @Prop({ default: 0 })
  attempts: number;

  @Prop({ required: true })
  lastSentAt: Date;

  @Prop()
  verifiedAt?: Date;
}

export const VerificationOtpSchema = SchemaFactory.createForClass(VerificationOtp);
VerificationOtpSchema.index({ userId: 1, verificationType: 1 }, { unique: true });
VerificationOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 86400 });
