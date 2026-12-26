import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type ContactSupportRequestDocument = HydratedDocument<ContactSupportRequest>;

@Schema({ timestamps: true, collection: 'contact_support_requests' })
export class ContactSupportRequest {
  @Prop({ required: true, unique: true, index: true }) referenceId: string;
  @Prop({ required: true, trim: true, maxlength: 120 }) name: string;
  @Prop({ required: true, lowercase: true, trim: true, index: true }) email: string;
  @Prop({ trim: true, default: '' }) femoId?: string;
  @Prop({ trim: true, lowercase: true, default: '' }) femoMail?: string;
  @Prop({ required: true }) category: string;
  @Prop({ required: true }) subcategory: string;
  @Prop({ required: true, maxlength: 30000 }) message: string;
  @Prop({ type: Types.ObjectId, ref: 'User', default: null, index: true }) userId?: Types.ObjectId | null;
  @Prop({ enum: ['new', 'accepted', 'in_progress', 'answered', 'resolved'], default: 'new', index: true }) status: string;
  @Prop({ type: Types.ObjectId, ref: 'User', default: null }) assignedAdminId?: Types.ObjectId | null;
  @Prop({ default: '' }) assignedAdminName?: string;
  @Prop({ type: [{ senderType: String, senderName: String, senderId: String, message: String, createdAt: Date }], default: [] }) replies: Array<{ senderType: string; senderName: string; senderId: string; message: string; createdAt: Date }>;
  @Prop({ type: Date, default: null }) acceptedAt?: Date | null;
  @Prop({ type: Date, default: null }) lastRepliedAt?: Date | null;
  @Prop({ default: false }) acknowledgementEmailSent: boolean;
  @Prop({ default: false }) lastReplyEmailSent: boolean;
}
export const ContactSupportRequestSchema = SchemaFactory.createForClass(ContactSupportRequest);
ContactSupportRequestSchema.index({ status: 1, createdAt: -1 });
ContactSupportRequestSchema.index({ email: 1, createdAt: -1 });
