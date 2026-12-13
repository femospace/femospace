import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from './schemas/user.schema';
import { VipPurchase, VipPurchaseDocument } from './schemas/vip-purchase.schema';
import { BuyVipDto } from './dto/buy-vip.dto';

@Injectable()
export class VipService {
    constructor(
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        @InjectModel(VipPurchase.name) private vipPurchaseModel: Model<VipPurchaseDocument>,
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

    async getPendingPurchases() {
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
