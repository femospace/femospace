import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CreatorEntity, CreatorEntitySchema } from './schemas/creator-entity.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { CreatorStudioNotification, CreatorStudioNotificationSchema, CreatorStudioSettings, CreatorStudioSettingsSchema } from './schemas/creator-studio-preferences.schema';
import { CreatorStudioController } from './creator-studio.controller';
import { CreatorStudioService } from './creator-studio.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule, MongooseModule.forFeature([
    {name:CreatorEntity.name,schema:CreatorEntitySchema},
    {name:User.name,schema:UserSchema},
    {name:CreatorStudioNotification.name,schema:CreatorStudioNotificationSchema},
    {name:CreatorStudioSettings.name,schema:CreatorStudioSettingsSchema},
  ])],
  controllers:[CreatorStudioController],
  providers:[CreatorStudioService],
  exports:[CreatorStudioService],
})
export class CreatorStudioModule {}
