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
import { NotificationsService } from '../notifications/notifications.service';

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
        private readonly notificationsService: NotificationsService,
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

    async withdraw(userId: string, dto: WithdrawFundsDto) {
        if (!Types.ObjectId.isValid(userId) || !Number.isFinite(Number(dto.amount)) || Number(dto.amount) <= 0) {
            throw new BadRequestException('Enter a valid withdrawal amount');
        }
        const amount = Math.round(Number(dto.amount) * 100) / 100;
        const method = String(dto.method || '');
        if (!['bank', 'paypal'].includes(method)) throw new BadRequestException('Choose a supported payout method');
        const details = dto.methodDetails || {};
        if (method === 'bank' && (!String(details.accountName || '').trim() || !String(details.accountNumber || '').trim() || !String(details.bankName || '').trim())) {
            throw new BadRequestException('Bank name, account name and account number are required');
        }
        if (method === 'paypal' && !/^\S+@\S+\.\S+$/.test(String(details.email || ''))) {
            throw new BadRequestException('Enter a valid PayPal email');
        }
        const session = await this.connection.startSession();
        let payout: any;
        try {
            await session.withTransaction(async () => {
                const wallet = await this.walletModel.findOneAndUpdate(
                    { userId: new Types.ObjectId(userId), status: 'active', cashBalance: { $gte: amount } },
                    { $inc: { cashBalance: -amount } }, { new: true, session }
                );
                if (!wallet) throw new BadRequestException('Insufficient available earnings or wallet is unavailable');
                const [created] = await this.payoutModel.create([{
                    userId: new Types.ObjectId(userId), method, amount, status: 'pending',
                    methodDetails: method === 'bank' ? {
                        bankName: String(details.bankName).trim().slice(0, 120),
                        accountName: String(details.accountName).trim().slice(0, 120),
                        accountNumber: String(details.accountNumber).trim().slice(0, 40),
                        branch: String(details.branch || '').trim().slice(0, 120)
                    } : { email: String(details.email).trim().toLowerCase() }
                }], { session });
                await this.transModel.create([{
                    fromUserId: new Types.ObjectId(userId), toUserId: new Types.ObjectId(userId),
                    amount, feeAmount: 0, netAmount: -amount, currency: wallet.currency || 'USD',
                    type: 'withdrawal', status: 'pending', paymentProvider: 'internal',
                    description: 'Creator earnings withdrawal reserved for Admin review',
                    metadata: { payoutId: String(created._id), direction: 'debit', payoutMethod: method }
                }], { session });
                await this.connection.collection('monetization_audit_logs').insertOne({
                    entityType: 'payout', entityId: created._id, userId: new Types.ObjectId(userId),
                    action: 'requested', amount, createdAt: new Date()
                }, { session });
                payout = created;
            });
            try {
                await this.notificationsService.createNotification({
                    userId, type: 'creator_payout_pending', category: 'monetization',
                    title: 'Withdrawal request submitted',
                    message: 'Your creator earnings withdrawal request is awaiting Admin review.',
                    entityType: 'creator-payout', entityId: String(payout._id), priority: 'medium'
                });
            } catch (notificationError) { console.error('Creator payout notification failed', notificationError); }
            return payout;
        } finally { await session.endSession(); }
    }

    async getAdminMonetizationOverview() {
        const [profiles, payouts, totals, transactionTypes] = await Promise.all([
            this.profileModel.countDocuments({ isEnabled: true }),
            this.payoutModel.aggregate([{ $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
            this.walletModel.aggregate([{ $group: { _id: null, creatorAvailable: { $sum: '$cashBalance' }, lifetimeEarned: { $sum: '$totalEarned' } } }]),
            this.transModel.aggregate([{ $match: { status: 'completed' } }, { $group: { _id: '$type', amount: { $sum: '$netAmount' }, count: { $sum: 1 } } }])
        ]);
        return { enabledCreators: profiles, payouts, balances: totals[0] || { creatorAvailable: 0, lifetimeEarned: 0 }, revenueByType: transactionTypes };
    }

    async getAdminPayouts(status = 'pending') {
        const filter: any = {};
        if (status !== 'all') {
            if (!['pending', 'approved', 'processed', 'rejected'].includes(status)) throw new BadRequestException('Invalid payout status');
            filter.status = status;
        }
        const rows = await this.payoutModel.find(filter).sort({ createdAt: -1 }).limit(300).lean().exec();
        const ids = rows.map((r: any) => r.userId);
        const users = ids.length ? await this.userModel.find({ _id: { $in: ids } }).select('username email femoId femoMail profile').lean().exec() : [];
        const byId = new Map(users.map((u: any) => [String(u._id), u]));
        return rows.map((r: any) => ({ ...r, user: byId.get(String(r.userId)) || null }));
    }

    async reviewPayout(payoutId: string, action: string, reason: string, admin: any) {
        if (!Types.ObjectId.isValid(payoutId) || !['approve', 'reject', 'mark_processed'].includes(action)) throw new BadRequestException('Invalid payout review request');
        if (action === 'reject' && !reason.trim()) throw new BadRequestException('A rejection reason is required');
        const session = await this.connection.startSession();
        let result: any;
        try {
            await session.withTransaction(async () => {
                const expectedStatus = action === 'mark_processed' ? 'approved' : 'pending';
                const payout = await this.payoutModel.findOne({ _id: new Types.ObjectId(payoutId), status: expectedStatus }).session(session);
                if (!payout) throw new NotFoundException('Payout not found, or it is not in the status required for this action');
                const now = new Date();
                if (action === 'reject') {
                    await this.walletModel.updateOne({ userId: payout.userId }, { $inc: { cashBalance: payout.amount } }, { session });
                    payout.status = 'rejected';
                    payout.rejectionReason = reason.trim().slice(0, 1000);
                    await this.transModel.updateOne(
                        { 'metadata.payoutId': String(payout._id), type: 'withdrawal', status: 'pending' },
                        { $set: { status: 'refunded', description: 'Withdrawal rejected; reserved creator earnings returned' } },
                        { session }
                    );
                } else {
                    payout.status = action === 'approve' ? 'approved' : 'processed';
                    if (action === 'mark_processed') {
                        payout.processedAt = now;
                        await this.transModel.updateOne(
                            { 'metadata.payoutId': String(payout._id), type: 'withdrawal', status: 'pending' },
                            { $set: { status: 'completed', description: 'Creator earnings payout marked as processed by Admin' } },
                            { session }
                        );
                    }
                }
                await payout.save({ session });
                await this.connection.collection('monetization_audit_logs').insertOne({
                    entityType: 'payout', entityId: payout._id, userId: payout.userId,
                    action, reason: action === 'reject' ? reason.trim().slice(0, 1000) : '',
                    adminId: admin?.sub || admin?.id || admin?.userId || null, createdAt: now
                }, { session });
                result = payout.toObject();
            });
            try {
                const state = action === 'reject'
                    ? 'rejected and the reserved amount was returned to your available earnings'
                    : action === 'approve' ? 'approved for payout processing' : 'marked as processed';
                await this.notificationsService.createNotification({
                    userId: String(result.userId), type: 'creator_payout_' + result.status, category: 'monetization',
                    title: 'Creator payout update',
                    message: 'Your withdrawal request was ' + state + (action === 'reject' ? '. Reason: ' + reason.trim() : '.'),
                    entityType: 'creator-payout', entityId: String(result._id), priority: 'high'
                });
            } catch (notificationError) { console.error('Creator payout review notification failed', notificationError); }
            return result;
        } finally { await session.endSession(); }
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
