import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';
export type StaffCertificateDocument = HydratedDocument<StaffCertificate>;
@Schema({ timestamps: true, collection: 'staff_certificates' })
export class StaffCertificate {
  @Prop({ required: true, unique: true, index: true }) certificateNumber: string;
  @Prop({ required: true, index: true, type: MongooseSchema.Types.ObjectId, ref: 'AdminStaff' }) staffId: string;
  @Prop({ required: true, type: MongooseSchema.Types.Mixed }) employeeSnapshot: Record<string, any>;
  @Prop({ required: true }) certificateBody: string;
  @Prop({ required: true }) issuedAt: Date;
  @Prop({ required: true }) signedBy: string;
  @Prop({ required: true }) signatureDataUrl: string;
  @Prop({ default: 'ISSUED', enum: ['ISSUED'] }) status: string;
}
export const StaffCertificateSchema = SchemaFactory.createForClass(StaffCertificate);
