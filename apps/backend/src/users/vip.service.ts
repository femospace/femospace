import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from './schemas/user.schema';
import { VipPurchase, VipPurchaseDocument } from './schemas/vip-purchase.schema';
import { BuyVipDto } from './dto/buy-vip.dto';
import { Notification, NotificationDocument } from '../notifications/schemas/notification.schema';

@Injectable()
export class VipService {
    constructor(
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        @InjectModel(VipPurchase.name) private vipPurchaseModel: Model<VipPurchaseDocument>,
        @InjectModel(Notification.name) private notificationModel: Model<NotificationDocument>,
        private readonly config: ConfigService,
    ) { }

    // VIP Pricing (in USD)
    private readonly VIP_PRICING = {
        12: 29.00, // 12 months for $29 (Special Offer, Regular $49)
    };

    async getVipPricing() {
        return this.VIP_PRICING;
    }

    async buyVip(userId: string, buyVipDto: BuyVipDto): Promise<VipPurchaseDocument> {
        const user = await this.userModel.findById(userId);
        if (!user) throw new NotFoundException('User not found');
        const { durationMonths, paymentMethod, transactionId, proofUrl } = buyVipDto;
        const amount = this.VIP_PRICING[durationMonths as keyof typeof this.VIP_PRICING];
        if (!amount) throw new BadRequestException('Invalid duration');
        const purchase = new this.vipPurchaseModel({
            userId: new Types.ObjectId(userId), amount, paymentMethod,
            transactionId: transactionId || undefined, proofUrl: proofUrl || undefined, durationMonths,
            status: 'pending',
        });
        await purchase.save();
        return purchase;
    }

    async createStripeCheckout(userId: string, durationMonths: number) {
        const amount = this.VIP_PRICING[durationMonths as keyof typeof this.VIP_PRICING];
        if (!amount) throw new BadRequestException('Invalid duration');
        const user = await this.userModel.findById(userId);
        if (!user) throw new NotFoundException('User not found');
        const secret = this.config.get<string>('STRIPE_SECRET_KEY');
        if (!secret) throw new BadRequestException('Stripe is not configured');
        const stripe = new Stripe(secret, { apiVersion: '2025-02-24-preview' as any });
        const purchase = await this.vipPurchaseModel.create({
            userId: new Types.ObjectId(userId), amount, paymentMethod: 'stripe',
            durationMonths, status: 'pending',
        });
        const frontend = this.config.get<string>('FRONTEND_URL') || 'https://femospace.space';
        const session = await stripe.checkout.sessions.create({
            mode: 'payment',
            payment_method_types: ['card'],
            line_items: [{ price_data: { currency: 'usd', unit_amount: Math.round(amount * 100),
                product_data: { name: 'FemoSpace VIP Badge', description: durationMonths + ' months VIP access' } }, quantity: 1 }],
            success_url: frontend + '/vip?payment=processing',
            cancel_url: frontend + '/vip?payment=cancelled',
            client_reference_id: String(purchase._id),
            metadata: { vipPurchaseId: String(purchase._id), userId },
        });
        purchase.transactionId = session.id;
        await purchase.save();
        return { url: session.url, sessionId: session.id, purchaseId: purchase._id };
    }

