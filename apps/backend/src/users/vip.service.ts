import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from './schemas/user.schema';
import { VipPurchase, VipPurchaseDocument } from './schemas/vip-purchase.schema';
import { BuyVipDto } from './dto/buy-vip.dto';
import { Notification, NotificationDocument } from '../notifications/schemas/notification.schema';
import { CreatorEntity, CreatorEntityDocument } from '../creator-studio/schemas/creator-entity.schema';

@Injectable()
export class VipService {
    constructor(
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        @InjectModel(VipPurchase.name) private vipPurchaseModel: Model<VipPurchaseDocument>,
        @InjectModel(Notification.name) private notificationModel: Model<NotificationDocument>,
        @InjectModel(CreatorEntity.name) private creatorEntityModel: Model<CreatorEntityDocument>,
        private readonly config: ConfigService,
    ) { }

    private readonly VIP_MONTHLY_PRICE = 8.00;
    private readonly VIP_FIRST_MONTH_PRICE = 0.99;

    private async validateAccountIds(userId: string, accountIds: string[] = ['profile']) {
        const ids = Array.from(new Set((Array.isArray(accountIds) ? accountIds : ['profile']).map(v => String(v))));
        if (!ids.length || ids.length > 50) throw new BadRequestException('Select between 1 and 50 accounts.');
        const entityIds = ids.filter(id => id !== 'profile');
        if (entityIds.some(id => !Types.ObjectId.isValid(id))) throw new BadRequestException('Invalid selected account.');
        if (entityIds.length) {
            const allowed = await this.creatorEntityModel.find({ _id: { $in: entityIds.map(id => new Types.ObjectId(id)) }, status: 'active', $or: [
                { ownerId: new Types.ObjectId(userId) },
                { members: { $elemMatch: { userId: new Types.ObjectId(userId), role: { $in: ['owner', 'admin'] }, status: 'active' } } },
            ] }).select('_id').lean().exec();
            if (allowed.length !== entityIds.length) throw new BadRequestException('You can only purchase VIP for creator accounts you own or administer.');
        }
        return ids;
    }

    private async reservePrice(userId: string) {
        const previous = await this.vipPurchaseModel.findOne({
            userId: new Types.ObjectId(userId),
            $or: [{ status: 'completed' }, { status: 'pending', isIntroOffer: true }],
        }).select('_id status isIntroOffer').lean().exec();
        if (previous) {
            if (previous.status === 'pending' && previous.isIntroOffer) {
                throw new BadRequestException('Your first-month VIP offer is already awaiting payment or review.');
            }
            return { amount: this.VIP_MONTHLY_PRICE, isIntroOffer: false };
        }
        return { amount: this.VIP_FIRST_MONTH_PRICE, isIntroOffer: true };
    }

    async getVipPricing(userId: string, accountIds: string[] = ['profile']) {
        const selectedAccountIds = await this.validateAccountIds(userId, accountIds);
        const previous = await this.vipPurchaseModel.findOne({
            userId: new Types.ObjectId(userId),
            $or: [{ status: 'completed' }, { status: 'pending', isIntroOffer: true }],
        }).select('_id status isIntroOffer').lean().exec();
        const firstPurchaseEligible = !previous;
        return {
            durationMonths: 1,
            currency: 'USD',
            monthlyPrice: this.VIP_MONTHLY_PRICE,
            firstMonthPrice: firstPurchaseEligible ? this.VIP_FIRST_MONTH_PRICE : null,
            isFirstPurchaseEligible: firstPurchaseEligible,
            offerPending: Boolean(previous?.status === 'pending' && previous?.isIntroOffer),
            selectedCount: selectedAccountIds.length,
            totalMonthlyPrice: this.VIP_MONTHLY_PRICE * selectedAccountIds.length,
            totalFirstMonthPrice: (firstPurchaseEligible ? this.VIP_FIRST_MONTH_PRICE : this.VIP_MONTHLY_PRICE) * selectedAccountIds.length,
            selectedAccountIds,
        };
    }

