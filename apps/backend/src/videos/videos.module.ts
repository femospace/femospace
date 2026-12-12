import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';
import { Video, VideoSchema } from './schemas/video.schema';
import { LiveStream, LiveStreamSchema } from './schemas/live-stream.schema';
import { StudioScene, StudioSceneSchema, StudioSession, StudioSessionSchema } from './schemas/studio.schema';
import { Post, PostSchema } from '../posts/schemas/post.schema';
import { UsersModule } from '../users/users.module';
import { PostsModule } from '../posts/posts.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
    imports: [
        MongooseModule.forFeature([
            { name: Video.name, schema: VideoSchema },
            { name: LiveStream.name, schema: LiveStreamSchema },
            { name: StudioScene.name, schema: StudioSceneSchema },
            { name: StudioSession.name, schema: StudioSessionSchema },
            { name: Post.name, schema: PostSchema },
        ]),
        UsersModule,
        PostsModule,
        NotificationsModule,
    ],
    controllers: [VideosController],
    providers: [VideosService],
    exports: [VideosService],
})
export class VideosModule { }
