import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Post, PostDocument } from './schemas/post.schema';
import { Comment, CommentDocument } from './schemas/comment.schema';
import { Reaction, ReactionDocument } from './schemas/reaction.schema';
import { CreatePostDto } from './dto/create-post.dto';
import { UsersService } from '../users/users.service';
import { FollowsService } from '../follows/follows.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreatorEntity, CreatorEntityDocument } from '../creator-studio/schemas/creator-entity.schema';
import { Video, VideoDocument } from '../videos/schemas/video.schema';
import { CreatorStudioNotification, CreatorStudioNotificationDocument, CreatorStudioSettings, CreatorStudioSettingsDocument } from '../creator-studio/schemas/creator-studio-preferences.schema';

@Injectable()
export class PostsService {
    constructor(
        @InjectModel(Post.name) private postModel: Model<PostDocument>,
        @InjectModel(Video.name) private videoModel: Model<VideoDocument>,
        @InjectModel(Comment.name) private commentModel: Model<CommentDocument>,
        @InjectModel(Reaction.name) private reactionModel: Model<ReactionDocument>,
        @InjectModel(CreatorEntity.name) private creatorEntityModel: Model<CreatorEntityDocument>,
        @InjectModel(CreatorStudioNotification.name) private creatorNotifications: Model<CreatorStudioNotificationDocument>,
        @InjectModel(CreatorStudioSettings.name) private creatorSettings: Model<CreatorStudioSettingsDocument>,
        private usersService: UsersService,
        private followsService: FollowsService,
        private notificationsService: NotificationsService,
    ) { }