    async buyVip(userId: string, buyVipDto: BuyVipDto & { accountIds?: string[] }): Promise<VipPurchaseDocument> {
        const user = await this.userModel.findById(userId);
        if (!user) throw new NotFoundException('User not found');
        const { durationMonths, paymentMethod, transactionId, proofUrl } = buyVipDto;
        const accountIds = await this.validateAccountIds(userId, buyVipDto.accountIds || ['profile']);
        if (durationMonths !== 1) throw new BadRequestException('VIP subscriptions are monthly only.');
        const { amount, isIntroOffer } = await this.reservePrice(userId);
        const purchase = new this.vipPurchaseModel({
            userId: new Types.ObjectId(userId), amount: amount * accountIds.length, accountIds, paymentMethod,
            transactionId: transactionId || undefined, proofUrl: proofUrl || undefined,
            durationMonths: 1, isIntroOffer,
            ...(isIntroOffer ? { introOfferKey: userId } : {}),
            status: 'pending',
        });
        try { await purchase.save(); }
        catch (error: any) {
            if (error?.code === 11000) throw new BadRequestException('Your first-month offer is already reserved or used.');
            throw error;
        }
        // Notify the member after the pending VIP payment is safely persisted.
        try {
            await this.notificationModel.create({
                userId: String(user._id),
                type: 'vip_payment_submitted',
                category: 'monetization',
                title: 'VIP Payment Submitted',
                message: 'Your VIP payment proof has been submitted successfully and is waiting for Admin review.',
                details: [
                    'VIP payment submitted',
                    'Amount: 
    }

    async createStripeCheckout(userId: string, durationMonths: number, requestedAccountIds: string[] = ['profile']) {
        if (durationMonths !== 1) throw new BadRequestException('VIP subscriptions are monthly only.');
        const user = await this.userModel.findById(userId);
        if (!user) throw new NotFoundException('User not found');
        const accountIds = await this.validateAccountIds(userId, requestedAccountIds);
        const { amount, isIntroOffer } = await this.reservePrice(userId);
        const totalAmount = amount * accountIds.length;
        const secret = this.config.get<string>('STRIPE_SECRET_KEY');
        if (!secret) throw new BadRequestException('Stripe is not configured');
        const stripe = new Stripe(secret, { apiVersion: '2025-02-24-preview' as any });
        const purchase = await this.vipPurchaseModel.create({
            userId: new Types.ObjectId(userId), amount: totalAmount, accountIds, paymentMethod: 'stripe',
            durationMonths: 1, isIntroOffer,
            ...(isIntroOffer ? { introOfferKey: userId } : {}),
            status: 'pending',
        });
        const frontend = this.config.get<string>('FRONTEND_URL') || 'https://femospace.space';
        let session: Stripe.Checkout.Session;
        try {
        session = await stripe.checkout.sessions.create({
            mode: 'payment', payment_method_types: ['card'],
            line_items: [{ price_data: { currency: 'usd', unit_amount: Math.round(amount * 100),
                product_data: { name: 'FemoSpace VIP Badge', description: '1 month VIP access for ' + accountIds.length + ' selected account(s)' } }, quantity: accountIds.length }],
            success_url: frontend + '/vip?payment=processing',
            cancel_url: frontend + '/vip?payment=cancelled',
            client_reference_id: String(purchase._id),
            metadata: { vipPurchaseId: String(purchase._id), userId, isIntroOffer: String(isIntroOffer), accountIds: JSON.stringify(accountIds) },
        });
        } catch (error) {
            await this.vipPurchaseModel.deleteOne({ _id: purchase._id, status: 'pending' });
            throw error;
        }
        purchase.transactionId = session.id;
        await purchase.save();
        return { url: session.url, sessionId: session.id, purchaseId: purchase._id };
    }

    async releaseExpiredCheckout(purchaseId: string) {
        if (!Types.ObjectId.isValid(purchaseId)) return;
        await this.vipPurchaseModel.updateOne(
            { _id: new Types.ObjectId(purchaseId), status: 'pending', isIntroOffer: true },
            { $set: { status: 'failed', reviewReason: 'Stripe checkout expired or was cancelled' }, $unset: { introOfferKey: 1 } },
        );
    }

    async completePurchase(purchaseId: string, providerReference: string) {
        if (!Types.ObjectId.isValid(purchaseId)) throw new BadRequestException('Invalid VIP purchase');
        const purchase = await this.vipPurchaseModel.findOneAndUpdate(
            { _id: new Types.ObjectId(purchaseId), status: 'pending' },
            { $set: { status: 'completed', transactionId: providerReference } }, { new: true },
        );
        if (!purchase) {
            const existing = await this.vipPurchaseModel.findById(purchaseId);
            if (existing?.status === 'completed') return existing;
            throw new NotFoundException('Pending VIP purchase not found');
        }
        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + purchase.durationMonths);
        const accountIds: string[] = Array.isArray((purchase as any).accountIds) && (purchase as any).accountIds.length ? (purchase as any).accountIds : ['profile'];
        if (accountIds.includes('profile')) await this.userModel.findByIdAndUpdate(purchase.userId, { $set: { isVip: true, vipExpiresAt: expiresAt }, $addToSet: { roles: 'vip' } });
        const entityIds = accountIds.filter(id => id !== 'profile' && Types.ObjectId.isValid(id));
        if (entityIds.length) await this.creatorEntityModel.updateMany({ _id: { $in: entityIds } }, { $set: { isVip: true, vipExpiresAt: expiresAt } });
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
            const escaped = q.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
            const rx = new RegExp(escaped, 'i');
            const usernameRx = new RegExp(escaped.replace(/^@/, ''), 'i');
            const userOr: any[] = [
                { username: usernameRx }, { email: rx }, { femoMail: rx },
                { 'phone.number': rx }, { 'phone.countryCode': rx },
                { 'profile.firstName': rx }, { 'profile.lastName': rx },
                { $expr: { $regexMatch: { input: { $concat: [{ $ifNull: ['$profile.firstName', ''] }, ' ', { $ifNull: ['$profile.lastName', ''] }] }, regex: escaped.replace(/^@/, ''), options: 'i' } } },
                { $expr: { $regexMatch: { input: { $concat: [{ $ifNull: ['$phone.countryCode', ''] }, ' ', { $ifNull: ['$phone.number', ''] }] }, regex: escaped, options: 'i' } } },
            ];
            if (/^\d+$/.test(q)) userOr.push({ femoId: Number(q) });
            const matchedUsers = await this.userModel.find({ $or: userOr }).select('_id').lean().exec();
            const searchOr: any[] = [{ transactionId: rx }];
            if (Types.ObjectId.isValid(q)) searchOr.push({ _id: new Types.ObjectId(q) });
            if (matchedUsers.length) searchOr.push({ userId: { $in: matchedUsers.map((u: any) => u._id) } });
            const parsed = new Date(q);
            if (!Number.isNaN(parsed.getTime())) {
                const start = new Date(parsed); start.setHours(0, 0, 0, 0);
                const end = new Date(start); end.setDate(end.getDate() + 1);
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

    async getPendingPurchases() { return this.getAdminReviews('pending', ''); }

    async reviewPurchase(purchaseId: string, approve: boolean, adminId: string, reviewer: { firstName?: string; lastName?: string; jobTitle?: string; adminRole?: string } = {}, reason?: string) {
        if (!Types.ObjectId.isValid(purchaseId)) throw new BadRequestException('Invalid VIP purchase');
        if (!approve && !String(reason || '').trim()) throw new BadRequestException('A rejection reason is required');
        const reviewedAt = new Date();
        const reviewerName = [reviewer.firstName, reviewer.lastName].filter(Boolean).join(' ').trim() || 'FemoSpace Admin';
        const reviewerPosition = String(reviewer.jobTitle || '').trim() || String(reviewer.adminRole || 'ADMIN').replace(/_/g, ' ');
        const purchase: any = await this.vipPurchaseModel.findOneAndUpdate(
            { _id: new Types.ObjectId(purchaseId), status: { $in: ['pending', 'completed', 'failed'] } },
            { $set: {
                status: approve ? 'completed' : 'failed',
                approvedAt: approve ? reviewedAt : null,
                rejectedAt: approve ? null : reviewedAt,
                reviewedById: adminId,
                reviewedByName: reviewerName,
                reviewedByPosition: reviewerPosition,
                reviewedByRole: reviewer.adminRole || 'ADMIN',
                reviewReason: approve ? '' : String(reason).trim(),
            }, ...(approve ? {} : { $unset: { introOfferKey: 1 } }) },
            { new: true },
        ).populate('userId', 'femoId username femoMail email phone profile.firstName profile.lastName profile.avatarUrl').exec();
        if (!purchase) throw new NotFoundException('VIP payment was not found or cannot be reviewed');
        const user: any = purchase.userId;
        if (!user) throw new NotFoundException('VIP purchase user not found');

        let expiresAt: Date | null = null;
        if (approve) {
            expiresAt = new Date(reviewedAt);
            expiresAt.setMonth(expiresAt.getMonth() + Number(purchase.durationMonths || 1));
            const accountIds: string[] = Array.isArray(purchase.accountIds) && purchase.accountIds.length ? purchase.accountIds : ['profile'];
            if (accountIds.includes('profile')) await this.userModel.findByIdAndUpdate(user._id, { $set: { isVip: true, vipExpiresAt: expiresAt }, $addToSet: { roles: 'vip' } }).exec();
            const entityIds = accountIds.filter(id => id !== 'profile' && Types.ObjectId.isValid(id));
            if (entityIds.length) await this.creatorEntityModel.updateMany({ _id: { $in: entityIds } }, { $set: { isVip: true, vipExpiresAt: expiresAt } }).exec();
            purchase.expiresAt = expiresAt;
            await purchase.save();
        } else {
            const selectedIds: string[] = Array.isArray(purchase.accountIds) && purchase.accountIds.length ? purchase.accountIds : ['profile'];
            if (selectedIds.includes('profile')) {
                const otherProfilePurchase: any = await this.vipPurchaseModel.findOne({
                    userId: user._id, _id: { $ne: purchase._id }, status: 'completed', expiresAt: { $gt: reviewedAt },
                    $or: [{ accountIds: 'profile' }, { accountIds: { $exists: false } }, { accountIds: { $size: 0 } }],
                }).sort({ expiresAt: -1 }).select('expiresAt').lean().exec();
                if (otherProfilePurchase) await this.userModel.findByIdAndUpdate(user._id, { $set: { isVip: true, vipExpiresAt: otherProfilePurchase.expiresAt }, $addToSet: { roles: 'vip' } }).exec();
                else await this.userModel.findByIdAndUpdate(user._id, { $set: { isVip: false, vipExpiresAt: null }, $pull: { roles: 'vip' } }).exec();
            }
            for (const entityId of selectedIds.filter(id => id !== 'profile' && Types.ObjectId.isValid(id))) {
                const otherEntityPurchase = await this.vipPurchaseModel.findOne({
                    userId: user._id, _id: { $ne: purchase._id }, status: 'completed', expiresAt: { $gt: reviewedAt }, accountIds: entityId,
                }).sort({ expiresAt: -1 }).select('expiresAt').lean().exec();
                await this.creatorEntityModel.findByIdAndUpdate(entityId, otherEntityPurchase
                    ? { $set: { isVip: true, vipExpiresAt: otherEntityPurchase.expiresAt } }
                    : { $set: { isVip: false, vipExpiresAt: null } }).exec();
            }
            purchase.expiresAt = null as any;
            await purchase.save();
        }

        const name = [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username || 'FemoSpace member';
        const paymentAt = purchase.createdAt ? new Date(purchase.createdAt).toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC' : 'Not recorded';
        const reviewAt = reviewedAt.toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC';
        const summary = [
            'VIP PAYMENT REVIEW ' + (approve ? 'APPROVED' : 'REJECTED'), '',
            'Hello ' + name + ',',
            approve ? 'Your VIP payment has been approved by the FemoSpace Team. Your VIP membership is now active.' : 'Your VIP payment has been rejected by the FemoSpace Team. VIP access from this payment has been deactivated unless another approved active VIP purchase remains.',
            '', 'PAYMENT DETAILS',
            'Amount: $' + Number(purchase.amount || 0).toFixed(2),
            'Plan: ' + Number(purchase.durationMonths || 1) + ' month' + (purchase.isIntroOffer ? ' (first-purchase offer)' : ''),
            'Payment method: ' + String(purchase.paymentMethod || 'Not recorded'),
            'Payment / transaction ID: ' + String(purchase.transactionId || 'Not provided'),
            'Payment submitted: ' + paymentAt, '',
            'ADMIN REVIEW DETAILS',
            'Decision: ' + (approve ? 'Approved' : 'Rejected'),
            'Reviewed at: ' + reviewAt,
            'Reviewed by: ' + reviewerName,
            'Position: ' + reviewerPosition,
            'Rejection reason: ' + (approve ? 'Not applicable' : String(reason).trim()), '',
            'VIP MEMBERSHIP',
            'Status: ' + (approve ? 'Active' : 'Not activated'),
            'VIP expiry: ' + (expiresAt ? expiresAt.toISOString() : 'Not applicable'), '',
            'ACCOUNT DETAILS',
            'Name: ' + name,
            'Username: @' + String(user.username || 'Not set'),
            'Femo ID: ' + String(user.femoId ?? 'Not set'),
            'Femo Mail: ' + String(user.femoMail || 'Not set'),
            'Email: ' + String(user.email || 'Not set'),
            'Phone: ' + ([user.phone?.countryCode, user.phone?.number].filter(Boolean).join(' ') || 'Not set'), '',
            'If you have any questions or need help, please contact FemoSpace Support.',
            'The FemoSpace Team',
        ].join('\n');
        await this.notificationModel.create({
            userId: String(user._id),
            type: approve ? 'vip_payment_approved' : 'vip_payment_rejected',
            category: 'monetization',
            title: approve ? 'VIP Payment Approved' : 'VIP Payment Rejected',
            message: approve ? 'Your VIP payment has been approved and your VIP membership is now active. Select View details for the full statement.' : 'Your VIP payment was rejected. Select View details for the full statement and reason.',
            details: summary, entityType: 'vip_purchase', entityId: String(purchase._id),
            priority: 'high', deliveryChannels: ['in-app'], isRead: false,
        });
        return purchase;
    }

    async getVipStatus(userId: string) {
        const user = await this.userModel.findById(userId);
        if (!user) throw new NotFoundException('User not found');
        if (user.isVip && user.vipExpiresAt && new Date() > user.vipExpiresAt) {
            user.isVip = false;
            await user.save();
        }
        return {
            isVip: user.isVip, vipExpiresAt: user.vipExpiresAt,
            daysRemaining: user.vipExpiresAt ? Math.ceil((user.vipExpiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)) : 0,
        };
    }

    async getVipPurchaseHistory(userId: string): Promise<VipPurchaseDocument[]> {
        return this.vipPurchaseModel.find({ userId: new Types.ObjectId(userId) }).sort({ createdAt: -1 }).exec();
    }
}
 + Number(purchase.amount || 0).toFixed(2),
                    'Payment method: ' + String(purchase.paymentMethod || 'Not recorded'),
                    'Transaction ID: ' + String(purchase.transactionId || 'Not provided'),
                    'Submitted at: ' + new Date().toISOString(),
                    'Status: Pending Admin review',
                ].join(String.fromCharCode(10)),
                entityType: 'vip_purchase',
                entityId: String(purchase._id),
                priority: 'medium',
                deliveryChannels: ['in-app'],
                isRead: false,
            });
        } catch (notificationError) {
            console.error('VIP payment notification could not be created', notificationError);
        }
        return purchase;
    }

