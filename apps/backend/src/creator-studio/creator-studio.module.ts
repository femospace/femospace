import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CreatorEntity, CreatorEntitySchema } from './schemas/creator-entity.schema';
import { CreatorStudioController } from './creator-studio.controller';
import { CreatorStudioService } from './creator-studio.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [MongooseModule.forFeature([{name:CreatorEntity.name,schema:CreatorEntitySchema}]),NotificationsModule],
  controllers:[CreatorStudioController],
  providers:[CreatorStudioService],
  exports:[CreatorStudioService],
})
export class CreatorStudioModule {}