    async create(userId: string, createPostDto: CreatePostDto): Promise<PostDocument> {
        const user = await this.usersService.findById(userId);
        if (!user) throw new NotFoundException('User not found');
        if (!Types.ObjectId.isValid(createPostDto.ownerId)) throw new ForbiddenException('Invalid publishing destination');
        let actualOwnerId = new Types.ObjectId(userId);
        let effectiveVisibility = createPostDto.visibility || 'public';
        let notificationRecipients: string[] = [];
        let creatorEntitySnapshot: any = null;
        if (createPostDto.ownerType === 'user') {
            if (String(createPostDto.ownerId) !== String(userId)) throw new ForbiddenException('Cannot post as another user');
        } else if (['page', 'group', 'channel'].includes(createPostDto.ownerType)) {
            const entity = await this.creatorEntityModel.findById(createPostDto.ownerId).exec();
            if (!entity || entity.status !== 'active' || entity.type !== createPostDto.ownerType) throw new NotFoundException('Publishing destination not found');
            const isOwner = String(entity.ownerId) === String(userId);
            const isAdmin = entity.members.some(member => String(member.userId) === String(userId) && member.status === 'active' && ['owner','admin','author'].includes(member.role));
            if (!isOwner && !isAdmin) throw new ForbiddenException('You do not have publishing permission for this destination');
            actualOwnerId = entity._id as Types.ObjectId;
            creatorEntitySnapshot = { id:String(entity._id), type:entity.type, name:entity.name, slug:entity.slug, avatarUrl:entity.avatarUrl || '', coverUrl:entity.coverUrl || '', isVip: Boolean((entity as any).isVip && (!(entity as any).vipExpiresAt || new Date((entity as any).vipExpiresAt).getTime() > Date.now())), vipExpiresAt: (entity as any).vipExpiresAt || null, isCreatorCertified: Boolean((entity as any).isCreatorCertified) };
            if (entity.visibility !== 'public' && effectiveVisibility === 'public') effectiveVisibility = entity.type === 'channel' ? 'subscribers' : entity.type === 'group' ? 'members' : 'private';
            notificationRecipients = entity.members
                .filter(member => member.status === 'active' && (entity.type !== 'channel' || member.role === 'subscriber'))
                .map(member => String(member.userId)).filter(id => id !== String(userId));
        } else if (createPostDto.ownerType === 'business') {
            // Preserve the existing business-post compatibility while keeping ownership tied to the signed-in user.
            if (String(createPostDto.ownerId) !== String(userId)) throw new ForbiddenException('Cannot post as another user');
        } else {
            throw new ForbiddenException('This publishing destination is not supported');
        }

        // Run automatic content analysis
        const safetyLevel = this.analyzeContent(createPostDto);

        // UPLOAD RESTRICTION (UNDER-18)
        if (user.isUnder18 && safetyLevel === 'restricted') {
            throw new ForbiddenException('This content is not allowed for your age');
        }

        const createdPost = new this.postModel({
            ...createPostDto,
            visibility: effectiveVisibility,
            ownerId: actualOwnerId,
            creatorEntity: creatorEntitySnapshot,
            contentSafetyLevel: safetyLevel,
        });

        const savedPost = await createdPost.save();
        if (creatorEntitySnapshot) {
            const preferences:any = await this.creatorSettings.findOne({userId:new Types.ObjectId(userId)}).lean().exec();
            if (preferences?.inAppNotifications !== false && preferences?.contentPerformance !== false) {
                const entity = await this.creatorEntityModel.findById(creatorEntitySnapshot.id).select('ownerId').lean().exec();
                if (entity && String(entity.ownerId) !== String(userId)) {
                    await this.creatorNotifications.create({recipientId:entity.ownerId,creatorEntityId:new Types.ObjectId(creatorEntitySnapshot.id),type:'new_post',title:'New content published',message:'New content was published to '+creatorEntitySnapshot.name+'.',targetUrl:'/creator'});
                }
            }
        }
        if ((!savedPost.status || savedPost.status === 'published') && (savedPost.visibility === 'public' || !savedPost.visibility)) {
            const followers = createPostDto.ownerType === 'user' ? await this.followsService.getFollowers(userId, 1000, 0) : [];
            const senderName = [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username || 'Someone';
            const contentType = savedPost.type === 'reel' ? 'reel' : savedPost.type === 'video' ? 'video' : 'post';
            const recipients = createPostDto.ownerType === 'user'
                ? followers.map((row: any) => String(row.followerId?._id || row.followerId))
                : notificationRecipients;
            if (recipients.length) await this.notificationsService.createMany([...new Set(recipients)].filter((recipientId:string)=>recipientId!==String(userId)).map((recipientId: string) => ({
                userId: recipientId, type: createPostDto.ownerType === 'user' ? 'new_content' : 'creator_new_content',
                category: createPostDto.ownerType === 'user' ? 'content' : 'community',
                title: createPostDto.ownerType === 'user' ? `New ${contentType}` : `New ${contentType} from ${creatorEntitySnapshot?.name || 'a creator space'}`,
                message: createPostDto.ownerType === 'user'
                  ? `${senderName} shared a new ${contentType}.`
                  : `${creatorEntitySnapshot?.name || 'A creator space'} published a new ${contentType}.`,
                senderId: userId, senderName: createPostDto.ownerType === 'user' ? senderName : (creatorEntitySnapshot?.name || senderName),
                senderUsername: user.username, senderAvatarUrl: user.profile?.avatarUrl,
                entityType: contentType, entityId: String(savedPost._id), priority: 'medium' as const,
            })));
            const mentions = Array.isArray((createPostDto as any).mentions) ? (createPostDto as any).mentions : [];
            const mentionedIds = [...new Set(mentions.map((id: any) => String(typeof id === 'string' ? id : id?.userId || id?._id || '')).filter((id: string) => Types.ObjectId.isValid(id) && id !== userId))];
            if (mentionedIds.length) await this.notificationsService.createMany(mentionedIds.map((id: string) => ({
                userId: id, type: 'mention', category: 'social', title: 'You were mentioned',
                message: `${senderName} mentioned you in a post.`, senderId: userId, senderName,
                senderUsername: user.username, senderAvatarUrl: user.profile?.avatarUrl,
                entityType: contentType, entityId: String(savedPost._id), priority: 'medium' as const,
            })));
        }
        return savedPost;
    }

    private analyzeContent(dto: CreatePostDto): 'safe' | 'restricted' {
        // MOCK ANALYSIS LOGIC
        // In reality, this would use an AI model or external API (AWS Rekognition / Google Vision)
        const contentStr = (dto.content || '').toLowerCase() + (dto.hashtags || []).join(' ').toLowerCase();

        const restrictedKeywords = ['adult', 'nsfw', 'porn', 'sexy', 'violence', 'blood', 'gamble'];
        const isRestricted = restrictedKeywords.some(keyword => contentStr.includes(keyword));

        return isRestricted ? 'restricted' : 'safe';
    }

    async findByOwner(ownerType: string, ownerId: string, requesterId: string): Promise<PostDocument[]> {
        if (!Types.ObjectId.isValid(ownerId)) throw new NotFoundException('Publishing destination not found');
        const filter: any = { ownerId: new Types.ObjectId(ownerId), ownerType, status: 'published' };
        if (['page','group','channel'].includes(ownerType)) {
            const entity = await this.creatorEntityModel.findById(ownerId).select('visibility status ownerId members').lean().exec();
            if (!entity || entity.status !== 'active') throw new NotFoundException('Publishing destination not found');
            const member = (entity.members || []).some((item: any) => String(item.userId) === requesterId && item.status === 'active');
            const manager = String(entity.ownerId) === requesterId || (entity.members || []).some((item: any) => String(item.userId) === requesterId && item.status === 'active' && ['owner','admin'].includes(item.role));
            if (entity.visibility !== 'public' && !member && !manager) throw new NotFoundException('Publishing destination not found');
            if (!member && !manager) filter.visibility = 'public';
        } else if (ownerType === 'user') {
            if (ownerId !== requesterId) filter.visibility = 'public';
        } else {
            throw new ForbiddenException('Unsupported publishing destination');
        }
        const posts = await this.postModel.find(filter).sort({ createdAt: -1 }).limit(50).exec();
        return this.attachCreatorEntities(posts);
    }

    async findAll(query: any = {}): Promise<PostDocument[]> {
        return this.postModel
            .find(query)
            .sort({ createdAt: -1 })
            .limit(20)
            .exec();
    }

    async findById(id: string, requesterId?: string): Promise<PostDocument> {
        const post = await this.postModel.findById(id).exec();
        if (!post) throw new NotFoundException('Post not found');

        // Safety Block Check
        if (requesterId && post.contentSafetyLevel === 'restricted') {
            const user = await this.usersService.findById(requesterId);
            if (user?.isUnder18) {
                // Hard block: behave as if it does not exist
                throw new NotFoundException('Post not found');
            }
        }

        return post;
    }

    async delete(userId: string, id: string): Promise<any> {
        const post = await this.findById(id);
        // User posts belong to the author; Page/Group/Channel posts belong to the entity and require manager rights.
        let canDelete = ['user', 'business'].includes(post.ownerType) && post.ownerId.toString() === userId;
        if (['page','group','channel'].includes(post.ownerType)) {
            const entity = await this.creatorEntityModel.findById(post.ownerId).select('ownerId members').lean().exec();
            canDelete = Boolean(entity && (String(entity.ownerId) === userId || entity.members.some((m:any) => String(m.userId) === userId && m.status === 'active' && ['owner','admin'].includes(m.role))));
        }
        if (!canDelete) throw new ForbiddenException('Not authorized to delete this post');
        return this.postModel.findByIdAndDelete(id).exec();
    }

    async updateVideoPost(userId: string, postId: string, data: { content: string; media: any[]; visibility?: string; type?: string }) {
        const post = await this.findById(postId);
        if (String(post.ownerId) !== userId) throw new ForbiddenException('Not authorized to update this video post');
        return this.postModel.findByIdAndUpdate(postId, { $set: { content: data.content, media: data.media, ...(data.visibility ? { visibility: data.visibility } : {}), ...(data.type ? { type: data.type } : {}) } }, { new: true }).exec();
    }
    async react(userId: string, postId: string, type: string) {
        // Find existing reaction
        const targetPost = await this.postModel.findById(postId).select('ownerId ownerType type').exec();
        const existing = await this.reactionModel.findOne({ postId: new Types.ObjectId(postId), userId: new Types.ObjectId(userId) });

        if (existing) {
            if (existing.type === type) {
                // Remove reaction if same type (toggle)
                await existing.deleteOne();
                await this.updatePostStats(postId, 'likes', -1);
                return { removed: true };
            } else {
                // Update reaction type
                existing.type = type;
                await existing.save();
                return { updated: true, type };
            }
        } else {
            // New reaction
            const reaction = new this.reactionModel({ postId, userId, type });
            await reaction.save();
            await this.updatePostStats(postId, 'likes', 1);
            if (targetPost && String(targetPost.ownerId) !== userId) {
                const actor = await this.usersService.findById(userId);
                const senderName = [actor?.profile?.firstName, actor?.profile?.lastName].filter(Boolean).join(' ') || actor?.username || 'Someone';
                if (['page','group','channel'].includes(targetPost.ownerType)) {
                    await this.notifyCreatorActivity(String(targetPost.ownerId),'new_reaction','New reaction',senderName+' reacted to your '+(targetPost.type||'post')+'.');
                } else {
                    await this.notificationsService.createNotification({
                        userId: String(targetPost.ownerId), type: 'like', category: 'social', title: 'New like',
                        message: `${senderName} liked your ${targetPost.type || 'post'}.`, senderId: userId,
                        senderName, senderUsername: actor?.username, senderAvatarUrl: actor?.profile?.avatarUrl,
                        entityType: targetPost.type || 'post', entityId: postId, priority: 'medium',
                    });
                }
            }
            return { added: true, type };
        }
    }

    async getComments(postId: string) {
        return this.commentModel
            .find({ postId: new Types.ObjectId(postId), status: 'published' })
            .sort({ createdAt: 1 })
            .populate({ path: 'userId', select: 'username profile femoId', model: 'User' })
            .exec();
    }

    async addComment(userId: string, postId: string, content: string, parentId?: string) {
        const targetPost = await this.postModel.findById(postId).select('ownerId ownerType type').exec();
        const parentComment = parentId ? await this.commentModel.findById(parentId).select('userId').exec() : null;
        const comment = new this.commentModel({
            postId: new Types.ObjectId(postId),
            userId: new Types.ObjectId(userId),
            content,
            parentId: parentId ? new Types.ObjectId(parentId) : undefined,
        });
        const savedComment = await comment.save();
        await this.updatePostStats(postId, 'comments', 1);
        const creatorOwned = Boolean(targetPost && ['page','group','channel'].includes(targetPost.ownerType));
        const recipientId = parentComment ? String(parentComment.userId) : targetPost && !creatorOwned ? String(targetPost.ownerId) : '';
        if (creatorOwned && !parentComment) {
            const actor = await this.usersService.findById(userId);
            const senderName = [actor?.profile?.firstName, actor?.profile?.lastName].filter(Boolean).join(' ') || actor?.username || 'Someone';
            await this.notifyCreatorActivity(String(targetPost!.ownerId),'new_comment','New comment',senderName+' commented on your '+(targetPost!.type||'post')+'.');
        } else if (recipientId && recipientId !== userId) {
            const actor = await this.usersService.findById(userId);
            const senderName = [actor?.profile?.firstName, actor?.profile?.lastName].filter(Boolean).join(' ') || actor?.username || 'Someone';
            await this.notificationsService.createNotification({
                userId: recipientId, type: parentComment ? 'reply' : 'comment', category: 'social',
                title: parentComment ? 'New reply' : 'New comment',
                message: parentComment ? `${senderName} replied to your comment.` : `${senderName} commented on your ${targetPost?.type || 'post'}.`,
                senderId: userId, senderName, senderUsername: actor?.username, senderAvatarUrl: actor?.profile?.avatarUrl,
                entityType: targetPost?.type || 'post', entityId: postId, priority: 'medium',
            });
        }
        return savedComment;
    }

    async savePost(userId: string, postId: string) {
        const userObjectId = new Types.ObjectId(userId);
        const post = await this.postModel.findById(postId).select('_id savedBy').exec();
        if (!post) throw new NotFoundException('Post not found');
        const alreadySaved = (post.savedBy || []).some(id => id.toString() === userId);
        if (alreadySaved) {
            await this.postModel.updateOne({ _id: post._id }, { $pull: { savedBy: userObjectId }, $inc: { 'stats.saves': -1 } });
            await this.videoModel.updateOne({ postId: post._id }, { $pull: { savedBy: userId }, $inc: { 'metrics.saves': -1 } });
            return { success: true, saved: false };
        }
        await this.postModel.updateOne({ _id: post._id, savedBy: { $ne: userObjectId } }, { $addToSet: { savedBy: userObjectId }, $inc: { 'stats.saves': 1 } });
        await this.videoModel.updateOne({ postId: post._id }, { $addToSet: { savedBy: userId }, $inc: { 'metrics.saves': 1 } });
        return { success: true, saved: true };
    }

    async getSavedPosts(userId: string, page = 1, limit = 10) {
        const user = await this.usersService.findById(userId);
        const filter: any = { savedBy: new Types.ObjectId(userId), status: 'published' };
        if (user?.isUnder18) filter.contentSafetyLevel = 'safe';
        const posts = await this.postModel.find(filter).sort({ updatedAt: -1 })
            .skip((page - 1) * limit).limit(Math.min(limit, 30))
            .populate({ path: 'ownerId', select: 'profile username roles isVip vipExpiresAt isCreatorCertified', model: 'User' }).exec();
        return this.attachViewerState(posts, userId);
    }

    private async attachViewerState(posts: any[], userId: string) {
        if (!posts.length) return posts;
        const ids = posts.map(post => post._id);
        const [reactions, saved] = await Promise.all([
            this.reactionModel.find({ postId: { $in: ids }, userId: new Types.ObjectId(userId) }).select('postId type').lean().exec(),
            this.postModel.find({ _id: { $in: ids }, savedBy: new Types.ObjectId(userId) }).select('_id').lean().exec(),
        ]);
        const reactionMap = new Map(reactions.map(item => [item.postId.toString(), item.type]));
        const savedSet = new Set(saved.map(item => item._id.toString()));
        return posts.map(post => {
            const value = typeof post.toObject === 'function' ? post.toObject() : post;
            value.viewerReaction = reactionMap.get(value._id.toString()) || null;
            value.isSaved = savedSet.has(value._id.toString());
            return value;
        });
    }

    async sharePost(postId: string) {
        const result = await this.postModel.findByIdAndUpdate(postId, { $inc: { 'stats.shares': 1 } }, { new: true }).select('_id stats').exec();
        await this.videoModel.updateOne({ postId: new Types.ObjectId(postId) }, { $inc: { 'metrics.shares': 1 } });
        if (!result) throw new NotFoundException('Post not found');
        return { success: true, shares: result.stats?.shares || 0 };
    }

    async reportPost(userId: string, postId: string, reason: string) {
        // In a real app, save to a Reports collection
        return { success: true, message: 'Report received' };
    }

    async getFeed(requesterId: string, page: number = 1, limit: number = 10, mode: 'foryou' | 'following' | 'trending' = 'foryou') {
        const validViewerId = typeof requesterId === 'string' && Types.ObjectId.isValid(requesterId);
        if (mode === 'following' && !validViewerId) throw new ForbiddenException('A valid signed-in user is required for the following feed');
        const user = validViewerId ? await this.usersService.findById(requesterId) : null;
        const filter: any = { visibility: 'public', status: 'published' };
        if (user?.isUnder18) filter.contentSafetyLevel = 'safe';
        if (mode === 'following') {
            const edges = await this.followsService.getFollowing(requesterId, 1000, 0);
            const followingIds = edges.map((edge: any) => edge.followingId?._id || edge.followingId).filter(Boolean);
            filter.ownerId = { $in: [...followingIds, new Types.ObjectId(requesterId)] };
        }
        const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 30);
        const pageOffset = (Math.max(page, 1) - 1) * safeLimit;
        let query = this.postModel.find(filter);
        query = mode === 'trending'
            ? query.sort({ 'stats.likes': -1, 'stats.comments': -1, 'stats.shares': -1, createdAt: -1 })
            : query.sort({ createdAt: -1 });
        // Country targeting is a recommendation boost, never a visibility restriction.
        // Fetch a wider public candidate pool, then rank matching creator entities first.
        const useCountryBoost = mode === 'foryou' && Boolean(user?.profile?.country);
        const candidateLimit = useCountryBoost ? Math.min(Math.max((pageOffset + safeLimit) * 4, 120), 500) : safeLimit;
        let posts = await query.skip(useCountryBoost ? 0 : pageOffset).limit(candidateLimit)
            .populate({ path: 'ownerId', select: 'profile username roles isVip vipExpiresAt isCreatorCertified', model: 'User' }).exec();
        if (useCountryBoost && posts.length) {
            const country = String(user?.profile?.country || '').trim().toUpperCase();
            // Creator posts store their entity id in creatorEntity.id; ownerId is
            // intentionally polymorphic and must not be treated as a User ref.
            const entityIdFor = (post:any) => String(post.creatorEntity?.id || post.ownerId?._id || post.ownerId || '');
            const entityIds = [...new Set(posts.filter((post:any) => ['page','group','channel'].includes(post.ownerType))
                .map((post:any) => entityIdFor(post)).filter((id:string) => Types.ObjectId.isValid(id)))];
            const targeted = entityIds.length ? await this.creatorEntityModel.find({
                _id: { $in: entityIds }, targetCountries: country, visibility: 'public', status: 'active'
            }).select('_id').lean().exec() : [];
            const boostedIds = new Set(targeted.map((entity:any) => String(entity._id)));
            posts = [...posts].sort((a:any,b:any) => {
                const aBoost = ['page','group','channel'].includes(a.ownerType) && boostedIds.has(entityIdFor(a)) ? 1 : 0;
                const bBoost = ['page','group','channel'].includes(b.ownerType) && boostedIds.has(entityIdFor(b)) ? 1 : 0;
                return bBoost-aBoost || new Date(b.createdAt).getTime()-new Date(a.createdAt).getTime();
            }).slice(pageOffset, pageOffset + safeLimit);
        }
        const withCreator = await this.attachCreatorEntities(posts);
        return validViewerId ? this.attachViewerState(withCreator, requesterId) : withCreator;
    }