    async createStripeCheckout(userId: string, durationMonths: number, requestedAccountIds: string[] = ['profile']) {
        if (durationMonths !== 1) throw new BadRequestException('VIP subscriptions are monthly only.');
        const user = await this.userModel.findById(userId);
        if (!user) throw new NotFoundException('User not found');
        const accountIds = await this.validateAccountIds(userId, requestedAccountIds);
        const { amount, isIntroOffer } = await this.reservePrice(userId);
        const totalAmount = amount * accountIds.length;
        const secret = this.config.get<string>('STRIPE_SECRET_KEY');
        if (!secret) throw new BadRequestException('Stripe is not configured');
        const stripe = new Stripe(secret, { apiVersion: '2025-02-24-preview' as any });
        const purchase = await this.vipPurchaseModel.create({
            userId: new Types.ObjectId(userId), amount: totalAmount, accountIds, paymentMethod: 'stripe',
            durationMonths: 1, isIntroOffer,
            ...(isIntroOffer ? { introOfferKey: userId } : {}),
            status: 'pending',
        });
        const frontend = this.config.get<string>('FRONTEND_URL') || 'https://femospace.space';
        let session: Stripe.Checkout.Session;
        try {
        session = await stripe.checkout.sessions.create({
            mode: 'payment', payment_method_types: ['card'],
            line_items: [{ price_data: { currency: 'usd', unit_amount: Math.round(amount * 100),
                product_data: { name: 'FemoSpace VIP Badge', description: '1 month VIP access for ' + accountIds.length + ' selected account(s)' } }, quantity: accountIds.length }],
            success_url: frontend + '/vip?payment=processing',
            cancel_url: frontend + '/vip?payment=cancelled',
            client_reference_id: String(purchase._id),
            metadata: { vipPurchaseId: String(purchase._id), userId, isIntroOffer: String(isIntroOffer), accountIds: JSON.stringify(accountIds) },
        });
        } catch (error) {
            await this.vipPurchaseModel.deleteOne({ _id: purchase._id, status: 'pending' });
            throw error;
        }
        purchase.transactionId = session.id;
        await purchase.save();
        return { url: session.url, sessionId: session.id, purchaseId: purchase._id };
    }

