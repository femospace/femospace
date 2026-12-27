import { Injectable, BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { MonetizationProfile, MonetizationProfileDocument } from './schemas/monetization-profile.schema';
import { Wallet, WalletDocument } from './schemas/wallet.schema';
import { MonetizationTransaction, MonetizationTransactionDocument } from './schemas/transaction.schema';
import { Payout, PayoutDocument } from './schemas/payout.schema';
import { Gift, GiftDocument } from './schemas/gift.schema';
import { SubscriptionTier, SubscriptionTierDocument, UserSubscription, UserSubscriptionDocument } from './schemas/subscription.schema';
import { AdImpression, AdImpressionDocument } from './schemas/ad-revenue.schema';
import { SendTipDto, BuyCoinsDto, WithdrawFundsDto } from './dto/monetization.dto';
import { User, UserDocument } from '../users/schemas/user.schema';
import { KycService } from '../kyc/kyc.service';
import { KYCStatus } from '../kyc/schemas/kyc-profile.schema';

@Injectable()
export class MonetizationService {
    constructor(
        @InjectModel(MonetizationProfile.name) private profileModel: Model<MonetizationProfileDocument>,
        @InjectModel(Wallet.name) private walletModel: Model<WalletDocument>,
        @InjectModel(MonetizationTransaction.name) private transModel: Model<MonetizationTransactionDocument>,
        @InjectModel(Payout.name) private payoutModel: Model<PayoutDocument>,
        @InjectModel(Gift.name) private giftModel: Model<GiftDocument>,
        @InjectModel(SubscriptionTier.name) private tierModel: Model<SubscriptionTierDocument>,
        @InjectModel(UserSubscription.name) private subModel: Model<UserSubscriptionDocument>,
        @InjectModel(AdImpression.name) private adModel: Model<AdImpressionDocument>,
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        private kycService: KycService,
        @InjectConnection() private readonly connection: Connection,
    ) { }

    async getStats(userId: string) {
        let profile = await this.profileModel.findOne({ userId: new Types.ObjectId(userId) });
        if (!profile) {
            profile = await this.profileModel.create({ userId: new Types.ObjectId(userId) });
        }
        return profile;
    }

    async getWallet(userId: string) {
        let wallet = await this.walletModel.findOne({ userId: new Types.ObjectId(userId) });
        if (!wallet) {
            wallet = await this.walletModel.create({ userId: new Types.ObjectId(userId), coinBalance: 0, cashBalance: 0 });
        }
        return wallet;
    }

    async withdraw(_userId: string, _dto: WithdrawFundsDto) {
        throw new ServiceUnavailableException('Withdrawals are temporarily disabled until secure admin approval and a verified payout provider are configured');
    }

    async enableMonetization(userId: string) {
        const user = await this.userModel.findById(userId);
        if (!user) throw new NotFoundException('User not found');

        const kyc = await this.kycService.getProfile(userId);
        if (kyc.status !== KYCStatus.APPROVED) {
            throw new BadRequestException('Approved identity verification is required to enable monetization');
        }

        // Check eligibility: Account age >= 30 days
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
        if (new Date((user as any).createdAt) > thirtyDaysAgo) {
            throw new BadRequestException('Account must be at least 30 days old to monetize');
        }

        if (!user.isEmailVerified) {
            throw new BadRequestException('Email must be verified to enable monetization');
        }

        return this.profileModel.findOneAndUpdate(
            { userId: new Types.ObjectId(userId) },
            { isEnabled: true },
            { upsert: true, new: true }
        );
    }

    async buyCoins(_userId: string, _dto: BuyCoinsDto) {
        throw new ServiceUnavailableException('Coin purchases are disabled until a verified payment checkout and webhook flow is configured');
    }

    async sendTip(userId: string, dto: SendTipDto) {
        if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(dto.toUserId) ||
            !Number.isSafeInteger(dto.amount) || dto.amount < 1) {
            throw new BadRequestException('Invalid tip sender, recipient, or amount');
        }
        if (userId === dto.toUserId) throw new BadRequestException('Cannot tip yourself');
        const fromId = new Types.ObjectId(userId);
        const toId = new Types.ObjectId(dto.toUserId);
        const receiverProfile = await this.profileModel.findOne({ userId: toId });
        if (!receiverProfile || !receiverProfile.isEnabled) {
            throw new BadRequestException('Receiver has not enabled monetization');
        }
        const earning = dto.amount * 0.01;
        const session = await this.connection.startSession();
        let saved: any;
        try {
            await session.withTransaction(async () => {
                const senderWallet = await this.walletModel.findOneAndUpdate(
                    { userId: fromId, coinBalance: { $gte: dto.amount } },
                    { $inc: { coinBalance: -dto.amount, totalSpent: dto.amount } },
                    { new: true, session },
                );
                if (!senderWallet) throw new BadRequestException('Insufficient balance');
                await this.walletModel.findOneAndUpdate(
                    { userId: toId },
                    { $inc: { cashBalance: earning, totalEarned: earning } },
                    { upsert: true, new: true, setDefaultsOnInsert: true, session },
                );
                const [transaction] = await this.transModel.create([{
                    fromUserId: fromId, toUserId: toId, amount: dto.amount, netAmount: earning,
                    type: 'gift_send', status: 'completed', description: dto.message || 'Tip from user',
                    metadata: { postId: dto.postId },
                }], { session });
                saved = transaction;
            });
            return saved;
        } finally {
            await session.endSession();
        }
    }

    async getGifts() {
        return this.giftModel.find({ isActive: true }).exec();
    }

    async sendGift(senderId: string, giftId: string, creatorId: string, liveStreamId?: string) {
        if (![senderId, giftId, creatorId].every(Types.ObjectId.isValid)) {
            throw new BadRequestException('Invalid sender, gift, or creator identifier');
        }
        if (senderId === creatorId) throw new BadRequestException('Cannot gift yourself');
        const gift = await this.giftModel.findById(giftId);
        if (!gift || !gift.isActive) throw new NotFoundException('Active gift not found');
        const creatorObjectId = new Types.ObjectId(creatorId);
        const creatorProfile = await this.profileModel.findOne({ userId: creatorObjectId });
        if (!creatorProfile || !creatorProfile.isEnabled) {
            throw new BadRequestException('Creator has not enabled monetization');
        }
        const senderObjectId = new Types.ObjectId(senderId);
        const creatorEarning = gift.coinValue * 0.007;
        const platformFee = gift.coinValue * 0.003;
        const session = await this.connection.startSession();
        let saved: any;
        try {
            await session.withTransaction(async () => {
                const senderWallet = await this.walletModel.findOneAndUpdate(
                    { userId: senderObjectId, coinBalance: { $gte: gift.coinValue } },
                    { $inc: { coinBalance: -gift.coinValue, totalSpent: gift.coinValue } },
                    { new: true, session },
                );
                if (!senderWallet) throw new BadRequestException('Insufficient coins');
                await this.walletModel.findOneAndUpdate(
                    { userId: creatorObjectId },
                    { $inc: { cashBalance: creatorEarning, totalEarned: creatorEarning } },
                    { upsert: true, new: true, setDefaultsOnInsert: true, session },
                );
                const [transaction] = await this.transModel.create([{
                    fromUserId: senderObjectId, toUserId: creatorObjectId,
                    amount: gift.coinValue, feeAmount: platformFee, netAmount: creatorEarning,
                    type: 'gift_send', status: 'completed',
                    description: `Sent ${gift.name} gift`, metadata: { giftId, liveStreamId },
                }], { session });
                saved = transaction;
            });
            return saved;
        } finally {
            await session.endSession();
        }
    }

    async createTier(creatorId: string, dto: any) {
        return this.tierModel.create({
            creatorId: new Types.ObjectId(creatorId),
            ...dto
        });
    }

    async getCreatorTiers(creatorId: string) {
        return this.tierModel.find({ creatorId: new Types.ObjectId(creatorId), isActive: true }).exec();
    }

    async subscribe(_userId: string, _tierId: string) {
        throw new ServiceUnavailableException('Subscriptions are disabled until verified recurring payment and webhook handling are configured');
    }

    async trackAdImpression(_creatorId: string, _videoId: string, _revenue: number) {
        throw new ServiceUnavailableException('Ad revenue crediting is disabled until impressions are server-verified and reconciled');
    }

    async getEarningsBreakdown(userId: string) {
        const uId = new Types.ObjectId(userId);
        const stats = await this.transModel.aggregate([
            { $match: { toUserId: uId, status: 'completed' } },
            {
                $group: {
                    _id: '$type',
                    total: { $sum: '$netAmount' }
                }
            }
        ]);

        const wallet = await this.getWallet(userId);
        const profile = await this.getStats(userId);

        return {
            totalEarnings: wallet.totalEarned,
            currentBalance: wallet.cashBalance,
            withdrawableBalance: wallet.cashBalance,
            breakdown: stats,
            profileStatus: profile.isEnabled
        };
    }

    async getTransactionHistory(userId: string) {
        return this.transModel.find({
            $or: [
                { fromUserId: new Types.ObjectId(userId) },
                { toUserId: new Types.ObjectId(userId) }
            ]
        }).sort({ createdAt: -1 }).limit(50).exec();
    }

    async getPayoutHistory(userId: string) {
        return this.payoutModel.find({ userId: new Types.ObjectId(userId) })
            .sort({ createdAt: -1 })
            .exec();
    }
}
