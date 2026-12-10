import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Video, VideoDocument } from './schemas/video.schema';
import { LiveStream, LiveStreamDocument } from './schemas/live-stream.schema';
import { StudioScene, StudioSceneDocument, StudioSession, StudioSessionDocument } from './schemas/studio.schema';
import { UsersService } from '../users/users.service';
import { ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { CreateVideoDto, VideoQueryDto } from './dto/video.dto';
import { v4 as uuidv4 } from 'uuid';
import { PostsService } from '../posts/posts.service';

@Injectable()
export class VideosService {
    constructor(
        @InjectModel(Video.name) private videoModel: Model<VideoDocument>,
        @InjectModel(LiveStream.name) private liveStreamModel: Model<LiveStreamDocument>,
        @InjectModel(StudioScene.name) private studioSceneModel: Model<StudioSceneDocument>,
        @InjectModel(StudioSession.name) private studioSessionModel: Model<StudioSessionDocument>,
        private usersService: UsersService,
        private postsService: PostsService,
    ) { }

    async findAll(requesterId: string, queryDto: VideoQueryDto) {
        const { type, page = 1, limit = 10, search, tags, trending } = queryDto;
        const user = await this.usersService.findById(requesterId);
        const isMinor = user?.isUnder18 || false;
        const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 30);
        const safePage = Math.max(Number(page) || 1, 1);

        const query: any = {
            $or: [{ visibility: 'public' }, { creatorId: requesterId }],
        };
        if (type) query.type = type;
        if (type === 'live') query.isLive = true;
        if (isMinor) query.contentSafetyLevel = 'safe';
        if (search) {
            query.$and = [
                { $or: [{ visibility: 'public' }, { creatorId: requesterId }] },
                { $or: [
                    { title: { $regex: search, $options: 'i' } },
                    { description: { $regex: search, $options: 'i' } },
                ] },
            ];
            delete query.$or;
        }
        if (tags?.length) query.tags = { $in: tags };

        const sort: any = trending ? { 'metrics.views': -1 } : { createdAt: -1 };
        const [videos, total] = await Promise.all([
            this.videoModel.find(query).sort(sort).skip((safePage - 1) * safeLimit).limit(safeLimit).lean().exec(),
            this.videoModel.countDocuments(query),
        ]);

        const data = await Promise.all(videos.map(async (video: any) => {
            const creator = await this.usersService.findById(String(video.creatorId));
            const profile: any = (creator as any)?.profile || {};
            return {
                ...video,
                videoUrl: video.url,
                creator: {
                    _id: String(video.creatorId),
                    username: creator?.username || 'creator',
                    firstName: profile.firstName || '',
                    lastName: profile.lastName || '',
                    avatarUrl: profile.avatarUrl || (creator as any)?.avatarUrl || '',
                    isVerified: Boolean((creator as any)?.isVerified),
                },
                likes: [],
                commentsCount: video.metrics?.comments || 0,
                sharesCount: video.metrics?.shares || 0,
                views: video.metrics?.views || 0,
                viewerCount: video.viewerCount || 0,
            };
        }));

        return { data, meta: { page: safePage, limit: safeLimit, total, hasMore: safePage * safeLimit < total } };
    }

    async create(creatorId: string, data: CreateVideoDto) {
        const user = await this.usersService.findById(creatorId);
        if (!user) throw new NotFoundException('User not found');

        const safetyLevel = this.analyzeContent(data);

        if (user.isUnder18 && safetyLevel === 'restricted') {
            throw new ForbiddenException('This content is not allowed for your age');
        }

        const newVideo = new this.videoModel({
            ...data,
            url: data.url,
            creatorId,
            metrics: { likes: 0, views: 0, shares: 0, comments: 0 },
            contentSafetyLevel: safetyLevel,
        });
        const savedVideo = await newVideo.save();
        try {
            await this.postsService.create(creatorId, {
                ownerType: 'user',
                ownerId: creatorId,
                type: data.type === 'reel' ? 'reel' : 'video',
                content: data.description || data.title,
                visibility: data.visibility || 'public',
                status: 'published',
                media: [{
                    url: data.url,
                    type: 'video',
                    thumbnailUrl: data.thumbnailUrl || data.url,
                }],
            } as any);
        } catch (error) {
            await this.videoModel.findByIdAndDelete(savedVideo._id);
            throw error;
        }
        return savedVideo;
    }

    async startLive(userId: string, data: any) {
        const streamKey = `femo_${uuidv4().replace(/-/g, '')}`;
        const newLive = new this.liveStreamModel({
            userId,
            title: data.title,
            description: data.description,
            streamKey,
            status: 'live',
            visibility: data.visibility || 'public',
            saveAsVideo: data.saveAsVideo || true,
            startedAt: new Date(),
        });

        const videoPlaceholder = new this.videoModel({
            title: data.title,
            description: data.description,
            creatorId: userId,
            type: 'live',
            url: '', // Mock URL
            isLive: true,
            contentSafetyLevel: 'safe',
            metrics: { likes: 0, views: 0, shares: 0, comments: 0 },
        });
        await videoPlaceholder.save();

        const savedLive = await newLive.save();

        return {
            streamId: savedLive._id,
            streamKey: savedLive.streamKey,
            rtmpUrl: 'rtmp://stream.femospace.com/live',
        };
    }

    async endLive(streamId: string) {
        const stream = await this.liveStreamModel.findById(streamId);
        if (!stream) throw new NotFoundException('Stream not found');

        stream.status = 'ended';
        stream.endedAt = new Date();
        await stream.save();

        await this.videoModel.findOneAndUpdate(
            { creatorId: stream.userId.toString(), type: 'live', isLive: true },
            { isLive: false }
        );

        return { success: true };
    }

    private analyzeContent(data: any): 'safe' | 'restricted' {
        // MOCK ANALYSIS
        const title = data.title || '';
        const desc = data.description || '';
        const tags = data.tags || [];
        const contentStr = (title + ' ' + desc + ' ' + tags.join(' ')).toLowerCase();

        const restrictedKeywords = ['adult', 'nsfw', 'porn', 'sexy', 'violence', 'blood', 'gamble'];
        const isRestricted = restrictedKeywords.some(keyword => contentStr.includes(keyword));

        return isRestricted ? 'restricted' : 'safe';
    }

    async findOne(id: string, requesterId?: string) {
        const video = await this.videoModel.findById(id).exec();
        if (!video) throw new NotFoundException('Video not found');

        // Safety Block Check
        if (requesterId && video.contentSafetyLevel === 'restricted') {
            const user = await this.usersService.findById(requesterId);
            if (user?.isUnder18) {
                // Hard block: behave as if it does not exist
                throw new NotFoundException('Video not found');
            }
        }

        return video;
    }

    async like(id: string) {
        return this.videoModel.findByIdAndUpdate(
            id,
            { $inc: { 'metrics.likes': 1 } },
            { new: true },
        );
    }

    async view(id: string) {
        return this.videoModel.findByIdAndUpdate(
            id,
            { $inc: { 'metrics.views': 1 } },
            { new: true },
        );
    }

    // --- LIVE STUDIO ---

    async getStudioScenes(userId: string) {
        let scenes = await this.studioSceneModel.find({ userId }).sort({ order: 1 }).exec();

        // Ensure at least one default scene exists
        if (scenes.length === 0) {
            const defaultScene = new this.studioSceneModel({
                userId,
                name: 'Scene 1',
                order: 0,
                sources: []
            });
            await defaultScene.save();
            scenes = [defaultScene];
        }

        return scenes;
    }

    async saveStudioScenes(userId: string, scenes: any[]) {
        // Simple implementation: delete old and save new (or bulk update)
        // For production, a more careful diff/update would be better
        await this.studioSceneModel.deleteMany({ userId });

        const newScenes = scenes.map((s, index) => ({
            ...s,
            userId,
            order: index
        }));

        return this.studioSceneModel.insertMany(newScenes);
    }

    async startStudioSession(userId: string, data: any) {
        const streamKey = `femo_studio_${uuidv4().replace(/-/g, '')}`;
        const newSession = new this.studioSessionModel({
            userId,
            status: 'active',
            streamKey,
            rtmpUrl: 'rtmp://stream.femospace.com/live',
            config: data.config
        });

        // Also create a LiveStream record for the public feed
        const liveStream = new this.liveStreamModel({
            userId,
            title: data.title || 'Studio Stream',
            description: data.description || '',
            streamKey,
            status: 'live',
            visibility: data.visibility || 'public',
            saveAsVideo: data.saveAsVideo !== false,
            startedAt: new Date(),
        });
        await liveStream.save();

        const videoPlaceholder = new this.videoModel({
            title: data.title || 'Studio Stream',
            description: data.description || '',
            creatorId: userId,
            type: 'live',
            url: '',
            isLive: true,
            contentSafetyLevel: 'safe',
            metrics: { likes: 0, views: 0, shares: 0, comments: 0 },
        });
        await videoPlaceholder.save();

        return newSession.save();
    }

    async endStudioSession(sessionId: string) {
        const session = await this.studioSessionModel.findById(sessionId);
        if (!session) throw new NotFoundException('Session not found');

        session.status = 'ended';
        session.endedAt = new Date();
        await session.save();

        // End associated live stream
        await this.liveStreamModel.findOneAndUpdate(
            { streamKey: session.streamKey },
            { status: 'ended', endedAt: new Date() }
        );

        await this.videoModel.findOneAndUpdate(
            { creatorId: session.userId, type: 'live', isLive: true },
            { isLive: false }
        );

        return { success: true };
    }
}