    async completePurchase(purchaseId: string, providerReference: string) {
        if (!Types.ObjectId.isValid(purchaseId)) throw new BadRequestException('Invalid VIP purchase');
        const purchase = await this.vipPurchaseModel.findOneAndUpdate(
            { _id: new Types.ObjectId(purchaseId), status: 'pending' },
            { $set: { status: 'completed', transactionId: providerReference } },
            { new: true },
        );
        if (!purchase) {
            const existing = await this.vipPurchaseModel.findById(purchaseId);
            if (existing?.status === 'completed') return existing;
            throw new NotFoundException('Pending VIP purchase not found');
        }
        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + purchase.durationMonths);
        await this.userModel.findByIdAndUpdate(purchase.userId, { $set: { isVip: true, vipExpiresAt: expiresAt } });
        purchase.expiresAt = expiresAt;
        await purchase.save();
        return purchase;
    }

    async getAdminReviews(status = 'pending', search = '') {
        const filter: any = {};
        if (status === 'pending') filter.status = 'pending';
        else if (status === 'approved') filter.status = 'completed';
        else if (status === 'rejected') filter.status = 'failed';
        else if (status !== 'all') throw new BadRequestException('Status must be pending, approved, rejected or all');

        const q = String(search || '').trim();
        if (q) {
            const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\    async getPendingPurchases() {
        return this.vipPurchaseModel.find({ status: 'pending' }).populate('userId', 'femoId username femoMail email profile.firstName profile.lastName').sort({ createdAt: -1 }).exec();
    }

    async reviewPurchase(purchaseId: string, approve: boolean, adminId: string, reason?: string) {
        if (!Types.ObjectId.isValid(purchaseId)) throw new BadRequestException('Invalid VIP purchase');
        const purchase = await this.vipPurchaseModel.findOne({ _id: purchaseId, status: 'pending' });
        if (!purchase) throw new NotFoundException('Pending VIP purchase not found');
        if (approve) return this.completePurchase(purchaseId, 'ADMIN-APPROVED-' + adminId);
        purchase.status = 'failed';
        (purchase as any).reviewReason = reason || 'Payment proof rejected';
        await purchase.save();
        return purchase;
    }');
            const rx = new RegExp(escaped, 'i');
            const userOr: any[] = [
                { username: rx }, { email: rx }, { femoMail: rx },
                { 'phone.number': rx }, { 'phone.countryCode': rx },
                { 'profile.firstName': rx }, { 'profile.lastName': rx },
            ];
            if (/^\d+$/.test(q)) userOr.push({ femoId: Number(q) });
            const matchedUsers = await this.userModel.find({ $or: userOr }).select('_id').lean().exec();
            const searchOr: any[] = [{ transactionId: rx }, { _id: Types.ObjectId.isValid(q) ? new Types.ObjectId(q) : null }];
            if (matchedUsers.length) searchOr.push({ userId: { $in: matchedUsers.map((u: any) => u._id) } });
            const parsed = new Date(q);
            if (!Number.isNaN(parsed.getTime())) {
                const start = new Date(parsed); start.setHours(0,0,0,0);
                const end = new Date(start); end.setDate(end.getDate()+1);
                searchOr.push({ createdAt: { $gte: start, $lt: end } });
                searchOr.push({ approvedAt: { $gte: start, $lt: end } });
                searchOr.push({ rejectedAt: { $gte: start, $lt: end } });
            }
            filter.$or = searchOr;
        }
        return this.vipPurchaseModel.find(filter)
            .populate('userId', 'femoId username femoMail email phone profile.firstName profile.lastName profile.avatarUrl')
            .sort({ createdAt: -1 }).limit(500).lean().exec();
    }

    async getPendingPurchases() {
        return this.getAdminReviews('pending', '');
    }

    async reviewPurchase(purchaseId: string, approve: boolean, adminId: string, reason?: string) {
        if (!Types.ObjectId.isValid(purchaseId)) throw new BadRequestException('Invalid VIP purchase');
        if (!approve && !String(reason || '').trim()) throw new BadRequestException('A rejection reason is required');
        const reviewedAt = new Date();
        const update: any = approve
            ? { status: 'completed', approvedAt: reviewedAt, reviewedById: adminId, reviewReason: '' }
            : { status: 'failed', rejectedAt: reviewedAt, reviewedById: adminId, reviewReason: String(reason).trim() };
        const purchase: any = await this.vipPurchaseModel.findOneAndUpdate(
            { _id: new Types.ObjectId(purchaseId), status: 'pending' },
            { $set: update }, { new: true },
        ).populate('userId', 'femoId username femoMail email phone profile.firstName profile.lastName profile.avatarUrl').exec();
        if (!purchase) throw new NotFoundException('Pending VIP payment was already reviewed or does not exist');

        const user: any = purchase.userId;
        if (!user) throw new NotFoundException('VIP purchase user not found');
        let expiresAt: Date | null = null;
        if (approve) {
            expiresAt = new Date(reviewedAt);
            expiresAt.setMonth(expiresAt.getMonth() + Number(purchase.durationMonths || 12));
            await this.userModel.findByIdAndUpdate(user._id, {
                $set: { isVip: true, vipExpiresAt: expiresAt },
                $addToSet: { roles: 'vip' },
            }).exec();
            purchase.expiresAt = expiresAt;
            await purchase.save();
        }

        const name = [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username || 'FemoSpace member';
        const paymentAt = purchase.createdAt ? new Date(purchase.createdAt).toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC' : 'Not recorded';
        const reviewAt = reviewedAt.toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC';
        const summary = [
            'VIP PAYMENT REVIEW ' + (approve ? 'APPROVED' : 'REJECTED'),
            '',
            'Hello ' + name + ',',
            approve ? 'Your VIP payment has been approved by the FemoSpace Team. Your VIP membership is now active.' : 'Your VIP payment proof was rejected by the FemoSpace Team.',
            '',
            'PAYMENT DETAILS',
            'Amount: 

    async getVipStatus(userId: string) {
        const user = await this.userModel.findById(userId);
        if (!user) {
            throw new NotFoundException('User not found');
        }

        // Check if VIP expired
        if (user.isVip && user.vipExpiresAt && new Date() > user.vipExpiresAt) {
            user.isVip = false;
            await user.save();
        }

        return {
            isVip: user.isVip,
            vipExpiresAt: user.vipExpiresAt,
            daysRemaining: user.vipExpiresAt
                ? Math.ceil((user.vipExpiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
                : 0,
        };
    }

    async getVipPurchaseHistory(userId: string): Promise<VipPurchaseDocument[]> {
        return this.vipPurchaseModel
            .find({ userId: new Types.ObjectId(userId) })
            .sort({ createdAt: -1 })
            .exec();
    }
}
 + Number(purchase.amount || 0).toFixed(2),
            'Plan: ' + Number(purchase.durationMonths || 0) + ' months',
            'Payment method: ' + String(purchase.paymentMethod || 'Not recorded'),
            'Payment / transaction ID: ' + String(purchase.transactionId || 'Not provided'),
            'Payment submitted: ' + paymentAt,
            '',
            'ADMIN REVIEW DETAILS',
            'Decision: ' + (approve ? 'Approved' : 'Rejected'),
            'Reviewed at: ' + reviewAt,
            'Reviewed by: FemoSpace Admin',
            'Rejection reason: ' + (approve ? 'Not applicable' : String(reason).trim()),
            '',
            'VIP MEMBERSHIP',
            'Status: ' + (approve ? 'Active' : 'Not activated'),
            'VIP expiry: ' + (expiresAt ? expiresAt.toISOString() : 'Not applicable'),
            '',
            'ACCOUNT DETAILS',
            'Name: ' + name,
            'Username: @' + String(user.username || 'Not set'),
            'Femo ID: ' + String(user.femoId ?? 'Not set'),
            'Femo Mail: ' + String(user.femoMail || 'Not set'),
            'Email: ' + String(user.email || 'Not set'),
            'Phone: ' + [user.phone?.countryCode, user.phone?.number].filter(Boolean).join(' ') || 'Not set',
            '',
            'If you have any questions or need help, please contact FemoSpace Support.',
            'The FemoSpace Team',
        ].join('\n');
        await this.notificationModel.create({
            userId: String(user._id),
            type: approve ? 'vip_payment_approved' : 'vip_payment_rejected',
            category: 'monetization',
            title: approve ? 'VIP Payment Approved' : 'VIP Payment Rejected',
            message: approve ? 'Your VIP payment has been approved and your VIP membership is now active. Select View details for the full statement.' : 'Your VIP payment proof was rejected. Select View details for the full statement and reason.',
            details: summary,
            entityType: 'vip_purchase',
            entityId: String(purchase._id),
            priority: 'high',
            deliveryChannels: ['in-app'],
            isRead: false,
        });
        return purchase;
    }

    async getVipStatus(userId: string) {
        const user = await this.userModel.findById(userId);
        if (!user) {
            throw new NotFoundException('User not found');
        }

        // Check if VIP expired
        if (user.isVip && user.vipExpiresAt && new Date() > user.vipExpiresAt) {
            user.isVip = false;
            await user.save();
        }

        return {
            isVip: user.isVip,
            vipExpiresAt: user.vipExpiresAt,
            daysRemaining: user.vipExpiresAt
                ? Math.ceil((user.vipExpiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
                : 0,
        };
    }

    async getVipPurchaseHistory(userId: string): Promise<VipPurchaseDocument[]> {
        return this.vipPurchaseModel
            .find({ userId: new Types.ObjectId(userId) })
            .sort({ createdAt: -1 })
            .exec();
    }
}