    async releaseExpiredCheckout(purchaseId: string) {
        if (!Types.ObjectId.isValid(purchaseId)) return;
        await this.vipPurchaseModel.updateOne(
            { _id: new Types.ObjectId(purchaseId), status: 'pending', isIntroOffer: true },
            { $set: { status: 'failed', reviewReason: 'Stripe checkout expired or was cancelled' }, $unset: { introOfferKey: 1 } },
        );
    }

    async completePurchase(purchaseId: string, providerReference: string) {
        if (!Types.ObjectId.isValid(purchaseId)) throw new BadRequestException('Invalid VIP purchase');
        const purchase = await this.vipPurchaseModel.findOneAndUpdate(
            { _id: new Types.ObjectId(purchaseId), status: 'pending' },
            { $set: { status: 'completed', transactionId: providerReference } }, { new: true },
        );
        if (!purchase) {
            const existing = await this.vipPurchaseModel.findById(purchaseId);
            if (existing?.status === 'completed') return existing;
            throw new NotFoundException('Pending VIP purchase not found');
        }
        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + purchase.durationMonths);
        const accountIds: string[] = Array.isArray((purchase as any).accountIds) && (purchase as any).accountIds.length ? (purchase as any).accountIds : ['profile'];
        if (accountIds.includes('profile')) await this.userModel.findByIdAndUpdate(purchase.userId, { $set: { isVip: true, vipExpiresAt: expiresAt }, $addToSet: { roles: 'vip' } });
        const entityIds = accountIds.filter(id => id !== 'profile' && Types.ObjectId.isValid(id));
        if (entityIds.length) await this.creatorEntityModel.updateMany({ _id: { $in: entityIds } }, { $set: { isVip: true, vipExpiresAt: expiresAt } });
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
            const escaped = q.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
            const rx = new RegExp(escaped, 'i');
            const usernameRx = new RegExp(escaped.replace(/^@/, ''), 'i');
            const userOr: any[] = [
                { username: usernameRx }, { email: rx }, { femoMail: rx },
                { 'phone.number': rx }, { 'phone.countryCode': rx },
                { 'profile.firstName': rx }, { 'profile.lastName': rx },
                { $expr: { $regexMatch: { input: { $concat: [{ $ifNull: ['$profile.firstName', ''] }, ' ', { $ifNull: ['$profile.lastName', ''] }] }, regex: escaped.replace(/^@/, ''), options: 'i' } } },
                { $expr: { $regexMatch: { input: { $concat: [{ $ifNull: ['$phone.countryCode', ''] }, ' ', { $ifNull: ['$phone.number', ''] }] }, regex: escaped, options: 'i' } } },
            ];
            if (/^\d+$/.test(q)) userOr.push({ femoId: Number(q) });
            const matchedUsers = await this.userModel.find({ $or: userOr }).select('_id').lean().exec();
            const searchOr: any[] = [{ transactionId: rx }];
            if (Types.ObjectId.isValid(q)) searchOr.push({ _id: new Types.ObjectId(q) });
            if (matchedUsers.length) searchOr.push({ userId: { $in: matchedUsers.map((u: any) => u._id) } });
            const parsed = new Date(q);
            if (!Number.isNaN(parsed.getTime())) {
                const start = new Date(parsed); start.setHours(0, 0, 0, 0);
                const end = new Date(start); end.setDate(end.getDate() + 1);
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

    async getPendingPurchases() { return this.getAdminReviews('pending', ''); }

    async reviewPurchase(purchaseId: string, approve: boolean, adminId: string, reviewer: { firstName?: string; lastName?: string; jobTitle?: string; adminRole?: string } = {}, reason?: string) {
        if (!Types.ObjectId.isValid(purchaseId)) throw new BadRequestException('Invalid VIP purchase');
        if (!approve && !String(reason || '').trim()) throw new BadRequestException('A rejection reason is required');
        const reviewedAt = new Date();
        const reviewerName = [reviewer.firstName, reviewer.lastName].filter(Boolean).join(' ').trim() || 'FemoSpace Admin';
        const reviewerPosition = String(reviewer.jobTitle || '').trim() || String(reviewer.adminRole || 'ADMIN').replace(/_/g, ' ');
        const purchase: any = await this.vipPurchaseModel.findOneAndUpdate(
            { _id: new Types.ObjectId(purchaseId), status: { $in: ['pending', 'completed', 'failed'] } },
            { $set: {
                status: approve ? 'completed' : 'failed',
                approvedAt: approve ? reviewedAt : null,
                rejectedAt: approve ? null : reviewedAt,
                reviewedById: adminId,
                reviewedByName: reviewerName,
                reviewedByPosition: reviewerPosition,
                reviewedByRole: reviewer.adminRole || 'ADMIN',
                reviewReason: approve ? '' : String(reason).trim(),
            }, ...(approve ? {} : { $unset: { introOfferKey: 1 } }) },
            { new: true },
        ).populate('userId', 'femoId username femoMail email phone profile.firstName profile.lastName profile.avatarUrl').exec();
        if (!purchase) throw new NotFoundException('VIP payment was not found or cannot be reviewed');
        const user: any = purchase.userId;
        if (!user) throw new NotFoundException('VIP purchase user not found');

        let expiresAt: Date | null = null;
        if (approve) {
            expiresAt = new Date(reviewedAt);
            expiresAt.setMonth(expiresAt.getMonth() + Number(purchase.durationMonths || 1));
            const accountIds: string[] = Array.isArray(purchase.accountIds) && purchase.accountIds.length ? purchase.accountIds : ['profile'];
            if (accountIds.includes('profile')) await this.userModel.findByIdAndUpdate(user._id, { $set: { isVip: true, vipExpiresAt: expiresAt }, $addToSet: { roles: 'vip' } }).exec();
            const entityIds = accountIds.filter(id => id !== 'profile' && Types.ObjectId.isValid(id));
            if (entityIds.length) await this.creatorEntityModel.updateMany({ _id: { $in: entityIds } }, { $set: { isVip: true, vipExpiresAt: expiresAt } }).exec();
            purchase.expiresAt = expiresAt;
            await purchase.save();
        } else {
            const selectedIds: string[] = Array.isArray(purchase.accountIds) && purchase.accountIds.length ? purchase.accountIds : ['profile'];
            if (selectedIds.includes('profile')) {
                const otherProfilePurchase: any = await this.vipPurchaseModel.findOne({
                    userId: user._id, _id: { $ne: purchase._id }, status: 'completed', expiresAt: { $gt: reviewedAt },
                    $or: [{ accountIds: 'profile' }, { accountIds: { $exists: false } }, { accountIds: { $size: 0 } }],
                }).sort({ expiresAt: -1 }).select('expiresAt').lean().exec();
                if (otherProfilePurchase) await this.userModel.findByIdAndUpdate(user._id, { $set: { isVip: true, vipExpiresAt: otherProfilePurchase.expiresAt }, $addToSet: { roles: 'vip' } }).exec();
                else await this.userModel.findByIdAndUpdate(user._id, { $set: { isVip: false, vipExpiresAt: null }, $pull: { roles: 'vip' } }).exec();
            }
            for (const entityId of selectedIds.filter(id => id !== 'profile' && Types.ObjectId.isValid(id))) {
                const otherEntityPurchase = await this.vipPurchaseModel.findOne({
                    userId: user._id, _id: { $ne: purchase._id }, status: 'completed', expiresAt: { $gt: reviewedAt }, accountIds: entityId,
                }).sort({ expiresAt: -1 }).select('expiresAt').lean().exec();
                await this.creatorEntityModel.findByIdAndUpdate(entityId, otherEntityPurchase
                    ? { $set: { isVip: true, vipExpiresAt: otherEntityPurchase.expiresAt } }
                    : { $set: { isVip: false, vipExpiresAt: null } }).exec();
            }
            purchase.expiresAt = null as any;
            await purchase.save();
        }

        const name = [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username || 'FemoSpace member';
        const paymentAt = purchase.createdAt ? new Date(purchase.createdAt).toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC' : 'Not recorded';
        const reviewAt = reviewedAt.toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC';
        const summary = [
            'VIP PAYMENT REVIEW ' + (approve ? 'APPROVED' : 'REJECTED'), '',
            'Hello ' + name + ',',
            approve ? 'Your VIP payment has been approved by the FemoSpace Team. Your VIP membership is now active.' : 'Your VIP payment has been rejected by the FemoSpace Team. VIP access from this payment has been deactivated unless another approved active VIP purchase remains.',
            '', 'PAYMENT DETAILS',
            'Amount: $' + Number(purchase.amount || 0).toFixed(2),
            'Plan: ' + Number(purchase.durationMonths || 1) + ' month' + (purchase.isIntroOffer ? ' (first-purchase offer)' : ''),
            'Payment method: ' + String(purchase.paymentMethod || 'Not recorded'),
            'Payment / transaction ID: ' + String(purchase.transactionId || 'Not provided'),
            'Payment submitted: ' + paymentAt, '',
            'ADMIN REVIEW DETAILS',
            'Decision: ' + (approve ? 'Approved' : 'Rejected'),
            'Reviewed at: ' + reviewAt,
            'Reviewed by: ' + reviewerName,
            'Position: ' + reviewerPosition,
            'Rejection reason: ' + (approve ? 'Not applicable' : String(reason).trim()), '',
            'VIP MEMBERSHIP',
            'Status: ' + (approve ? 'Active' : 'Not activated'),
            'VIP expiry: ' + (expiresAt ? expiresAt.toISOString() : 'Not applicable'), '',
            'ACCOUNT DETAILS',
            'Name: ' + name,
            'Username: @' + String(user.username || 'Not set'),
            'Femo ID: ' + String(user.femoId ?? 'Not set'),
            'Femo Mail: ' + String(user.femoMail || 'Not set'),
            'Email: ' + String(user.email || 'Not set'),
            'Phone: ' + ([user.phone?.countryCode, user.phone?.number].filter(Boolean).join(' ') || 'Not set'), '',
            'If you have any questions or need help, please contact FemoSpace Support.',
            'The FemoSpace Team',
        ].join('\n');
        await this.notificationModel.create({
            userId: String(user._id),
            type: approve ? 'vip_payment_approved' : 'vip_payment_rejected',
            category: 'monetization',
            title: approve ? 'VIP Payment Approved' : 'VIP Payment Rejected',
            message: approve ? 'Your VIP payment has been approved and your VIP membership is now active. Select View details for the full statement.' : 'Your VIP payment was rejected. Select View details for the full statement and reason.',
            details: summary, entityType: 'vip_purchase', entityId: String(purchase._id),
            priority: 'high', deliveryChannels: ['in-app'], isRead: false,
        });
        return purchase;
    }

    async getVipStatus(userId: string) {
        const user = await this.userModel.findById(userId);
        if (!user) throw new NotFoundException('User not found');
        if (user.isVip && user.vipExpiresAt && new Date() > user.vipExpiresAt) {
            user.isVip = false;
            await user.save();
        }
        return {
            isVip: user.isVip, vipExpiresAt: user.vipExpiresAt,
            daysRemaining: user.vipExpiresAt ? Math.ceil((user.vipExpiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)) : 0,
        };
    }

    async getVipPurchaseHistory(userId: string): Promise<VipPurchaseDocument[]> {
        return this.vipPurchaseModel.find({ userId: new Types.ObjectId(userId) }).sort({ createdAt: -1 }).exec();
    }
}