    async getTrendingFeed(requesterId: string, page = 1, limit = 10) {
        return this.getFeed(requesterId, page, limit, 'trending');
    }

    async getFollowingFeed(requesterId: string, page = 1, limit = 10) {
        return this.getFeed(requesterId, page, limit, 'following');
    }

    async getPostsByUserId(ownerUserId: string, requesterId?: string) {
        if (!Types.ObjectId.isValid(ownerUserId)) throw new NotFoundException('Profile not found');
        let isMinorQuery = false;
        if (requesterId) {
            const requester = await this.usersService.findById(requesterId);
            isMinorQuery = requester?.isUnder18 || false;
        }

        const filter: any = {
            ownerId: new Types.ObjectId(ownerUserId),
            status: 'published'
        };

        if (isMinorQuery) {
            filter.contentSafetyLevel = 'safe';
        }

        return this.postModel
            .find(filter)
            .sort({ createdAt: -1 })
            .populate({
                path: 'ownerId',
                select: 'profile username roles isVip vipExpiresAt isCreatorCertified',
                model: 'User'
            })
            .exec();
    }

    async getPostCount(userId: string): Promise<number> {
        if (!Types.ObjectId.isValid(userId)) return 0;
        return this.postModel.countDocuments({
            ownerId: new Types.ObjectId(userId),
            status: 'published'
        }).exec();
    }

