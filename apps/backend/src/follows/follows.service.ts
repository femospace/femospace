import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Follows, FollowsDocument } from './schemas/follows.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class FollowsService {
  constructor(
    @InjectModel(Follows.name) private followsModel: Model<FollowsDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private notificationsService: NotificationsService,
  ) {}

  async follow(followerId: string, followingId: string): Promise<Follows> {
    if (!Types.ObjectId.isValid(followerId) || !Types.ObjectId.isValid(followingId)) throw new BadRequestException('Invalid user ID');
    if (followerId === followingId) {
      throw new BadRequestException('Cannot follow yourself');
    }

    const existing = await this.followsModel.findOne({ followerId: new Types.ObjectId(followerId), followingId: new Types.ObjectId(followingId) }).exec();
    const follow = await this.followsModel.findOneAndUpdate(
      { followerId: new Types.ObjectId(followerId), followingId: new Types.ObjectId(followingId) },
      { followerId: new Types.ObjectId(followerId), followingId: new Types.ObjectId(followingId) },
      { upsert: true, new: true },
    );

    if (!existing) {
      const [follower, target] = await Promise.all([
        this.userModel.findById(followerId).select('username profile').lean().exec(),
        this.userModel.findById(followingId).select('_id').lean().exec(),
      ]);
      if (target) {
        const senderName = [follower?.profile?.firstName, follower?.profile?.lastName].filter(Boolean).join(' ') || follower?.username || 'Someone';
        await this.notificationsService.createNotification({
          userId: followingId, type: 'follow', category: 'social', title: 'New follower',
          message: `${senderName} started following you.`, senderId: followerId, senderName,
          senderUsername: follower?.username, senderAvatarUrl: follower?.profile?.avatarUrl, priority: 'medium',
        });
      }
    }
    return follow;
  }

  async unfollow(followerId: string, followingId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(followerId) || !Types.ObjectId.isValid(followingId)) throw new BadRequestException('Invalid user ID');
    const result = await this.followsModel.deleteOne({
      followerId: new Types.ObjectId(followerId),
      followingId: new Types.ObjectId(followingId),
    });
    return result.deletedCount > 0;
  }

  async isFollowing(followerId: string, followingId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(followerId) || !Types.ObjectId.isValid(followingId)) return false;
    const follow = await this.followsModel.findOne({
      followerId: new Types.ObjectId(followerId),
      followingId: new Types.ObjectId(followingId),
    });
    return !!follow;
  }

  async getFollowStats(userId: string) {
    const rawId = String(userId || '').trim();
    let canonicalId: string | null = null;

    if (Types.ObjectId.isValid(rawId) && String(new Types.ObjectId(rawId)) === rawId.toLowerCase()) {
      canonicalId = rawId;
    } else if (/^\\d+$/.test(rawId)) {
      const numericId = Number(rawId);
      const user = await this.userModel.findOne({
        $or: [{ femoId: numericId }, { femoId: rawId as any }],
      }).select('_id').exec();
      canonicalId = user?._id?.toString() || null;
    } else {
      const username = rawId.replace(/^@/, '').toLowerCase();
      // New and legacy accounts may store usernames with or without the @ prefix.
      const user = await this.userModel.findOne({
        $or: [{ username }, { username: `@${username}` }],
      }).select('_id').exec();
      canonicalId = user?._id?.toString() || null;
    }

    if (!canonicalId) return { followersCount: 0, followingCount: 0 };

    const objectId = new Types.ObjectId(canonicalId);
    const [followersCount, followingCount] = await Promise.all([
      this.followsModel.countDocuments({ followingId: objectId }),
      this.followsModel.countDocuments({ followerId: objectId }),
    ]);

    return { followersCount, followingCount };
  }

  async getFollowers(userId: string, limit: number = 50, skip: number = 0) {
    if (!Types.ObjectId.isValid(userId)) return [];
    return this.followsModel.find({ followingId: new Types.ObjectId(userId) })
      .populate('followerId', 'username profile.avatarUrl profile.firstName profile.lastName').limit(limit).skip(skip).sort({ createdAt: -1 });
  }

  async getFollowingIds(userId: string): Promise<string[]> {
    if (!Types.ObjectId.isValid(userId)) return [];
    const rows = await this.followsModel.find({ followerId: new Types.ObjectId(userId) }).select('followingId').lean().exec();
    return rows.map(row => String(row.followingId));
  }

  async getFollowing(userId: string, limit: number = 50, skip: number = 0) {
    if (!Types.ObjectId.isValid(userId)) return [];
    return this.followsModel.find({ followerId: new Types.ObjectId(userId) })
      .populate('followingId', 'username profile.firstName profile.lastName profile.avatarUrl avatarUrl').limit(limit).skip(skip).sort({ createdAt: -1 });
  }
}