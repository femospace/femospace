import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { KycController } from './kyc.controller';
import { KycService } from './kyc.service';
import { KYCProfile, KYCProfileSchema } from './schemas/kyc-profile.schema';
import { KYCDocument, KYCDocumentSchema } from './schemas/kyc-document.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { VerificationRequest, VerificationRequestSchema } from '../admin/schemas/verification-request.schema';
import { Notification, NotificationSchema } from '../notifications/schemas/notification.schema';

@Module({
    imports: [
        MongooseModule.forFeature([
            { name: KYCProfile.name, schema: KYCProfileSchema },
            { name: KYCDocument.name, schema: KYCDocumentSchema },
            { name: User.name, schema: UserSchema },
            { name: VerificationRequest.name, schema: VerificationRequestSchema },
            { name: Notification.name, schema: NotificationSchema },
        ]),
    ],
    controllers: [KycController],
    providers: [KycService],
    exports: [KycService],
})
export class KycModule { }
