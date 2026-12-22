import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type CreatorStudioNotificationDocument = CreatorStudioNotification & Document;
@Schema({ timestamps: true, collection: 'creatorstudionotifications' })
export class CreatorStudioNotification {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User', index: true }) recipientId: Types.ObjectId;
  @Prop({ type: Types.ObjectId, ref: 'CreatorEntity', index: true }) creatorEntityId?: Types.ObjectId;
  @Prop({ required: true, enum: ['member_request','member_joined','subscriber_joined','new_post','new_comment','new_reaction','system'] }) type: string;
  @Prop({ required: true, maxlength: 120 }) title: string;
  @Prop({ required: true, maxlength: 500 }) message: string;
  @Prop({ default: false, index: true }) read: boolean;
  @Prop({ default: '' }) targetUrl: string;
}
export const CreatorStudioNotificationSchema = SchemaFactory.createForClass(CreatorStudioNotification);
CreatorStudioNotificationSchema.index({ recipientId: 1, read: 1, createdAt: -1 });

export type CreatorStudioSettingsDocument = CreatorStudioSettings & Document;
@Schema({ timestamps: true, collection: 'creatorstudiosettings' })
export class CreatorStudioSettings {
  @Prop({ type: Types.ObjectId, required: true, unique: true, ref: 'User', index: true }) userId: Types.ObjectId;
  @Prop({ default: true }) emailNotifications: boolean;
  @Prop({ default: true }) inAppNotifications: boolean;
  @Prop({ default: true }) memberRequests: boolean;
  @Prop({ default: true }) newMembers: boolean;
  @Prop({ default: true }) comments: boolean;
  @Prop({ default: true }) reactions: boolean;
  @Prop({ default: true }) contentPerformance: boolean;
  @Prop({ default: 'public', enum: ['public','private'] }) defaultPageVisibility: string;
  @Prop({ default: 'private', enum: ['public','private','hidden'] }) defaultGroupVisibility: string;
  @Prop({ default: 'public', enum: ['public','private','hidden'] }) defaultChannelVisibility: string;
  @Prop({ default: true }) allowMemberPosts: boolean;
  @Prop({ default: false }) requireApprovalForMemberPosts: boolean;
}
export const CreatorStudioSettingsSchema = SchemaFactory.createForClass(CreatorStudioSettings);
