import { Injectable, OnModuleInit, ForbiddenException, NotFoundException, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Video, VideoDocument } from './schemas/video.schema';
import { LiveStream, LiveStreamDocument } from './schemas/live-stream.schema';
import { StudioScene, StudioSceneDocument, StudioSession, StudioSessionDocument } from './schemas/studio.schema';
import { UsersService } from '../users/users.service';
import { CreateVideoDto, UpdateVideoDto, VideoQueryDto } from './dto/video.dto';
import { v4 as uuidv4 } from 'uuid';
import { createHmac } from 'crypto';
import { PostsService } from '../posts/posts.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreatorEntity, CreatorEntityDocument } from '../creator-studio/schemas/creator-entity.schema';

@Injectable()
export class VideosService {
    constructor(
        @InjectModel(Video.name) private videoModel: Model<VideoDocument>,
        @InjectModel(LiveStream.name) private liveStreamModel: Model<LiveStreamDocument>,
        @InjectModel(StudioScene.name) private studioSceneModel: Model<StudioSceneDocument>,
        @InjectModel(StudioSession.name) private studioSessionModel: Model<StudioSessionDocument>,
        @InjectModel(CreatorEntity.name) private creatorEntityModel: Model<CreatorEntityDocument>,
        private usersService: UsersService,
        private postsService: PostsService,
        private notificationsService: NotificationsService,
    ) { }

