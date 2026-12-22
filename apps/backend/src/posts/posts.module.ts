import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PostsService } from './posts.service';
import { PostsController } from './posts.controller';
import { Post, PostSchema } from './schemas/post.schema';
import { Video, VideoSchema } from '../videos/schemas/video.schema';
import { Comment, CommentSchema } from './schemas/comment.schema';
import { Reaction, ReactionSchema } from './schemas/reaction.schema';
import { UsersModule } from '../users/users.module';
import { FollowsModule } from '../follows/follows.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CreatorEntity, CreatorEntitySchema } from '../creator-studio/schemas/creator-entity.schema';
import { CreatorStudioNotification, CreatorStudioNotificationSchema, CreatorStudioSettings, CreatorStudioSettingsSchema } from '../creator-studio/schemas/creator-studio-preferences.schema';

@Module({
    imports: [
        MongooseModule.forFeature([
            { name: Post.name, schema: PostSchema },
            { name: Video.name, schema: VideoSchema },
            { name: Comment.name, schema: CommentSchema },
            { name: Reaction.name, schema: ReactionSchema },
            { name: CreatorEntity.name, schema: CreatorEntitySchema },
            { name: CreatorStudioNotification.name, schema: CreatorStudioNotificationSchema },
            { name: CreatorStudioSettings.name, schema: CreatorStudioSettingsSchema },
        ]),
        UsersModule,
        FollowsModule,
        NotificationsModule,
    ],
    controllers: [PostsController],
    providers: [PostsService],
    exports: [PostsService],
})
export class PostsModule { }
