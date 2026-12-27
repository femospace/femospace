import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AdminStaffDocument = HydratedDocument<AdminStaff>;
@Schema({ timestamps: true, collection: 'admin_staff' })
export class AdminStaff {
  @Prop({ required: true, trim: true }) firstName: string;
  @Prop({ required: true, trim: true }) lastName: string;
  @Prop({ required: true, unique: true, trim: true }) serviceNumber: string;
  @Prop({ required: true, unique: true, lowercase: true, trim: true }) email: string;
  @Prop({ trim: true }) phone?: string;
  @Prop({ default: '' }) avatarUrl?: string;
  @Prop({ required: true }) passwordHash: string;
  @Prop({ required: true, enum: ['MANAGER_1','MANAGER_2','CEO','ADMIN','MANAGER','A_PLUS_ACCOUNTANT','SUPPORT_AGENT','COMPLAINT_SPECIALIST','GENERAL_STAFF'] }) role: string;
  @Prop({ default: 'ACTIVE', enum: ['ACTIVE','SUSPENDED','PENDING'] }) status: string;
  @Prop({ default: '' }) department?: string;
  @Prop({ default: '' }) jobTitle?: string;
  @Prop({ type: [String], default: [] }) serviceCategories?: string[];
  @Prop({ default: '' }) address?: string;
  @Prop({ default: '' }) dateOfBirth?: string;
  @Prop({ default: '' }) gender?: string;
  @Prop({ default: '' }) nationalId?: string;
  @Prop({ default: '' }) emergencyContactName?: string;
  @Prop({ default: '' }) emergencyContactPhone?: string;
  @Prop({ default: '' }) education?: string;
  @Prop({ default: '' }) experience?: string;
  @Prop({ default: '' }) skills?: string;
  @Prop({ default: '' }) notes?: string;
  @Prop({ default: null }) hiredAt?: Date;
  @Prop({ type: [Object], default: [] }) employmentHistory?: Array<{ role?: string; department?: string; jobTitle?: string; serviceCategories?: string[]; startDate?: Date; endDate?: Date }>;
  @Prop({ default: null }) lastLoginAt?: Date;
}
export const AdminStaffSchema = SchemaFactory.createForClass(AdminStaff);
AdminStaffSchema.index({ email: 1 }, { unique: true });
AdminStaffSchema.index({ serviceNumber: 1 }, { unique: true });