    private signedMediaUrl(url?: string) {
        if (!url || !url.includes('/videos/files/')) return url;
        const secret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET;
        if (!secret) return url;
        const fileId = url.split('/videos/files/')[1]?.split(/[?#]/)[0];
        if (!fileId) return url;
        const expires = Math.floor(Date.now() / 1000) + 1800;
        const signature = createHmac('sha256', secret).update(fileId + '.' + expires).digest('hex');
        return url + '?access=' + expires + '.' + signature;
    }
    private liveKitConfig() {
        return {
            url: process.env.LIVEKIT_URL,
            apiKey: process.env.LIVEKIT_API_KEY,
            apiSecret: process.env.LIVEKIT_API_SECRET,
        };
    }

    private hasLiveKitConfig() {
        const { url, apiKey, apiSecret } = this.liveKitConfig();
        return Boolean(url && apiKey && apiSecret);
    }

    private signLiveKitJwt(payload: Record<string, any>, secret: string) {
        const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
        const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
        const input = header + '.' + body;
        const signature = createHmac('sha256', secret).update(input).digest('base64url');
        return input + '.' + signature;
    }

    private async liveKitRequest(method: string, roomName: string, body: Record<string, any>, permissions: { roomCreate?: boolean; roomAdmin?: boolean }) {
        const { url, apiKey, apiSecret } = this.liveKitConfig();
        if (!url || !apiKey || !apiSecret) throw new ServiceUnavailableException('Live streaming is not configured on the server.');
        const now = Math.floor(Date.now() / 1000);
        const apiToken = this.signLiveKitJwt({
            iss: apiKey, sub: 'femospace-server', nbf: now - 5, exp: now + 60,
            video: { roomCreate: Boolean(permissions.roomCreate), roomAdmin: Boolean(permissions.roomAdmin), ...(permissions.roomAdmin ? { room: roomName } : {}) },
        }, apiSecret);
        const httpUrl = url.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
        const response = await fetch(httpUrl + '/twirp/livekit.RoomService/' + method, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + apiToken, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw new ServiceUnavailableException('LiveKit room service request failed (' + response.status + ').');
        return response.json();
    }

    private async createLiveKitToken(roomName: string, userId: string, canPublish: boolean) {
        const { url, apiKey, apiSecret } = this.liveKitConfig();
        if (!url || !apiKey || !apiSecret) throw new ServiceUnavailableException('Live streaming is temporarily unavailable because LiveKit is not configured.');
        const now = Math.floor(Date.now() / 1000);
        const token = this.signLiveKitJwt({
            iss: apiKey, sub: userId, nbf: now - 5, exp: now + 7200,
            video: { roomJoin: true, room: roomName, canPublish, canSubscribe: true, canPublishData: true },
        }, apiSecret);
        return { serverUrl: url, token };
    }

    async findAll(requesterId: string, queryDto: VideoQueryDto) {
        const { type, page = 1, limit = 10, search, tags, trending, creatorId, ownerId, savedOnly } = queryDto;
        // Legacy demo accounts can contain non-ObjectId IDs; avoid Mongoose CastErrors.
        const requesterIsObjectId = typeof requesterId === 'string' && Types.ObjectId.isValid(requesterId);
        const user = requesterIsObjectId ? await this.usersService.findById(requesterId) : null;
        const isMinor = user?.isUnder18 || false;
        const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 30);
        const safePage = Math.max(Number(page) || 1, 1);
        const accessibleEntities = requesterIsObjectId ? await this.creatorEntityModel.find({ status: 'active', $or: [{ ownerId: requesterId }, { members: { $elemMatch: { userId: new Types.ObjectId(requesterId), status: 'active' } } }] }).distinct('_id').exec() : [];
        const query: any = { $or: [{ visibility: 'public' }, { creatorId: requesterId }, { ownerId: { $in: accessibleEntities } }], creatorId: { $ne: 'sys-admin' }, url: { $nin: ['', null] } };
        if (type) query.type = type;
        if (creatorId && Types.ObjectId.isValid(creatorId)) query.creatorId = creatorId;
        // Creator-space videos are owned by the Page/Group/Channel entity, while
        // creatorId remains the uploading user. Filter on ownerId for entity profiles.
        if (ownerId && Types.ObjectId.isValid(ownerId)) {
            query.ownerId = new Types.ObjectId(ownerId);
            query.$or = [
                { visibility: 'public' },
                { creatorId: requesterId },
                { ownerId: { $in: accessibleEntities } },
            ];
        }
        if (savedOnly === 'true') query.savedBy = requesterId;
        if (type === 'live') query.isLive = true;
        if (isMinor) query.contentSafetyLevel = 'safe';
        if (search) {
            query.$and = [
                { $or: [{ visibility: 'public' }, { creatorId: requesterId }] },
                { $or: [{ title: { $regex: search, $options: 'i' } }, { description: { $regex: search, $options: 'i' } }] },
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
            const creatorId = String(video.creatorId || '');
            const creator = Types.ObjectId.isValid(creatorId) ? await this.usersService.findById(creatorId) : null;
            const profile: any = (creator as any)?.profile || {};
            const ownerEntity = video.ownerId && Types.ObjectId.isValid(String(video.ownerId))
                ? await this.creatorEntityModel.findById(video.ownerId).select('isVip vipExpiresAt isCreatorCertified name slug avatarUrl').lean().exec()
                : null;
            const liveStream = video.type === 'live' && video.liveStreamId
                ? await this.liveStreamModel.findById(video.liveStreamId).select('currentViewers').lean().exec()
                : null;
            const postStats = video.postId ? await this.postsService.getPostEngagementSnapshot(String(video.postId), requesterId) : null;
            return {
                ...video,
                ...(postStats ? {
                    metrics: { ...(video.metrics || {}), views: postStats.views, likes: postStats.likes, comments: postStats.comments, shares: postStats.shares, saves: postStats.saves },
                    likes: postStats.likedBy,
                    isLiked: postStats.isLiked,
                    isSaved: postStats.isSaved,
                } : {}),
                videoUrl: video.visibility === 'private' ? this.signedMediaUrl(video.url) : video.url,
                thumbnailUrl: video.visibility === 'private' ? this.signedMediaUrl(video.thumbnailUrl) : video.thumbnailUrl,
                creator: {
                    _id: String(video.creatorId),
                    username: creator?.username || 'creator',
                    firstName: profile.firstName || '',
                    lastName: profile.lastName || '',
                    avatarUrl: profile.avatarUrl || (creator as any)?.avatarUrl || '',
                    isVerified: Boolean((creator as any)?.isVerified),
                    isVip: Boolean(((creator as any)?.isVip && (!(creator as any)?.vipExpiresAt || new Date((creator as any).vipExpiresAt).getTime() > Date.now())) || ((ownerEntity as any)?.isVip && (!(ownerEntity as any)?.vipExpiresAt || new Date((ownerEntity as any).vipExpiresAt).getTime() > Date.now()))),
                    isCreatorCertified: Boolean((creator as any)?.isCreatorCertified || (ownerEntity as any)?.isCreatorCertified),
                },
                likes: postStats?.likedBy || (video.likes || []).map((id: any) => String(id)),
                isLiked: postStats?.isLiked ?? (video.likes || []).some((id: any) => String(id) === requesterId),
                isSaved: postStats?.isSaved ?? (video.savedBy || []).some((id: any) => String(id) === requesterId),
                commentsCount: postStats?.comments ?? video.metrics?.comments ?? 0,
                sharesCount: postStats?.shares ?? video.metrics?.shares ?? 0,
                views: postStats?.views ?? video.metrics?.views ?? 0,
                ownerIsCreatorCertified: Boolean((ownerEntity as any)?.isCreatorCertified),
                creatorEntity: ownerEntity ? { isVip: Boolean((ownerEntity as any).isVip && (!(ownerEntity as any).vipExpiresAt || new Date((ownerEntity as any).vipExpiresAt).getTime() > Date.now())), vipExpiresAt: (ownerEntity as any).vipExpiresAt || null, isCreatorCertified: Boolean((ownerEntity as any).isCreatorCertified), name: (ownerEntity as any).name, slug: (ownerEntity as any).slug, avatarUrl: (ownerEntity as any).avatarUrl } : undefined,
                viewerCount: (liveStream as any)?.currentViewers || 0,
            };
        }));
        return { data, meta: { page: safePage, limit: safeLimit, total, hasMore: safePage * safeLimit < total } };
    }

    async create(creatorId: string, data: CreateVideoDto) {
        const user = await this.usersService.findById(creatorId);
        if (!user) throw new NotFoundException('User not found');
        const ownerType = data.ownerType || 'user';
        let ownerId = creatorId;
        let effectiveVisibility = data.visibility || 'public';
        if (ownerType === 'user') {
            if (data.ownerId && String(data.ownerId) !== creatorId) throw new ForbiddenException('Cannot publish a video as another user');
        } else {
            if (!['page','group','channel'].includes(ownerType) || !data.ownerId || !Types.ObjectId.isValid(data.ownerId)) throw new BadRequestException('A valid Page, Group or Channel is required');
            const entity = await this.creatorEntityModel.findById(data.ownerId).exec();
            if (!entity || entity.status !== 'active' || entity.type !== ownerType) throw new NotFoundException('Publishing destination not found');
            const permitted = String(entity.ownerId) === creatorId || entity.members.some(member => String(member.userId) === creatorId && member.status === 'active' && ['owner','admin','author'].includes(member.role));
            if (!permitted) throw new ForbiddenException('You do not have permission to publish to this destination');
            ownerId = String(entity._id);
            if (entity.visibility !== 'public' && effectiveVisibility === 'public') effectiveVisibility = 'private';
        }
        const safetyLevel = this.analyzeContent(data);
        if (user.isUnder18 && safetyLevel === 'restricted') throw new ForbiddenException('This content is not allowed for your age');
        const newVideo = new this.videoModel({
            ...data, url: data.url, creatorId, ownerType, ownerId: new Types.ObjectId(ownerId), visibility: effectiveVisibility,
            metrics: { likes: 0, views: 0, shares: 0, comments: 0 },
            likes: [], savedBy: [], contentSafetyLevel: safetyLevel,
        });
        const savedVideo = await newVideo.save();
        try {
            const post = await this.postsService.create(creatorId, {
                ownerType, ownerId,
                type: data.type === 'reel' ? 'reel' : 'video',
                content: data.description || data.title,
                visibility: effectiveVisibility, status: 'published',
                media: [{ url: data.url, type: 'video', metadata: { videoId: String(savedVideo._id) }, ...(data.thumbnailUrl ? { thumbnailUrl: data.thumbnailUrl } : {}) }],
            } as any);
            savedVideo.postId = (post as any)._id;
            await savedVideo.save();
        } catch (error) {
            await this.videoModel.findByIdAndDelete(savedVideo._id);
            throw error;
        }
        return savedVideo;
    }

    async startLive(userId: string, data: any) {
        const user = await this.usersService.findById(userId);
        if (!user) throw new NotFoundException('User not found');
        if (!String(data?.title || '').trim()) throw new BadRequestException('A stream title is required');
        if (!this.hasLiveKitConfig()) throw new ServiceUnavailableException('Live streaming is not configured on the server.');
        const roomName = `femo-live-${uuidv4()}`;
        await this.liveKitRequest('CreateRoom', roomName, { name: roomName, empty_timeout: 300, max_participants: 100 }, { roomCreate: true });
        try {
            const video = await new this.videoModel({
                title: String(data.title).trim().slice(0, 120),
                description: String(data.description || '').slice(0, 2000),
                url: roomName,
                thumbnailUrl: data.thumbnailUrl,
                creatorId: userId,
                type: 'live',
                visibility: ['public', 'private', 'unlisted'].includes(data.visibility) ? data.visibility : 'public',
                isLive: true,
                likes: [],
                savedBy: [],
                metrics: { likes: 0, views: 0, shares: 0, comments: 0 },
                contentSafetyLevel: 'safe',
            }).save();
            const stream = await new this.liveStreamModel({
                userId,
                title: video.title,
                description: video.description,
                streamKey: uuidv4(),
                roomName,
                streamUrl: roomName,
                status: 'live',
                startedAt: new Date(),
                saveAsVideo: Boolean(data.saveAsVideo),
                visibility: video.visibility,
                videoId: video._id,
            }).save();
            const feedPost = await this.postsService.create(userId, {
                ownerType: 'user', ownerId: userId, type: 'video',
                content: '🔴 LIVE NOW: ' + video.title, visibility: video.visibility,
                status: 'published', media: [{ url: 'live:' + String(stream._id), type: 'video', metadata: { liveStreamId: String(stream._id), isLive: true } }],
            } as any);
            await this.videoModel.findByIdAndUpdate(video._id, { liveStreamId: stream._id, postId: (feedPost as any)._id });
            const credentials = await this.createLiveKitToken(roomName, userId, true);
            return { streamId: String(stream._id), videoId: String(video._id), roomName, ...credentials };
        } catch (error) {
            await this.liveKitRequest('DeleteRoom', roomName, { room: roomName }, { roomCreate: true }).catch(() => undefined);
            throw error;
        }
    }

    async getLiveToken(streamId: string, userId: string) {
        const stream = await this.liveStreamModel.findById(streamId).exec();
        if (!stream || stream.status !== 'live' || !stream.roomName) throw new NotFoundException('Live stream is not available');
        if (stream.visibility === 'private' && String(stream.userId) !== userId) throw new ForbiddenException('This live stream is private');
        const credentials = await this.createLiveKitToken(stream.roomName, userId, String(stream.userId) === userId);
        if (String(stream.userId) !== userId) {
            stream.totalViews = (stream.totalViews || 0) + 1;
            await stream.save();
            if (stream.videoId) {
                const video = await this.videoModel.findById(stream.videoId).select('postId').lean().exec();
                if (video?.postId) await this.postsService.recordView(String(video.postId));
                else await this.videoModel.findByIdAndUpdate(stream.videoId, { $inc: { 'metrics.views': 1 } });
            }
        }
        return { streamId, videoId: String(stream.videoId || ''), roomName: stream.roomName, title: stream.title, ...credentials };
    }

    async refreshLiveMetrics(streamId: string, requesterId: string) {
        const stream = await this.liveStreamModel.findById(streamId).exec();
        if (!stream) throw new NotFoundException('Stream not found');
        if (String(stream.userId) !== requesterId) throw new ForbiddenException('Only the broadcaster can view stream analytics');
        if (!this.hasLiveKitConfig() || !stream.roomName) return { currentViewers: 0 };
        const response: any = await this.liveKitRequest('ListParticipants', stream.roomName, { room: stream.roomName }, { roomAdmin: true });
        const participants = Array.isArray(response?.participants) ? response.participants : [];
        const currentViewers = Math.max(0, participants.length - 1);
        stream.currentViewers = currentViewers;
        stream.peakViewers = Math.max(stream.peakViewers || 0, currentViewers);
        await stream.save();
        return { currentViewers, peakViewers: stream.peakViewers, totalViews: stream.totalViews };
    }

    async endLive(streamId: string, requesterId: string) {
        const stream = await this.liveStreamModel.findById(streamId).exec();
        if (!stream) throw new NotFoundException('Stream not found');
        if (String(stream.userId) !== requesterId) throw new ForbiddenException('Only the broadcaster can end this stream');
        if (stream.status !== 'ended') {
            if (this.hasLiveKitConfig() && stream.roomName) await this.liveKitRequest('DeleteRoom', stream.roomName, { room: stream.roomName }, { roomCreate: true }).catch(() => undefined);
            stream.status = 'ended';
            stream.endedAt = new Date();
            stream.currentViewers = 0;
            await stream.save();
            if (stream.videoId) await this.videoModel.findByIdAndUpdate(stream.videoId, { isLive: false });
        }
        return { success: true, streamId };
    }

    async saveLiveRecording(streamId: string, requesterId: string, data: { url: string; duration?: number }) {
        const stream = await this.liveStreamModel.findById(streamId).exec();
        if (!stream) throw new NotFoundException('Stream not found');
        if (String(stream.userId) !== requesterId) throw new ForbiddenException('Only the broadcaster can save this recording');
        if (!stream.saveAsVideo) throw new BadRequestException('Recording was not enabled for this live stream');
        // The browser finalizes and uploads its local recording before the LiveKit room is closed.
        // Allow attachment while the stream is still marked live; the frontend ends it immediately afterward.
        if (!['live', 'ended'].includes(stream.status)) throw new BadRequestException('This live stream cannot accept a recording in its current state');
        if (!data?.url || !/\/videos\/files\/[a-f0-9]{24}/i.test(data.url)) throw new BadRequestException('A valid uploaded recording URL is required');
        if (!stream.videoId) throw new NotFoundException('Live video record not found');
        const video = await this.videoModel.findById(stream.videoId).exec();
        if (!video) throw new NotFoundException('Live video record not found');
        video.url = data.url;
        // Short live recordings become Reels automatically; longer recordings become Videos.
        // Keep the threshold inclusive so a recording of exactly 90 seconds is a Reel.
        video.duration = Math.max(0, Number(data.duration) || 0);
        video.type = video.duration > 0 && video.duration < 90 ? 'reel' : 'video';
        video.isLive = false;
        await video.save();
        if (video.postId) {
            await this.postsService.updateVideoPost(requesterId, String(video.postId), {
                content: video.description || video.title,
                visibility: video.visibility,
                type: video.type === 'reel' ? 'reel' : 'video',
                media: [{ url: data.url, type: video.type === 'reel' ? 'reel' : 'video', metadata: { videoId: String(video._id) }, ...(video.thumbnailUrl ? { thumbnailUrl: video.thumbnailUrl } : {}) }],
            });
        }
        stream.savedVideoId = video._id as any;
        await stream.save();
        return { success: true, videoId: String(video._id), url: video.url, type: video.type };
    }

    private analyzeContent(data: any): 'safe' | 'restricted' {
        const contentStr = ((data.title || '') + ' ' + (data.description || '') + ' ' + (data.tags || []).join(' ')).toLowerCase();
        return ['adult', 'nsfw', 'porn', 'sexy', 'violence', 'blood', 'gamble'].some(keyword => contentStr.includes(keyword)) ? 'restricted' : 'safe';
    }

    async findOne(id: string, requesterId?: string) {
        const video = await this.videoModel.findById(id).exec();
        if (!video) throw new NotFoundException('Video not found');
        if (video.visibility === 'private' && String(video.creatorId) !== requesterId) {
            const entity = video.ownerId ? await this.creatorEntityModel.findById(video.ownerId).select('ownerId members status').lean().exec() : null;
            const member = Boolean(entity && entity.status === 'active' && (String(entity.ownerId) === requesterId || entity.members.some((m:any) => String(m.userId) === requesterId && m.status === 'active')));
            if (!member) throw new NotFoundException('Video not found');
        }
        if (requesterId && video.contentSafetyLevel === 'restricted') {
            const user = await this.usersService.findById(requesterId);
            if (user?.isUnder18) throw new NotFoundException('Video not found');
        }
        return video;
    }

    async like(id: string, userId: string) {
        const video = await this.findOne(id, userId);
        const alreadyLiked = (video.likes || []).some((item: any) => String(item) === userId);
        if (alreadyLiked) {
            if (video.postId) return { ...(await this.postsService.react(userId, String(video.postId), 'like')), liked: false };
            await this.videoModel.findByIdAndUpdate(id, { $pull: { likes: userId }, $inc: { 'metrics.likes': -1 } });
            return { liked: false };
        }
        if (video.postId) return { ...(await this.postsService.react(userId, String(video.postId), 'like')), liked: true };
        await this.videoModel.findByIdAndUpdate(id, { $addToSet: { likes: userId }, $inc: { 'metrics.likes': 1 } });
        if (String(video.creatorId) !== userId) {
            const actor = await this.usersService.findById(userId);
            const senderName = [actor?.profile?.firstName, actor?.profile?.lastName].filter(Boolean).join(' ') || actor?.username || 'Someone';
            await this.notificationsService.createNotification({
                userId: String(video.creatorId), type: 'like', category: 'social', title: 'New like',
                message: `${senderName} liked your ${video.type === 'reel' ? 'reel' : 'video'}.`,
                senderId: userId, senderName, senderUsername: actor?.username, senderAvatarUrl: actor?.profile?.avatarUrl,
                entityType: video.type || 'video', entityId: id, priority: 'medium',
            });
        }
        return { liked: true };
    }

    async save(id: string, userId: string) {
        const video = await this.findOne(id, userId);
        const alreadySaved = (video.savedBy || []).some((item: any) => String(item) === userId);
        if (video.postId) return this.postsService.savePost(userId, String(video.postId));
        await this.videoModel.findByIdAndUpdate(id, alreadySaved ? { $pull: { savedBy: userId } } : { $addToSet: { savedBy: userId } });
        return { saved: !alreadySaved };
    }

    async view(id: string, userId: string) {
        const video = await this.findOne(id, userId);
        if (video.postId) return this.postsService.recordView(String(video.postId));
        return this.videoModel.findByIdAndUpdate(id, { $inc: { 'metrics.views': 1 } }, { new: true });
    }

    async viewByPost(postId: string, userId: string) {
        if (!Types.ObjectId.isValid(postId)) throw new NotFoundException('Video post not found');
        const video = await this.videoModel.findOne({ postId: new Types.ObjectId(postId) }).select('_id').lean().exec();
        if (!video) throw new NotFoundException('Linked video not found');
        return this.view(String(video._id), userId);
    }

    async getVideoComments(id: string, requesterId: string) {
        const video = await this.findOne(id, requesterId);
        if (!video.postId) return [];
        return this.postsService.getComments(String(video.postId));
    }

    async addVideoComment(id: string, userId: string, content: string, parentId?: string) {
        const video = await this.findOne(id, userId);
        if (!video.postId) throw new BadRequestException('Comments are not available for this video');
        const text = String(content || '').trim();
        if (!text || text.length > 2000) throw new BadRequestException('Comment must be between 1 and 2000 characters');
        const comment = await this.postsService.addComment(userId, String(video.postId), text, parentId);
        return comment;
    }

    async shareVideo(id: string, userId: string) {
        const video = await this.findOne(id, userId);
        if (video.visibility === 'private') throw new ForbiddenException('Private videos cannot be shared publicly.');
        await this.postsService.create(userId, {
            ownerType: 'user', ownerId: userId, type: 'video',
            content: 'Shared a video: ' + video.title,
            visibility: 'public', status: 'published',
            media: [{ url: video.url, type: 'video', thumbnailUrl: video.thumbnailUrl || video.url }],
            parentId: video.postId,
        } as any);
        if (video.postId) await this.postsService.sharePost(String(video.postId));
        else await this.videoModel.findByIdAndUpdate(id, { $inc: { 'metrics.shares': 1 } });
        return { success: true };
    }

    async updateVideo(id: string, userId: string, data: UpdateVideoDto) {
        const video = await this.findOne(id, userId);
        if (String(video.creatorId) !== userId) throw new ForbiddenException('You can only edit your own videos');
        const update: any = {};
        for (const field of ['title', 'description', 'thumbnailUrl', 'tags', 'visibility', 'category']) {
            if ((data as any)[field] !== undefined) update[field] = (data as any)[field];
        }
        if (update.title !== undefined && !String(update.title).trim()) throw new BadRequestException('Video title cannot be empty');
        await this.videoModel.findByIdAndUpdate(id, { $set: update });
        if (video.postId) {
            await this.postsService.updateVideoPost(userId, String(video.postId), {
                content: (update.description !== undefined ? update.description : video.description) || (update.title !== undefined ? update.title : video.title),
                visibility: update.visibility || video.visibility,
                media: [{ url: video.url, type: 'video', ...((update.thumbnailUrl || video.thumbnailUrl) ? { thumbnailUrl: update.thumbnailUrl || video.thumbnailUrl } : {}) }],
            });
        }
        return this.videoModel.findById(id).exec();
    }
    async deleteVideo(id: string, userId: string) {
        const video = await this.videoModel.findById(id).exec();
        if (!video) throw new NotFoundException('Video not found');
        if (String(video.creatorId) !== userId) throw new ForbiddenException('You can only delete your own videos');
        if (video.type === 'live' && video.isLive) throw new BadRequestException('End the live stream before deleting it');
        if (video.postId) await this.postsService.delete(userId, String(video.postId));
        await video.deleteOne();
        return { success: true };
    }

    async getStudioScenes(userId: string) {
        let scenes = await this.studioSceneModel.find({ userId }).sort({ order: 1 }).exec();
        if (scenes.length === 0) {
            const defaultScene = new this.studioSceneModel({ userId, name: 'Scene 1', order: 0, sources: [] });
            await defaultScene.save();
            scenes = [defaultScene];
        }
        return scenes;
    }

    async saveStudioScenes(userId: string, scenes: any[]) {
        if (!Array.isArray(scenes) || scenes.length > 20) throw new BadRequestException('Invalid scene list');
        await this.studioSceneModel.deleteMany({ userId });
        return this.studioSceneModel.insertMany(scenes.map((scene, index) => ({ ...scene, userId, order: index })));
    }

    async startStudioSession(userId: string, data: any) {
        const live = await this.startLive(userId, data);
        const session = await new this.studioSessionModel({
            userId, status: 'active', startedAt: new Date(), streamKey: live.streamId,
            config: { roomName: live.roomName, videoId: live.videoId },
        }).save();
        return { ...live, sessionId: String(session._id) };
    }

    async endStudioSession(sessionId: string, userId: string) {
        const session = await this.studioSessionModel.findById(sessionId).exec();
        if (!session) throw new NotFoundException('Session not found');
        if (String(session.userId) !== userId) throw new ForbiddenException('Only the session owner can end it');
        session.status = 'ended';
        session.endedAt = new Date();
        await session.save();
        return this.endLive(session.streamKey, userId);
    }
}
