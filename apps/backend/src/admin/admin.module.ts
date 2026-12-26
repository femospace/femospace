import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../users/schemas/user.schema';
import { KYCProfile, KYCProfileSchema } from '../kyc/schemas/kyc-profile.schema';
import { KYCDocument, KYCDocumentSchema } from '../kyc/schemas/kyc-document.schema';
import { AdminController } from './admin.controller';
import { AdminStaff, AdminStaffSchema } from './schemas/admin-staff.schema';
import { AdminMessage, AdminMessageSchema } from './schemas/admin-message.schema';
import { AdminTask, AdminTaskSchema } from './schemas/admin-task.schema';
import { VerificationRequest, VerificationRequestSchema } from './schemas/verification-request.schema';
import { Notification, NotificationSchema } from '../notifications/schemas/notification.schema';
import { StaffCertificate, StaffCertificateSchema } from './schemas/staff-certificate.schema';

@Module({
  imports: [
    ConfigModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: KYCProfile.name, schema: KYCProfileSchema },
      { name: KYCDocument.name, schema: KYCDocumentSchema },
      { name: AdminStaff.name, schema: AdminStaffSchema },
      { name: AdminMessage.name, schema: AdminMessageSchema },
      { name: AdminTask.name, schema: AdminTaskSchema },
      { name: VerificationRequest.name, schema: VerificationRequestSchema },
      { name: Notification.name, schema: NotificationSchema },
      { name: StaffCertificate.name, schema: StaffCertificateSchema },
    ]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: async (config: ConfigService) => ({
        secret: config.get<string>('JWT_ACCESS_SECRET'),
        signOptions: { expiresIn: '24h' },
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [AdminController],
})
export class AdminModule {}