    async voteOnPoll(userId: string, postId: string, optionIndex: number): Promise<PostDocument> {
        const post = await this.findById(postId);

        // Check if post is a poll
        if (post.type !== 'poll' || !post.pollOptions || post.pollOptions.length === 0) {
            throw new ForbiddenException('This post is not a poll');
        }

        // Check if option index is valid
        if (optionIndex < 0 || optionIndex >= post.pollOptions.length) {
            throw new ForbiddenException('Invalid poll option');
        }

        const userIdObj = new Types.ObjectId(userId);

        // Check if user already voted by checking voterIds in all options
        for (let i = 0; i < post.pollOptions.length; i++) {
            const option = post.pollOptions[i];
            const voterIndex = option.voterIds.findIndex(id => id.toString() === userId);
            if (voterIndex !== -1) {
                // Remove old vote
                option.voterIds.splice(voterIndex, 1);
                option.votes = Math.max(0, option.votes - 1);
            }
        }

        // Add new vote
        post.pollOptions[optionIndex].votes += 1;
        post.pollOptions[optionIndex].voterIds.push(userIdObj);

        return post.save();
    }



    private async notifyCreatorActivity(entityId:string,type:string,title:string,message:string) {
        const entity:any=await this.creatorEntityModel.findById(entityId).select('ownerId').lean().exec();
        if(!entity) return;
        const prefs:any=await this.creatorSettings.findOne({userId:entity.ownerId}).lean().exec();
        const enabled=prefs?.inAppNotifications!==false && (type==='new_comment'?prefs?.comments!==false:prefs?.reactions!==false);
        if(!enabled) return;
        await this.creatorNotifications.create({recipientId:entity.ownerId,creatorEntityId:entity._id,type,title,message,targetUrl:'/creator'});
    }

