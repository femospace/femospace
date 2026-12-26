import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type CreatorEntityDocument = CreatorEntity & Document;

@Schema({ _id: false })
export class CreatorMember {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' }) userId: Types.ObjectId;
  @Prop({ enum: ['owner', 'admin', 'moderator', 'author', 'member', 'subscriber'], default: 'member' }) role: string;
  @Prop({ enum: ['active', 'pending', 'banned'], default: 'active' }) status: string;
  @Prop({ default: Date.now }) joinedAt: Date;
}
const CreatorMemberSchema = SchemaFactory.createForClass(CreatorMember);

@Schema({ timestamps: true, collection: 'creatorentities' })
export class CreatorEntity {
  @Prop({ required: true, enum: ['page', 'group', 'channel'], index: true }) type: string;
  @Prop({ required: true, trim: true, maxlength: 80 }) name: string;
  @Prop({ required: true, unique: true, lowercase: true, trim: true, index: true }) slug: string;
  @Prop({ maxlength: 10000, default: '' }) description: string;
  @Prop({ maxlength: 10000, default: '' }) bio: string;
  @Prop({ default: '' }) location: string;
  @Prop({ type: Object, default: {} }) socialLinks: Record<string, string>;
  @Prop({ default: null }) nameChangedAt?: Date;
  @Prop({ default: '' }) coverUrl: string;
  @Prop({ type: [{ userId: { type: Types.ObjectId, ref: 'User' }, status: { type: String, enum: ['pending','active','declined'], default: 'pending' } }], default: [] }) authorInvites: any[];
  @Prop({ type: [String], default: [] }) targetCountries: string[];
  @Prop({ type: Types.ObjectId, required: true, ref: 'User', index: true }) ownerId: Types.ObjectId;
  @Prop({ enum: ['public', 'private', 'hidden'], default: 'public', index: true }) visibility: string;
  @Prop({ type: [CreatorMemberSchema], default: [] }) members: CreatorMember[];
  @Prop({ type: [String], default: [] }) categories: string[];
  @Prop({ default: '' }) avatarUrl: string;
  @Prop({ default: 'active', enum: ['active', 'restricted', 'deleted'], index: true }) status: string;
  @Prop({ type: String, default: null, enum: ['block', 'suspend', null] }) restrictionType?: string | null;
  @Prop({ default: '' }) restrictionReason: string;
  @Prop({ type: Date, default: null }) restrictionStartedAt?: Date | null;
  @Prop({ type: Date, default: null }) restrictionExpiresAt?: Date | null;
  @Prop({ type: [Object], default: [] }) adminModerationHistory: Record<string, any>[];
  @Prop({ default: 0 }) postCount: number;
  @Prop({ default: false, index: true }) isVip: boolean;
  @Prop() vipExpiresAt?: Date;
  @Prop({ default: false, index: true }) isCreatorCertified: boolean;
  @Prop({ default: false, index: true }) creatorBadgeRequested: boolean;
}
export const CreatorEntitySchema = SchemaFactory.createForClass(CreatorEntity);
CreatorEntitySchema.index({ type: 1, ownerId: 1, createdAt: -1 });
CreatorEntitySchema.index({ 'members.userId': 1, type: 1 });
