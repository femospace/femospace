import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
export type AdminMessageDocument = HydratedDocument<AdminMessage>;
@Schema({ timestamps: true, collection: 'admin_messages' })
export class AdminMessage {
  @Prop({ type: Types.ObjectId, ref: 'AdminStaff', default: null }) recipientId?: Types.ObjectId | null;
  @Prop({ required: true, trim: true }) recipientName: string;
  @Prop({ required: true, trim: true }) subject: string;
  @Prop({ required: true, trim: true }) body: string;
  @Prop({ default: 'UNREAD', enum: ['UNREAD','READ'] }) status: string;
  @Prop({ required: true }) senderName: string;
  @Prop({ required: true }) senderId: string;
}
export const AdminMessageSchema = SchemaFactory.createForClass(AdminMessage);
