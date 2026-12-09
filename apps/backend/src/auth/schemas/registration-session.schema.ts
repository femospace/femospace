import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type RegistrationSessionDocument = RegistrationSessionRecord & Document;

@Schema({ timestamps: true })
export class RegistrationSessionRecord {
  @Prop({ required: true, unique: true, index: true })
  sessionToken: string;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  step1Data: Record<string, any>;

  @Prop({ type: MongooseSchema.Types.Mixed })
  step2Data?: Record<string, any>;

  @Prop({ type: MongooseSchema.Types.Mixed })
  step3Data?: Record<string, any>;

  @Prop({ required: true, index: { expires: 0 } })
  expiresAt: Date;

  @Prop()
  emailOtpHash?: string;

  @Prop()
  emailOtpExpiresAt?: Date;

  @Prop({ default: 0 })
  emailOtpAttempts: number;

  @Prop({ default: false })
  emailVerified: boolean;

  @Prop()
  emailOtpLastSentAt?: Date;
}

export const RegistrationSessionSchema = SchemaFactory.createForClass(RegistrationSessionRecord);