    private async attachCreatorEntities(posts: any[]) {
        const creatorPosts = posts.filter(post => ['page','group','channel'].includes(post.ownerType));
        if (!creatorPosts.length) return posts;
        const ids = [...new Set(creatorPosts.map(post => String(post.ownerId?._id || post.ownerId)).filter(id => Types.ObjectId.isValid(id)))];
        if (!ids.length) return posts;
        const entities = await this.creatorEntityModel.find({_id:{$in:ids}}).select('type name slug avatarUrl coverUrl isVip vipExpiresAt isCreatorCertified').lean().exec();
        const byId = new Map(entities.map((entity:any)=>[String(entity._id),entity]));
        for (const post of creatorPosts) {
            const entity:any=byId.get(String(post.ownerId?._id || post.ownerId));
            if (entity) post.creatorEntity={id:String(entity._id),type:entity.type,name:entity.name,slug:entity.slug,avatarUrl:entity.avatarUrl||'',coverUrl:entity.coverUrl||'',isVip:Boolean(entity.isVip&&(!entity.vipExpiresAt||new Date(entity.vipExpiresAt).getTime()>Date.now())),vipExpiresAt:entity.vipExpiresAt||null,isCreatorCertified:Boolean(entity.isCreatorCertified)};
        }
        return posts;
    }

