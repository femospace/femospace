import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { WalletAccount } from './schemas/wallet.schema';
import { Transaction, TransactionType, PaymentMethod } from './schemas/transaction.schema';
import { Escrow } from './schemas/escrow.schema';
import { User } from '../users/schemas/user.schema';
import { VipPurchase } from '../users/schemas/vip-purchase.schema';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class WalletService {
    constructor(
        @InjectModel(WalletAccount.name) private walletModel: Model<WalletAccount>,
        @InjectModel(Transaction.name) private transactionModel: Model<Transaction>,
        @InjectModel(Escrow.name) private escrowModel: Model<Escrow>,
        @InjectModel(User.name) private userModel: Model<User>,
        @InjectModel(VipPurchase.name) private vipPurchaseModel: Model<VipPurchase>,
        @InjectConnection() private readonly connection: Connection,
        private readonly notificationsService: NotificationsService,
    ) { }

    async getOrCreateWallet(userId: string): Promise<WalletAccount> {
        if (!userId) throw new BadRequestException('User ID is required');

        // Ensure we use ObjectId if it's a valid hex string, 
        // otherwise try plain string (for flexibility/testing)
        const id = Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;

        let wallet = await this.walletModel.findOne({ userId: id });
        if (!wallet) {
            wallet = new this.walletModel({ userId: id });
            try {
                await wallet.save();
            } catch (err) {
                // Handle duplicate key if multiple requests hit at once
                if (err.code === 11000) {
                    const existing = await this.walletModel.findOne({ userId: id });
                    if (!existing) throw new NotFoundException('Wallet creation conflict');
                    return existing;
                }
                throw err;
            }
        }
        return wallet;
    }

    async recordTransaction(
        userId: string,
        type: TransactionType,
        amount: number,
        method: PaymentMethod,
        referenceId?: string,
        description?: string,
        metadata?: any,
        status: 'pending' | 'completed' | 'failed' = 'completed'
    ): Promise<Transaction> {
        const id = Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;
        const transaction = new this.transactionModel({
            userId: id,
            type,
            amount,
            method,
            referenceId,
            description,
            metadata,
            status,
        });
        const saved = await transaction.save();
        // Every persisted wallet transaction creates an in-app notification.
        // Notification delivery must never roll back a valid financial record.
        try {
            const label = type === 'deposit' ? 'Wallet deposit' : type === 'withdraw' ? 'Wallet withdrawal' : 'Wallet transaction';
            const state = status === 'pending' ? 'submitted and is awaiting Admin review' : status === 'completed' ? 'completed' : status;
            await this.notificationsService.createNotification({
                userId: String(userId),
                type: 'wallet_transaction',
                category: 'monetization',
                title: label + ' update',
                message: label + ' of ' + amount.toFixed(2) + ' ' + 'USD ' + state + '.',
                entityType: 'wallet-transaction',
                entityId: String(saved._id),
                priority: status === 'pending' ? 'medium' : 'low',
            });
        } catch (notificationError) {
            console.error('Wallet transaction notification could not be created', notificationError);
        }
        return saved;
    }

    /**
     * Deposit logic: In a real system, this would be called AFTER gateway verification (webhook)
     * For the manual Bank Transfer, it will start with 'pending' status.
     */
    async deposit(userId: string, amount: number, method: PaymentMethod, referenceId?: string): Promise<any> {
        if (!Number.isFinite(amount) || amount <= 0 || amount > 5000) {
            throw new BadRequestException('Deposit amount must be between 0 and 5000 USD');
        }
        if (method !== 'bank-transfer') {
            throw new BadRequestException('Deposits are credited only after verified payment-provider confirmation');
        }
        await this.getOrCreateWallet(userId);
        const transaction = await this.recordTransaction(
            userId, 'deposit', amount, method, referenceId,
            'Bank transfer submitted; awaiting manual verification', {}, 'pending'
        );
        return { transaction, status: 'pending', message: 'Funds will be credited after verification' };
    }

    /**
     * Marketplace Escrow: Holds buyer funds when an order is placed.
     */
    async holdInEscrow(buyerId: string, sellerId: string, amount: number, orderId: string): Promise<Escrow> {
        if (!Types.ObjectId.isValid(buyerId) || !Types.ObjectId.isValid(sellerId) || !Types.ObjectId.isValid(orderId)) {
            throw new BadRequestException('Invalid buyer, seller, or order identifier');
        }
        if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Escrow amount must be positive');

        const session = await this.connection.startSession();
        try {
            await session.withTransaction(async () => {
                const buyerObjectId = new Types.ObjectId(buyerId);
                const sellerObjectId = new Types.ObjectId(sellerId);
                const buyerWallet = await this.walletModel.findOneAndUpdate(
                    { userId: buyerObjectId, availableBalance: { $gte: amount } },
                    { $inc: { availableBalance: -amount, escrowBalance: amount } },
                    { new: true, session },
                );
                if (!buyerWallet) throw new BadRequestException('Insufficient wallet balance');
                const existing = await this.escrowModel.findOne({ orderId: new Types.ObjectId(orderId) }).session(session);
                if (existing) throw new BadRequestException('Escrow already exists for this order');
                const [escrow] = await this.escrowModel.create([{
                    orderId: new Types.ObjectId(orderId),
                    buyerId: buyerObjectId,
                    sellerId: sellerObjectId,
                    amount,
                    status: 'held',
                    releaseDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
                } as any], { session });
                await this.transactionModel.create([{
                    userId: buyerObjectId, type: 'escrow', amount, method: 'femo-wallet',
                    referenceId: orderId, description: 'Purchase held in escrow', status: 'completed',
                }], { session });
            });
            const persistedEscrow = await this.escrowModel.findOne({ orderId: new Types.ObjectId(orderId), status: 'held' }).exec();
            if (!persistedEscrow) throw new BadRequestException('Escrow could not be created');
            return persistedEscrow;
        } finally {
            await session.endSession();
        }
    }

    async releaseEscrow(orderId: string, requesterId: string): Promise<void> {
        if (!Types.ObjectId.isValid(orderId) || !Types.ObjectId.isValid(requesterId)) {
            throw new BadRequestException('Invalid order or user identifier');
        }
        const session = await this.connection.startSession();
        try {
            await session.withTransaction(async () => {
                const escrow = await this.escrowModel.findOneAndUpdate(
                    {
                        orderId: new Types.ObjectId(orderId),
                        buyerId: new Types.ObjectId(requesterId),
                        status: 'held',
                    },
                    { $set: { status: 'released' } },
                    { new: true, session },
                );
                if (!escrow) {
                    throw new NotFoundException('Active escrow for this order was not found or you are not authorized to release it');
                }

                const buyerWallet = await this.walletModel.findOneAndUpdate(
                    { userId: escrow.buyerId, escrowBalance: { $gte: escrow.amount } },
                    { $inc: { escrowBalance: -escrow.amount } },
                    { new: true, session },
                );
                if (!buyerWallet) throw new BadRequestException('Buyer escrow balance is inconsistent; release cancelled');

                const sellerWallet = await this.walletModel.findOneAndUpdate(
                    { userId: escrow.sellerId },
                    { $inc: { availableBalance: escrow.amount } },
                    { new: true, upsert: true, setDefaultsOnInsert: true, session },
                );
                if (!sellerWallet) throw new BadRequestException('Seller wallet could not be updated');

                await this.transactionModel.create([
                    {
                        userId: escrow.buyerId, type: 'release', amount: escrow.amount,
                        method: 'femo-wallet', referenceId: orderId,
                        description: 'Funds released to seller', status: 'completed',
                    },
                    {
                        userId: escrow.sellerId, type: 'purchase', amount: escrow.amount,
                        method: 'femo-wallet', referenceId: orderId,
                        description: 'Sales profit received', status: 'completed',
                    },
                ], { session });
            });
        } finally {
            await session.endSession();
        }
    }

    private readonly DAILY_FREE_AI_CREDITS = 8;

    private utcDayKey(date = new Date()): string {
        return date.toISOString().slice(0, 10);
    }

    private async refreshDailyFreeAICredits(userId: string): Promise<void> {
        if (!Types.ObjectId.isValid(userId)) throw new BadRequestException('Invalid user ID for daily AI credits');

        const id = new Types.ObjectId(userId);
        const today = this.utcDayKey();
        await this.getOrCreateWallet(userId);

        // Use the native MongoDB collection here. Older wallet documents predate
        // the AI-credit fields, and bypassing Mongoose update casting/strict mode
        // ensures the daily allowance fields are actually persisted.
        await this.walletModel.collection.updateOne(
            { userId: id, dailyFreeAICreditsDate: { $ne: today } },
            {
                $set: {
                    dailyFreeAICredits: this.DAILY_FREE_AI_CREDITS,
                    dailyFreeAICreditsDate: today,
                },
            },
        );

        const wallet = await this.walletModel.collection.findOne(
            { userId: id },
            { projection: { dailyFreeAICredits: 1, dailyFreeAICreditsDate: 1 } },
        );

        if (
            !wallet ||
            wallet.dailyFreeAICreditsDate !== today ||
            typeof wallet.dailyFreeAICredits !== 'number' ||
            !Number.isFinite(wallet.dailyFreeAICredits) ||
            wallet.dailyFreeAICredits < 0
        ) {
            throw new BadRequestException('Daily free AI credits could not be initialized. Please try again shortly.');
        }
    }

    async deductAICredits(userId: string, amount: number, toolName: string): Promise<'daily-free' | 'wallet'> {
        if (!Types.ObjectId.isValid(userId) || !Number.isFinite(amount) || amount <= 0) {
            throw new BadRequestException('Invalid AI credit charge');
        }
        await this.refreshDailyFreeAICredits(userId);
        const session = await this.connection.startSession();
        let source: 'daily-free' | 'wallet' = 'wallet';
        try {
            await session.withTransaction(async () => {
                const id = new Types.ObjectId(userId);
                const freeWallet = await this.walletModel.findOneAndUpdate(
                    { userId: id, dailyFreeAICredits: { $gte: amount }, dailyFreeAICreditsDate: this.utcDayKey() },
                    { $inc: { dailyFreeAICredits: -amount } },
                    { new: true, session },
                );
                if (freeWallet) {
                    source = 'daily-free';
                } else {
                    const paidWallet = await this.walletModel.findOneAndUpdate(
                        { userId: id, availableBalance: { $gte: amount } },
                        { $inc: { availableBalance: -amount } },
                        { new: true, session },
                    );
                    if (!paidWallet) throw new BadRequestException(`Insufficient balance for AI Tool: ${toolName}. Your daily free AI credits may be used up.`);
                    source = 'wallet';
                }
                await this.transactionModel.create([{
                    userId: id, type: 'ai-credit', amount,
                    method: 'femo-wallet', referenceId: toolName,
                    description: `AI Usage: ${toolName}`,
                    metadata: { category: 'ai-credit', toolName, source }, status: 'completed',
                }], { session });
            });
            return source;
        } finally {
            await session.endSession();
        }
    }

    async refundAICredits(userId: string, amount: number, toolName: string, reason: string, source: 'daily-free' | 'wallet' = 'wallet'): Promise<void> {
        if (!Types.ObjectId.isValid(userId) || !Number.isFinite(amount) || amount <= 0) {
            throw new BadRequestException('Invalid AI credit refund');
        }
        const session = await this.connection.startSession();
        try {
            await session.withTransaction(async () => {
                const id = new Types.ObjectId(userId);
                const restoredFree = source === 'daily-free' ? await this.walletModel.findOneAndUpdate(
                    { userId: id, dailyFreeAICreditsDate: this.utcDayKey() },
                    { $inc: { dailyFreeAICredits: amount } },
                    { new: true, session },
                ) : null;
                if (!restoredFree) {
                    await this.walletModel.findOneAndUpdate(
                        { userId: id },
                        { $inc: { availableBalance: amount } },
                        { new: true, upsert: true, setDefaultsOnInsert: true, session },
                    );
                }
                await this.transactionModel.create([{
                    userId: new Types.ObjectId(userId),
                    type: 'refund',
                    amount,
                    method: 'femo-wallet',
                    referenceId: `ai-refund:${new Types.ObjectId().toString()}`,
                    description: `AI credit refund: ${toolName}`,
                    metadata: { category: 'ai-credit-refund', toolName, reason, source },
                    status: 'completed',
                }], { session });
            });
        } finally {
            await session.endSession();
        }
    }

    async creditVerifiedStripeDeposit(userId: string, amount: number, stripeEventId: string, sessionId: string): Promise<void> {
        if (!Types.ObjectId.isValid(userId) || !Number.isFinite(amount) || amount <= 0 || amount > 5000 || !stripeEventId || !sessionId) {
            throw new BadRequestException('Invalid verified payment details');
        }
        const session = await this.connection.startSession();
        try {
            await session.withTransaction(async () => {
                const existing = await this.transactionModel.findOne({ externalTransactionId: stripeEventId }).session(session);
                if (existing) return;
                await this.walletModel.findOneAndUpdate(
                    { userId: new Types.ObjectId(userId) },
                    { $inc: { availableBalance: amount } },
                    { new: true, upsert: true, setDefaultsOnInsert: true, session },
                );
                await this.transactionModel.create([{
                    userId: new Types.ObjectId(userId),
                    type: 'deposit',
                    amount,
                    method: 'stripe',
                    externalTransactionId: stripeEventId,
                    referenceId: `stripe:${sessionId}`,
                    description: 'Verified Stripe wallet deposit',
                    status: 'completed',
                    metadata: { stripeEventId, stripeSessionId: sessionId, provider: 'stripe' },
                }], { session });
            });
        } finally {
            await session.endSession();
        }
    }

    async requestWithdrawal(userId: string, amount: number, method: PaymentMethod, details: any): Promise<Transaction> {
        if (!Types.ObjectId.isValid(userId) || !Number.isFinite(amount) || amount <= 0 || amount > 5000) {
            throw new BadRequestException('Withdrawal amount must be between 0 and 5000 USD');
        }
        if (method !== 'bank-transfer') {
            throw new BadRequestException('This payout method is not enabled until its provider integration is verified');
        }
        const accountName = String(details?.accountName || '').trim();
        const accountNumber = String(details?.accountNumber || '').trim();
        const bankName = String(details?.bankName || '').trim();
        if (accountName.length < 2 || accountNumber.length < 4 || bankName.length < 2) {
            throw new BadRequestException('Bank name, account name and account number are required');
        }
        const session = await this.connection.startSession();
        let transaction: Transaction | null = null;
        try {
            await session.withTransaction(async () => {
                const id = new Types.ObjectId(userId);
                const wallet = await this.walletModel.findOneAndUpdate(
                    { userId: id, availableBalance: { $gte: amount }, withdrawableBalance: { $gte: amount } },
                    { $inc: { availableBalance: -amount, withdrawableBalance: -amount, pendingBalance: amount } },
                    { new: true, session },
                );
                if (!wallet) throw new BadRequestException('Insufficient withdrawable wallet balance');
                const [created] = await this.transactionModel.create([{
                    userId: id,
                    type: 'withdraw',
                    amount,
                    method: 'bank-transfer',
                    description: 'Withdrawal request awaiting admin review',
                    metadata: { payoutDetails: { bankName, accountName, accountNumber, branch: String(details?.branch || '').trim(), swiftCode: String(details?.swiftCode || '').trim(), country: String(details?.country || '').trim() } },
                    status: 'pending',
                }], { session });
                transaction = created;
            });
            if (!transaction) throw new BadRequestException('Withdrawal request could not be recorded');
            return transaction;
        } finally {
            await session.endSession();
        }
    }

    async transferByFemoId(senderId: string, recipientFemoId: number, amount: number, note?: string): Promise<any> {
        if (!Types.ObjectId.isValid(senderId)) throw new BadRequestException('Invalid sender session');
        const normalizedFemoId = Number(String(recipientFemoId).trim());
        if (!Number.isSafeInteger(normalizedFemoId) || normalizedFemoId < 1000000) throw new BadRequestException('Enter a valid Femo ID');
        if (!Number.isFinite(amount) || amount <= 0 || amount > 5000 || Math.round(amount * 100) !== amount * 100) throw new BadRequestException('Transfer amount must be between 0 and 5000 with up to 2 decimals');
        const senderObjectId = new Types.ObjectId(senderId);
        const recipient = await this.userModel.findOne({ femoId: normalizedFemoId, status: 'active' }).select('_id femoId username profile.firstName profile.lastName').lean();
        if (!recipient) throw new NotFoundException('No active user was found for Femo ID ' + normalizedFemoId);
        if (String(recipient._id) === senderId) throw new BadRequestException('You cannot transfer money to your own account');
        const session = await this.connection.startSession();
        let senderTx: any = null;
        let recipientTx: any = null;
        try {
            await session.withTransaction(async () => {
                const senderWallet = await this.walletModel.findOneAndUpdate(
                    { userId: senderObjectId, status: 'active', availableBalance: { $gte: amount } },
                    { $inc: { availableBalance: -amount, pendingBalance: amount } },
                    { new: true, session },
                );
                if (!senderWallet) throw new BadRequestException('Insufficient available Wallet balance or wallet unavailable');
                const transferRef = 'femo-transfer:' + new Types.ObjectId().toString();
                const sender = await this.userModel.findById(senderObjectId).select('femoId').session(session).lean();
                const docs = await this.transactionModel.create([
                    { userId: senderObjectId, type: 'transfer', amount, method: 'femo-wallet', referenceId: transferRef, description: 'Transfer pending recipient acceptance · Femo ID ' + normalizedFemoId, metadata: { direction: 'sent', recipientFemoId: normalizedFemoId, recipientUserId: String(recipient._id), note: String(note || '').trim().slice(0, 200), acceptanceRequired: true }, status: 'pending' },
                    { userId: recipient._id, type: 'transfer', amount, method: 'femo-wallet', referenceId: transferRef, description: 'Incoming transfer awaiting your acceptance', metadata: { direction: 'received', senderUserId: senderId, senderFemoId: sender?.femoId, senderName: 'Femo Space user', note: String(note || '').trim().slice(0, 200), acceptanceRequired: true }, status: 'pending' },
                ] as any, { session, ordered: true }) as Transaction[];
                senderTx = docs[0]; recipientTx = docs[1];
            });
        } finally { await session.endSession(); }
        try {
            await this.notificationsService.createNotification({ userId: String(recipient._id), type: 'wallet_transaction', category: 'monetization', title: 'Incoming money transfer', message: 'You have an incoming transfer of ' + amount.toFixed(2) + ' USD. Open Payment to accept or decline it.', entityType: 'wallet-transaction', entityId: String(recipientTx._id), priority: 'high' });
        } catch (e) { console.error('Transfer notification failed', e); }
        return { success: true, status: 'pending', referenceId: senderTx?.referenceId, amount, currency: 'USD', recipient: { femoId: recipient.femoId, username: recipient.username, name: [recipient.profile?.firstName, recipient.profile?.lastName].filter(Boolean).join(' ') }, transaction: senderTx, message: 'Transfer reserved in Pending Balance and is waiting for recipient acceptance.' };
    }

    async respondToTransfer(userId: string, referenceId: string, accept: boolean): Promise<any> {
        if (!Types.ObjectId.isValid(userId) || !referenceId || !referenceId.startsWith('femo-transfer:')) throw new BadRequestException('Invalid transfer reference');
        const session = await this.connection.startSession();
        let amount = 0; let senderId = ''; let senderTx: any = null; let recipientTx: any = null;
        try {
            await session.withTransaction(async () => {
                const uid = new Types.ObjectId(userId);
                recipientTx = await this.transactionModel.findOne({ userId: uid, type: 'transfer', referenceId, status: 'pending', 'metadata.direction': 'received' }).session(session);
                if (!recipientTx) throw new NotFoundException('Pending incoming transfer not found');
                amount = Number(recipientTx.amount);
                senderId = String(recipientTx.metadata?.senderUserId || '');
                if (!Types.ObjectId.isValid(senderId)) throw new BadRequestException('Transfer sender record is invalid');
                senderTx = await this.transactionModel.findOne({ userId: new Types.ObjectId(senderId), type: 'transfer', referenceId, status: 'pending', 'metadata.direction': 'sent' }).session(session);
                if (!senderTx) throw new BadRequestException('Matching sender transfer was not found');
                const senderWallet = await this.walletModel.findOneAndUpdate(
                    { userId: new Types.ObjectId(senderId), pendingBalance: { $gte: amount } },
                    accept ? { $inc: { pendingBalance: -amount, totalSpent: amount } } : { $inc: { pendingBalance: -amount, availableBalance: amount } },
                    { new: true, session },
                );
                if (!senderWallet) throw new BadRequestException('Sender Pending Balance is unavailable; transfer cannot be settled');
                if (accept) {
                    await this.walletModel.findOneAndUpdate({ userId: uid }, { $inc: { availableBalance: amount, totalEarned: amount } }, { new: true, upsert: true, setDefaultsOnInsert: true, session });
                }
                const newStatus = accept ? 'completed' : 'cancelled';
                await this.transactionModel.updateMany({ userId: { $in: [uid, new Types.ObjectId(senderId)] }, type: 'transfer', referenceId, status: 'pending' }, { $set: { status: newStatus, description: accept ? 'Transfer accepted and settled' : 'Transfer declined; sender funds returned', 'metadata.acceptedAt': accept ? new Date() : null, 'metadata.declinedAt': accept ? null : new Date() } }, { session });
            });
        } finally { await session.endSession(); }
        for (const [uid, title, message] of [
            [senderId, accept ? 'Transfer accepted' : 'Transfer declined', accept ? 'Your transfer of ' + amount.toFixed(2) + ' USD was accepted and completed.' : 'Your transfer of ' + amount.toFixed(2) + ' USD was declined. Funds were returned to your available balance.'],
            [userId, accept ? 'Money received' : 'Transfer declined', accept ? 'The transfer of ' + amount.toFixed(2) + ' USD has been added to your Wallet.' : 'You declined the incoming transfer.'],
        ] as any[]) {
            try { await this.notificationsService.createNotification({ userId: uid, type: 'wallet_transaction', category: 'monetization', title, message, entityType: 'wallet-transaction', entityId: String(recipientTx._id), priority: 'medium' }); } catch (e) { console.error('Transfer response notification failed', e); }
        }
        return { success: true, status: accept ? 'completed' : 'cancelled', amount, referenceId };
    }

    async chargeAdvertisingBudget(userId: string, amount: number, campaignId: string): Promise<Transaction> {
        if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(campaignId) || !Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Invalid advertising payment');
        const session = await this.connection.startSession();
        let tx: Transaction | null = null;
        try {
            await session.withTransaction(async () => {
                const uid = new Types.ObjectId(userId);
                const wallet = await this.walletModel.findOneAndUpdate({ userId: uid, status: 'active', availableBalance: { $gte: amount } }, { $inc: { availableBalance: -amount, totalSpent: amount } }, { new: true, session });
                if (!wallet) throw new BadRequestException('Insufficient wallet balance for advertising budget');
                const existing = await this.transactionModel.findOne({ referenceId: 'ad-campaign:' + campaignId, type: 'advertising' }).session(session);
                if (existing) throw new BadRequestException('This campaign has already been paid');
                const [created] = await this.transactionModel.create([{ userId: uid, type: 'advertising', amount, method: 'femo-wallet', referenceId: 'ad-campaign:' + campaignId, description: 'Advertising campaign budget payment', metadata: { campaignId, paymentStatus: 'paid', reservedBudget: amount }, status: 'completed' }] as any, { session }) as Transaction[];
                tx = created;
            });
        } finally { await session.endSession(); }
        if (!tx) throw new BadRequestException('Advertising payment could not be recorded');
        return tx;
    }

    async refundAdvertisingBudget(userId: string, campaignId: string, amount: number): Promise<void> {
        if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(campaignId) || !Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Invalid advertising refund');
        const session = await this.connection.startSession();
        try {
            await session.withTransaction(async () => {
                const original = await this.transactionModel.findOne({ userId: new Types.ObjectId(userId), type: 'advertising', referenceId: 'ad-campaign:' + campaignId }).session(session);
                if (!original) throw new NotFoundException('Original advertising payment not found');
                const alreadyRefunded = await this.transactionModel.findOne({ userId: new Types.ObjectId(userId), type: 'refund', referenceId: 'ad-refund:' + campaignId }).session(session);
                if (alreadyRefunded) return;
                if (amount > original.amount) throw new BadRequestException('Refund exceeds the original advertising payment');
                await this.walletModel.findOneAndUpdate({ userId: new Types.ObjectId(userId) }, { $inc: { availableBalance: amount, totalSpent: -amount } }, { new: true, session });
                await this.transactionModel.create([{ userId: new Types.ObjectId(userId), type: 'refund', amount, method: 'femo-wallet', referenceId: 'ad-refund:' + campaignId, description: 'Advertising campaign payment refund', metadata: { campaignId, originalReferenceId: original.referenceId, reason: 'Campaign rejected' }, status: 'completed' }], { session });
            });
        } finally { await session.endSession(); }
    }

    async getTransactions(userId: string): Promise<any[]> {
        const id = Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;
        const [walletRows, vipRows] = await Promise.all([
            this.transactionModel.find({ userId: id }).sort({ createdAt: -1 }).lean().exec(),
            this.vipPurchaseModel.find({ userId: id }).sort({ createdAt: -1 }).lean().exec(),
        ]);
        const vipTransactions = vipRows.map((purchase: any) => ({
            _id: purchase._id,
            userId: purchase.userId,
            type: 'vip',
            amount: Number(purchase.amount || 0),
            currency: 'USD',
            status: purchase.status === 'completed' ? 'completed' : purchase.status === 'failed' ? 'failed' : purchase.status === 'refunded' ? 'refunded' : 'pending',
            method: purchase.paymentMethod,
            externalTransactionId: undefined,
            referenceId: purchase.transactionId || 'vip-purchase:' + String(purchase._id),
            description: 'VIP subscription payment · ' + Number(purchase.durationMonths || 1) + ' month(s)',
            metadata: {
                vipPurchaseId: String(purchase._id),
                accountIds: purchase.accountIds || ['profile'],
                isIntroOffer: Boolean(purchase.isIntroOffer),
                proofUrl: purchase.proofUrl,
                paymentUrl: purchase.paymentUrl || purchase.proofUrl,
                proofFileUrl: purchase.proofFileUrl,
                reviewReason: purchase.reviewReason,
                approvedAt: purchase.approvedAt,
                rejectedAt: purchase.rejectedAt,
                expiresAt: purchase.expiresAt,
                reviewedByName: purchase.reviewedByName,
                reviewedByPosition: purchase.reviewedByPosition,
                reviewedByRole: purchase.reviewedByRole,
            },
            createdAt: purchase.createdAt,
            updatedAt: purchase.updatedAt,
        }));
        return [...walletRows, ...vipTransactions].sort((a: any, b: any) =>
            new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
        );
    }

    async getWalletStats(userId: string): Promise<WalletAccount> {
        await this.refreshDailyFreeAICredits(userId);
        return await this.getOrCreateWallet(userId);
    }
}
