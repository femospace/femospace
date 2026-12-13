import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AdminTaskDocument = HydratedDocument<AdminTask>;
@Schema({ timestamps: true, collection: 'admin_tasks' })
export class AdminTask {
  @Prop({ required: true, trim: true }) title: string;
  @Prop({ required: true, trim: true }) description: string;
  @Prop({ required: true }) createdById: string;
  @Prop({ required: true }) createdByName: string;
  @Prop({ default: 'ALL', enum: ['ALL','A_PLUS'] }) assignToGroup: string;
  @Prop({ default: 'A_PLUS_ALLOWED', enum: ['A_PLUS_ALLOWED','SUPER_ADMIN_ONLY'] }) approvalMode: string;
  @Prop({ default: 'OPEN', enum: ['OPEN','IN_PROGRESS','SUBMITTED','APPROVED','REJECTED'] }) status: string;\n  @Prop({ default: 'ASSIGNED', enum: ['ASSIGNED','EMERGENCY','SELF_SELECTED'] }) taskSource: string;\n  @Prop({ default: 'NORMAL', enum: ['NORMAL','HIGH','URGENT'] }) priority: string;\n  @Prop({ default: null }) dueAt?: Date;
  @Prop({ default: null }) assigneeId?: string;
  @Prop({ default: '' }) assigneeName?: string;
  @Prop({ default: '' }) submission?: string;
  @Prop({ default: null }) submittedAt?: Date;
  @Prop({ default: '' }) reviewNote?: string;
  @Prop({ default: '' }) reviewedById?: string;
  @Prop({ default: '' }) reviewedByName?: string;
  @Prop({ default: null }) reviewedAt?: Date;
}
export const AdminTaskSchema = SchemaFactory.createForClass(AdminTask);
AdminTaskSchema.index({ status: 1, createdAt: -1 });
AdminTaskSchema.index({ assigneeId: 1, status: 1 });
