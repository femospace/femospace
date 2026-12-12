import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../users/schemas/user.schema';
import { VerificationRequest, VerificationRequestSchema } from '../admin/schemas/verification-request.schema';
import { VerificationOtp, VerificationOtpSchema } from './schemas/verification-otp.schema';
import { VerificationController } from './verification.controller';
import { VerificationService } from './verification.service';

@Module({
  imports: [
    ConfigModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: VerificationRequest.name, schema: VerificationRequestSchema },
      { name: VerificationOtp.name, schema: VerificationOtpSchema },
    ]),
  ],
  controllers: [VerificationController],
  providers: [VerificationService],
  exports: [VerificationService],
})
export class VerificationModule {}
