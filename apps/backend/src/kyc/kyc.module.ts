import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { KycController } from './kyc.controller';
import { KycService } from './kyc.service';
import { KYCProfile, KYCProfileSchema } from './schemas/kyc-profile.schema';
import { KYCDocument, KYCDocumentSchema } from './schemas/kyc-document.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { VerificationRequest, VerificationRequestSchema } from '../admin/schemas/verification-request.schema';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
    imports: [
        NotificationsModule,
    MongooseModule.forFeature([
            { name: KYCProfile.name, schema: KYCProfileSchema },
            { name: KYCDocument.name, schema: KYCDocumentSchema },
            { name: User.name, schema: UserSchema },
            { name: VerificationRequest.name, schema: VerificationRequestSchema },
        ]),
    ],
    controllers: [KycController],
    providers: [KycService],
    exports: [KycService],
})
export class KycModule { }
