import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule } from '@nestjs/config';
import { User, UserSchema } from '../users/schemas/user.schema';
import { ContactSupportController } from './contact-support.controller';
import { ContactSupportService } from './contact-support.service';
import { ContactSupportRequest, ContactSupportRequestSchema } from './contact-support.schema';

@Module({
  imports: [ConfigModule, MongooseModule.forFeature([
    { name: ContactSupportRequest.name, schema: ContactSupportRequestSchema },
    { name: User.name, schema: UserSchema },
  ])],
  controllers: [ContactSupportController],
  providers: [ContactSupportService],
  exports: [ContactSupportService],
})
export class ContactSupportModule {}