    async getPostEngagementSnapshot(postId: string, viewerId: string) {
        if (!Types.ObjectId.isValid(postId)) return null;
        const post = await this.postModel.findById(postId).select('stats savedBy').lean().exec();
        if (!post) return null;
        const [reactions, viewerReaction] = await Promise.all([
            this.reactionModel.find({ postId: new Types.ObjectId(postId) }).distinct('userId').exec(),
            this.reactionModel.findOne({ postId: new Types.ObjectId(postId), userId: new Types.ObjectId(viewerId) }).select('_id').lean().exec(),
        ]);
        return {
            views: Number(post.stats?.views || 0),
            likes: Number(post.stats?.likes || reactions.length),
            comments: Number(post.stats?.comments || 0),
            shares: Number(post.stats?.shares || 0),
            saves: Number(post.stats?.saves || 0),
            likedBy: reactions.map((id: any) => String(id)),
            isLiked: Boolean(viewerReaction),
            isSaved: (post.savedBy || []).some((id: any) => String(id) === viewerId),
        };
    }

    async recordView(postId: string) {
        if (!Types.ObjectId.isValid(postId)) throw new NotFoundException('Post not found');
        const post = await this.postModel.findByIdAndUpdate(postId, { $inc: { 'stats.views': 1 } }, { new: true }).select('_id stats').lean().exec();
        if (!post) throw new NotFoundException('Post not found');
        await this.videoModel.updateOne({ postId: post._id }, { $inc: { 'metrics.views': 1 } });
        return { success: true, views: post.stats?.views || 0 };
    }

    private async updatePostStats(postId: string, field: string, increment: number) {
        await this.postModel.findByIdAndUpdate(postId, { $inc: { [`stats.${field}`]: increment } });
        const videoField = field === 'likes' || field === 'comments' || field === 'shares' ? field : null;
        if (videoField) await this.videoModel.updateOne({ postId: new Types.ObjectId(postId) }, { $inc: { [`metrics.${videoField}`]: increment } });
    }
}
