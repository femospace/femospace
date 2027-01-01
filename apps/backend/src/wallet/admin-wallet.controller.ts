import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { WalletAccount } from './schemas/wallet.schema';
import { Transaction } from './schemas/transaction.schema';
import { AdminStaff } from '../admin/schemas/admin-staff.schema';
import { User } from '../users/schemas/user.schema';
import { VipPurchase } from '../users/schemas/vip-purchase.schema';
import { NotificationsService } from '../notifications/notifications.service';

@Controller('wallet/admin')
@UseGuards(JwtAuthGuard)
export class AdminWalletController {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(WalletAccount.name) private readonly wallets: Model<WalletAccount>,
    @InjectModel(Transaction.name) private readonly transactions: Model<Transaction>,
    @InjectModel(AdminStaff.name) private readonly staff: Model<AdminStaff>,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(VipPurchase.name) private readonly vipPurchases: Model<VipPurchase>,
    private readonly notificationsService: NotificationsService,
  ) {}

  private async assertAdmin(req: any) {
    const claims = req.user || {};

    // Admin login issues a dedicated JWT. The Super Admin uses a stable
    // non-ObjectId subject, while employees use their admin_staff ObjectId.
    if (claims.adminRole === 'SUPER_ADMIN' && claims.sub === 'femospace-super-admin') {
      return {
        _id: 'femospace-super-admin',
        firstName: claims.firstName || 'FemoSpace',
        lastName: claims.lastName || 'Super Admin',
        role: 'SUPER_ADMIN',
      } as any;
    }

    const staffId = claims.adminId || claims.sub;
    if (!staffId || !Types.ObjectId.isValid(String(staffId))) {
      throw new ForbiddenException('Admin access required');
    }

    const staff = await this.staff.findOne({
      _id: new Types.ObjectId(String(staffId)),
      status: 'ACTIVE',
    }).select('firstName lastName role department serviceNumber').lean();

    if (!staff) throw new ForbiddenException('Admin access required');

    const role = String(staff.role || claims.adminRole || '').toUpperCase();
    const department = String(staff.department || claims.department || '').trim().toLowerCase();
    const leadershipRoles = ['MANAGER', 'MANAGER_1', 'MANAGER_2', 'CEO', 'ADMIN'];
    const hasPaymentsAccess =
      leadershipRoles.includes(role) ||
      role === 'A_PLUS_ACCOUNTANT' ||
      department === 'finance & accounting' ||
      department === 'finance and accounting';

    if (!hasPaymentsAccess) throw new ForbiddenException('Admin access required');
    return staff;
  }

  @Get('overview')
  async overview(@Req() req: any) {
    await this.assertAdmin(req);
    // Keep the overview available when one optional aggregate/populate query fails.
    // Each panel has an independent read so a single malformed legacy record does
    // not turn the entire Payments & Wallet page into an Internal Server Error.
    const results = await Promise.allSettled([
      this.wallets.countDocuments().exec(),
      this.transactions.countDocuments().exec(),
      this.transactions.aggregate([
        { $match: { status: 'completed' } },
        { $group: { _id: { currency: { $ifNull: ['$currency', 'USD'] }, type: '$type' }, amount: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]).exec(),
      this.transactions.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).exec(),
      this.transactions.find().sort({ createdAt: -1 }).limit(20).lean().exec(),
    ]);
    const [walletCount, transactionCount, totals, statuses, recent] = results.map((result, index) =>
      result.status === 'fulfilled' ? result.value : (index < 2 ? 0 : []),
    );
    const recentRows: any[] = Array.isArray(recent) ? recent : [];
    const recentIds = recentRows.map((tx: any) => tx.userId).filter((id: any) => Types.ObjectId.isValid(String(id)));
    const recentUsers = recentIds.length ? await this.users.find({ _id: { $in: recentIds } }).select('username femoId femoMail email profile.firstName profile.lastName profile.avatarUrl').lean() : [];
    const usersById = new Map(recentUsers.map((user: any) => [String(user._id), user]));
    const recentWithUsers = recentRows.map((tx: any) => ({ ...tx, userId: usersById.get(String(tx.userId)) || tx.userId }));
    const warnings = results.flatMap((result, index) =>
      result.status === 'rejected' ? [{ section: ['walletCount', 'transactionCount', 'totals', 'statuses', 'recent'][index], message: 'Some overview data could not be loaded.' }] : [],
    );
    return { success: true, data: { walletCount, transactionCount, totals, statuses, recent: recentWithUsers, warnings } };
  }

  @Get('transactions')
  async listTransactions(@Req() req: any, @Query('status') status = 'all', @Query('type') type = 'all', @Query('q') q = '', @Query('page') page = '1', @Query('limit') limit = '25') {
    await this.assertAdmin(req);
    const p = Math.max(1, Number(page) || 1);
    const take = Math.min(100, Math.max(1, Number(limit) || 25));
    const filter: any = {};
    if (status !== 'all') filter.status = status;
    if (type !== 'all') filter.type = type;
    const search = q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const users = search ? await this.users.find({ $or: [{ username: new RegExp(search, 'i') }, { email: new RegExp(search, 'i') }, { femoMail: new RegExp(search, 'i') }] }).select('_id').limit(100).lean() : [];
    if (search) {
      const clauses: any[] = [{ referenceId: new RegExp(search, 'i') }, { description: new RegExp(search, 'i') }];
      if (users.length) clauses.push({ userId: { $in: users.map(u => u._id) } });
      if (Types.ObjectId.isValid(search)) clauses.push({ _id: new Types.ObjectId(search) });
      filter.$or = clauses;
    }
    // Avoid Mongoose populate here: production has legacy Transaction model
    // registrations whose runtime schema may not expose userId for populate.
    // Resolve user profiles explicitly so transaction history remains readable.
    const walletFilter = { ...filter };
    if (type === 'vip') delete walletFilter.type;
    const includeWallet = type !== 'vip';
    const includeVip = type === 'all' || type === 'vip';
    const vipFilter: any = {};
    if (status !== 'all') vipFilter.status = status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : status;
    if (search) {
      const clauses: any[] = [{ transactionId: new RegExp(search, 'i') }];
      if (Types.ObjectId.isValid(search)) clauses.push({ _id: new Types.ObjectId(search) });
      if (filter.$or) {
        const vipUserIds = users.length ? users.map((u: any) => u._id) : [];
        if (vipUserIds.length) clauses.push({ userId: { $in: vipUserIds } });
      }
      vipFilter.$or = clauses;
    }
    const [walletItems, vipItems] = await Promise.all([
      includeWallet ? this.transactions.find(walletFilter).sort({ createdAt: -1 }).lean().exec() : Promise.resolve([]),
      includeVip ? this.vipPurchases.find(vipFilter).sort({ createdAt: -1 }).lean().exec() : Promise.resolve([]),
    ]);
    const combined = [
      ...walletItems.map((tx: any) => ({ ...tx, recordSource: 'wallet' })),
      ...vipItems.map((purchase: any) => ({
        ...purchase,
        type: 'vip',
        status: purchase.status === 'completed' ? 'completed' : purchase.status === 'failed' ? 'failed' : 'pending',
        method: purchase.paymentMethod,
        referenceId: purchase.transactionId || String(purchase._id),
        description: 'VIP subscription payment · ' + Number(purchase.durationMonths || 1) + ' month(s)',
        metadata: { proofUrl: purchase.proofUrl, paymentUrl: purchase.paymentUrl || purchase.proofUrl, proofFileUrl: purchase.proofFileUrl, isIntroOffer: purchase.isIntroOffer, accountIds: purchase.accountIds, reviewReason: purchase.reviewReason },
        recordSource: 'vip',
      })),
    ].filter((tx: any) => {
      if (status !== 'all' && tx.status !== status) return false;
      if (type !== 'all' && tx.type !== type) return false;
      if (search) {
        const haystack = [tx.referenceId, tx.transactionId, tx.description, tx._id].map((v: any) => String(v || '')).join(' ').toLowerCase();
        const userMatch = users.some((u: any) => String(u._id) === String(tx.userId));
        if (!haystack.includes(search.toLowerCase()) && !userMatch) return false;
      }
      return true;
    }).sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    const total = combined.length;
    const items = combined.slice((p - 1) * take, p * take);
    const userIds = items.map((tx: any) => tx.userId).filter((id: any) => Types.ObjectId.isValid(String(id)));
    const relatedUsers = userIds.length ? await this.users.find({ _id: { $in: userIds } }).select('username femoId femoMail email profile.firstName profile.lastName profile.avatarUrl').lean().exec() : [];
    const usersById = new Map(relatedUsers.map((user: any) => [String(user._id), user]));
    const populatedItems = items.map((tx: any) => ({ ...tx, userId: usersById.get(String(tx.userId)) || tx.userId }));
    return { success: true, data: populatedItems, pagination: { page: p, limit: take, total, pages: Math.ceil(total / take) } };
  }

  @Get('wallets')
  async listWallets(@Req() req: any, @Query('q') q = '', @Query('page') page = '1') {
    await this.assertAdmin(req);
    const p = Math.max(1, Number(page) || 1);
    const take = 25;
    const userFilter: any = {};
    if (q.trim()) { const meta = String.fromCharCode(46,43,42,63,94,36,123,125,40,41,124,91,93,92); const search = q.trim().split('').map(char => meta.includes(char) ? String.fromCharCode(92) + char : char).join(''); userFilter.$or = [{ username: new RegExp(search, 'i') }, { email: new RegExp(search, 'i') }, { femoMail: new RegExp(search, 'i') }, { femoId: Number(q) || -1 }]; }
    const matching = q.trim() ? await this.users.find(userFilter).select('_id').limit(250).lean() : null;
    const filter = matching ? { userId: { $in: matching.map(u => u._id) } } : {};
    const [walletItems, total] = await Promise.all([
      this.wallets.find(filter).sort({ updatedAt: -1 }).skip((p - 1) * take).limit(take).lean().exec(),
      this.wallets.countDocuments(filter).exec(),
    ]);
    // Resolve owners explicitly instead of relying on Mongoose populate. This
    // also handles legacy wallet records whose userId was stored as a string.
    const ownerIds = walletItems.map((wallet: any) => wallet.userId).filter(Boolean);
    const ownerObjectIds = ownerIds.filter((id: any) => Types.ObjectId.isValid(String(id))).map((id: any) => new Types.ObjectId(String(id)));
    const relatedUsers = ownerObjectIds.length
      ? await this.users.find({ _id: { $in: ownerObjectIds } }).select('username femoId femoMail email profile.firstName profile.lastName profile.avatarUrl').lean().exec()
      : [];
    const usersById = new Map(relatedUsers.map((user: any) => [String(user._id), user]));
    const items = walletItems.map((wallet: any) => ({
      ...wallet,
      userId: usersById.get(String(wallet.userId)) || wallet.userId,
      availableBalance: Number(wallet.availableBalance ?? wallet.cashBalance ?? 0),
      withdrawableBalance: Number(wallet.withdrawableBalance ?? wallet.cashBalance ?? 0),
      pendingBalance: Number(wallet.pendingBalance || 0),
      escrowBalance: Number(wallet.escrowBalance || 0),
      currency: wallet.currency || 'USD',
    }));
    return { success: true, data: items, pagination: { page: p, limit: take, total, pages: Math.ceil(total / take) } };
  }

  @Get('transactions/:id')
  async transactionDetails(@Req() req: any, @Param('id') id: string) {
    await this.assertAdmin(req);
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid transaction id');
    let tx: any = await this.transactions.findById(id).lean().exec();
    let recordSource = 'wallet';
    if (!tx) {
      const vip: any = await this.vipPurchases.findById(id).lean().exec();
      if (!vip) throw new BadRequestException('Transaction not found');
      recordSource = 'vip';
      const reviewedAt = vip.approvedAt || vip.rejectedAt || null;
      tx = {
        ...vip, type: 'vip', status: vip.status === 'completed' ? 'completed' : vip.status === 'failed' || vip.status === 'refunded' ? 'failed' : 'pending',
        method: vip.paymentMethod, referenceId: vip.transactionId || String(vip._id),
        description: 'VIP subscription payment · ' + Number(vip.durationMonths || 1) + ' month(s)',
        review: { decision: vip.status === 'completed' ? 'approve' : vip.status === 'failed' ? 'reject' : undefined, reviewedById: vip.reviewedById, reviewedByName: vip.reviewedByName, reviewedAt, reason: vip.reviewReason || '' },
        metadata: { proofUrl: vip.proofUrl, paymentUrl: vip.paymentUrl || vip.proofUrl, proofFileUrl: vip.proofFileUrl, isIntroOffer: vip.isIntroOffer, accountIds: vip.accountIds, durationMonths: vip.durationMonths, expiresAt: vip.expiresAt, reviewReason: vip.reviewReason, reviewedByPosition: vip.reviewedByPosition, reviewedByRole: vip.reviewedByRole },
      };
    }
    const user: any = await this.users.findById(tx.userId).select('username femoId femoMail email profile.firstName profile.lastName profile.avatarUrl createdAt').lean();
    const review = tx.review || tx.metadata?.review || { reviewedById: tx.metadata?.reviewedById, reviewedByName: tx.metadata?.reviewedByName, reviewedAt: tx.metadata?.reviewedAt, decision: tx.metadata?.adminAdjustment ? 'admin adjustment' : tx.metadata?.adminTransfer ? 'admin transfer' : undefined, reason: tx.metadata?.reason };
    let admin: any = null;
    if (review.reviewedById && Types.ObjectId.isValid(String(review.reviewedById))) admin = await this.staff.findById(review.reviewedById).select('firstName lastName role department serviceNumber').lean();
    const timeline: any[] = [{ event: 'submitted', at: tx.createdAt, by: user ? [user.profile?.firstName,user.profile?.lastName].filter(Boolean).join(' ') || user.username : 'User' }];
    if (review.reviewedAt) timeline.push({ event: review.decision || tx.status, at: review.reviewedAt, by: review.reviewedByName || (admin ? [admin.firstName,admin.lastName].filter(Boolean).join(' ') : 'Admin'), reason: review.reason || '' });
    if (tx.metadata?.reviewCancellation?.cancelledAt) timeline.push({ event: 'review cancelled', at: tx.metadata.reviewCancellation.cancelledAt, by: tx.metadata.reviewCancellation.cancelledByName || 'Admin', reason: tx.metadata.reviewCancellation.reason || '' });
    timeline.sort((a,b) => new Date(a.at || 0).getTime() - new Date(b.at || 0).getTime());
    return { success: true, data: { ...tx, recordSource, user, admin, review, timeline } };
  }
  @Post('transactions/:id/undo-review')
  async undoTransactionReview(@Req() req: any, @Param('id') id: string, @Body() body: { reason: string }) {
    const admin = await this.assertAdmin(req);
    if (!Types.ObjectId.isValid(id) || !body?.reason?.trim()) throw new BadRequestException('A valid transaction and cancellation reason are required');
    const adminName = [admin?.firstName, admin?.lastName].filter(Boolean).join(' ') || 'Admin';
    const session = await this.connection.startSession(); let result: any;
    try {
      await session.withTransaction(async () => {
        const tx: any = await this.transactions.findOne({ _id: id, status: { $in: ['completed','failed'] } }).session(session).lean();
        if (!tx || !tx.metadata?.review?.decision) throw new BadRequestException('Only reviewed transactions can be cancelled');
        if (tx.type === 'withdraw' && tx.status === 'completed') throw new BadRequestException('This withdrawal was already marked paid. Verify the external payment before changing its status.');
        const ownerId = Types.ObjectId.isValid(String(tx.userId)) ? new Types.ObjectId(String(tx.userId)) : tx.userId;
        if (tx.type === 'deposit' && tx.status === 'completed') {
          const reversed = await this.wallets.updateOne({ userId: ownerId, availableBalance: { $gte: Number(tx.amount) }, withdrawableBalance: { $gte: Number(tx.amount) } }, { $inc: { availableBalance: -Number(tx.amount), withdrawableBalance: -Number(tx.amount) } }, { session });
          if (!reversed.modifiedCount) throw new BadRequestException('The credited amount is no longer fully available; approval cannot safely be reversed.');
        } else if (tx.type === 'withdraw' && tx.status === 'failed') {
          const reserved = await this.wallets.updateOne({ userId: ownerId, availableBalance: { $gte: Number(tx.amount) }, withdrawableBalance: { $gte: Number(tx.amount) } }, { $inc: { availableBalance: -Number(tx.amount), withdrawableBalance: -Number(tx.amount), pendingBalance: Number(tx.amount) } }, { session });
          if (!reserved.modifiedCount) throw new BadRequestException('Returned withdrawal funds are no longer available; rejection cannot safely be reversed.');
        }
        result = await this.transactions.findOneAndUpdate({ _id: id, status: tx.status }, { $set: { status: 'pending', metadata: { ...(tx.metadata || {}), review: null, reviewCancellation: { reason: body.reason.trim().slice(0,500), cancelledById: String(admin?._id), cancelledByName: adminName, cancelledAt: new Date(), previousStatus: tx.status } } } }, { new: true, session });
        if (!result) throw new BadRequestException('Transaction review state changed; refresh and try again');
      });
      try { await this.notificationsService.createNotification({ userId: String(result.userId), type: 'wallet_transaction_review_cancelled', category: 'monetization', title: 'Wallet transaction review cancelled', message: 'Admin cancelled the previous review. The transaction is pending review again. Reason: ' + body.reason.trim(), entityType: 'wallet-transaction', entityId: String(result._id), priority: 'high' }); } catch (e) { console.error('Review cancellation notification failed', e); }
      return { success: true, data: result };
    } finally { await session.endSession(); }
  }

  @Post('transfer')
  async transferToFemoId(@Req() req: any, @Body() body: { femoId: string | number; amount: number; reason: string }) {
    const admin = await this.assertAdmin(req); const femoId = String(body?.femoId ?? '').trim(); const amount = Number(body?.amount); const reason = String(body?.reason ?? '').trim();
    if (!/^\\d+$/.test(femoId) || !Number.isFinite(amount) || amount <= 0 || amount > 1000000 || !reason) throw new BadRequestException('A numeric Femo ID, valid amount and reason are required');
    const user: any = await this.users.findOne({ femoId: Number(femoId) }).select('_id username femoId').lean();
    if (!user) throw new BadRequestException('No user was found with that Femo ID');
    const adminName = [admin?.firstName, admin?.lastName].filter(Boolean).join(' ') || 'Admin'; const session = await this.connection.startSession(); let result: any;
    try { await session.withTransaction(async () => {
      const ownerId = new Types.ObjectId(String(user._id));
      const wallet = await this.wallets.findOneAndUpdate({ userId: ownerId }, { $inc: { availableBalance: amount, withdrawableBalance: amount }, $setOnInsert: { currency: 'USD' } }, { new: true, upsert: true, setDefaultsOnInsert: true, session, runValidators: true });
      if (!wallet) throw new BadRequestException('Could not credit the user wallet');
      const [transaction] = await this.transactions.create([{ userId: ownerId, type: 'transfer', amount, currency: wallet.currency || 'USD', method: 'femo-wallet', status: 'completed', referenceId: 'ADMIN-' + Date.now(), description: 'Admin Femo ID transfer: ' + reason, metadata: { adminTransfer: true, reason, recipientFemoId: user.femoId, recipientUsername: user.username, reviewedById: String(admin?._id), reviewedByName: adminName, reviewedAt: new Date() } }], { session });
      result = { wallet, transaction };
    });
      try { await this.notificationsService.createNotification({ userId: String(user._id), type: 'wallet_admin_transfer', category: 'monetization', title: 'Money added to your FemoSpace Wallet', message: amount.toFixed(2) + ' ' + (result.wallet.currency || 'USD') + ' has been credited by Admin. Reason: ' + reason, entityType: 'wallet-transaction', entityId: String(result.transaction._id), priority: 'high' }); } catch (e) { console.error('Admin wallet transfer notification failed', e); }
      return { success: true, data: result };
    } finally { await session.endSession(); }
  }
  @Post('transactions/:id/review')
  async reviewTransaction(@Req() req: any, @Param('id') id: string, @Body() body: { decision: 'approve'|'reject'; reason?: string }) {
    const admin = await this.assertAdmin(req);
    if (!Types.ObjectId.isValid(id) || !['approve','reject'].includes(body.decision)) throw new BadRequestException('Invalid review request');
    const adminName = [admin?.profile?.firstName || admin?.firstName, admin?.profile?.lastName || admin?.lastName].filter(Boolean).join(' ') || admin?.username || 'Admin';
    const session = await this.connection.startSession();
    let result: any;
    try {
      await session.withTransaction(async () => {
        const transaction = await this.transactions.findOneAndUpdate(
          { _id: id, status: 'pending' },
          { $set: { status: 'on-hold' } },
          { new: true, session },
        );
        if (!transaction) throw new BadRequestException('Transaction is no longer pending or is already being reviewed');
        if (body.decision === 'approve' && transaction.type === 'deposit') {
          // Credit the exact wallet belonging to the transaction owner. Return and
          // validate the persisted document so an approval cannot silently succeed
          // while the user's wallet remains unchanged.
          const ownerId = Types.ObjectId.isValid(String(transaction.userId))
            ? new Types.ObjectId(String(transaction.userId))
            : transaction.userId;
          const creditedWallet = await this.wallets.findOneAndUpdate(
            { userId: ownerId },
            {
              $inc: {
                availableBalance: Number(transaction.amount),
                withdrawableBalance: Number(transaction.amount),
              },
              $setOnInsert: { userId: ownerId, currency: (transaction as any).currency || 'USD' },
            },
            { upsert: true, new: true, setDefaultsOnInsert: true, session, runValidators: true },
          );
          if (!creditedWallet ||
              Number(creditedWallet.availableBalance) < Number(transaction.amount) ||
              Number(creditedWallet.withdrawableBalance) < Number(transaction.amount)) {
            throw new BadRequestException('Wallet balance could not be credited; approval was cancelled');
          }
        } else if (transaction.type === 'withdraw') {
          if (body.decision === 'approve') {
            const finalized = await this.wallets.updateOne(
              { userId: transaction.userId, pendingBalance: { $gte: transaction.amount } },
              { $inc: { pendingBalance: -transaction.amount } },
              { session },
            );
            if (!finalized.modifiedCount) throw new BadRequestException('Reserved withdrawal balance could not be finalized');
          } else {
            const released = await this.wallets.updateOne(
              { userId: transaction.userId, pendingBalance: { $gte: transaction.amount } },
              { $inc: { pendingBalance: -transaction.amount, availableBalance: transaction.amount, withdrawableBalance: transaction.amount } },
              { session },
            );
            if (!released.modifiedCount) throw new BadRequestException('Reserved withdrawal balance could not be returned');
          }
        } else if (body.decision === 'approve' && !['deposit', 'withdraw'].includes(transaction.type)) {
          throw new BadRequestException('This transaction type cannot be approved through wallet review');
        }
        result = await this.transactions.findOneAndUpdate(
          { _id: id, status: 'on-hold' },
          { $set: {
            status: body.decision === 'approve' ? 'completed' : 'failed',
            metadata: { ...(transaction.metadata || {}), review: { decision: body.decision, reason: body.reason || '', reviewedById: String((admin as any)._id), reviewedByName: adminName, reviewedAt: new Date() } },
          } },
          { new: true, session },
        );
        if (!result) throw new BadRequestException('Transaction review state changed unexpectedly');
      });

      // Notify the wallet owner only after the financial transaction commits.
      // A notification failure must not undo or misreport the completed review.
      try {
        if (result?.type === 'withdraw') {
          const approved = body.decision === 'approve';
          const amount = Number(result.amount || 0);
          const currency = String(result.currency || 'USD');
          await this.notificationsService.createNotification({
            userId: String(result.userId),
            type: 'wallet_withdrawal_review',
            category: 'monetization',
            title: approved ? 'Withdrawal approved' : 'Withdrawal declined',
            message: approved
              ? `Your withdrawal request of ${amount.toFixed(2)} ${currency} has been approved by Admin and marked as paid.`
              : `Your withdrawal request of ${amount.toFixed(2)} ${currency} was declined by Admin. The reserved funds have been returned to your wallet.`,
            entityType: 'wallet-transaction',
            entityId: String(result._id),
            priority: 'high',
          });
        }
        if (result?.type === 'deposit') {
          const approved = body.decision === 'approve';
          const amount = Number(result.amount || 0);
          const currency = String(result.currency || 'USD');
          const reason = String(body.reason || '').trim();
          await this.notificationsService.createNotification({
            userId: String(result.userId),
            type: 'wallet_deposit_review',
            category: 'monetization',
            title: approved ? 'Wallet deposit approved' : 'Wallet deposit rejected',
            message: approved
              ? `Your wallet deposit of ${amount.toFixed(2)} ${currency} has been approved by Admin and added to your wallet balance.`
              : `Your wallet deposit of ${amount.toFixed(2)} ${currency} was rejected by Admin.${reason ? ' Reason: ' + reason : ''} The transaction remains in your wallet history.`,
            entityType: 'wallet-transaction',
            entityId: String(result._id),
            priority: 'high',
          });
        }
      } catch (notificationError) {
        console.error('Withdrawal review notification could not be created', notificationError);
      }

      return { success: true, data: result };
    } finally {
      await session.endSession();
    }
  }

  @Post('wallets/:userId/adjust')
  async adjustWallet(@Req() req: any, @Param('userId') userId: string, @Body() body: { amount: number; direction: 'credit'|'debit'; reason: string }) {
    const admin = await this.assertAdmin(req);
    if (!Types.ObjectId.isValid(userId) || !Number.isFinite(body.amount) || body.amount <= 0 || body.amount > 1000000 || !['credit','debit'].includes(body.direction) || !body.reason?.trim()) throw new BadRequestException('Valid amount, direction and reason are required');
    const adminName = [admin?.firstName || admin?.profile?.firstName, admin?.lastName || admin?.profile?.lastName].filter(Boolean).join(' ') || admin?.username || 'Admin';
    const session = await this.connection.startSession();
    let result: any;
    try {
      await session.withTransaction(async () => {
        const inc = body.direction === 'credit' ? body.amount : -body.amount;
        const wallet = await this.wallets.findOneAndUpdate(
          body.direction === 'credit' ? { userId: new Types.ObjectId(userId) } : { userId: new Types.ObjectId(userId), availableBalance: { $gte: body.amount }, withdrawableBalance: { $gte: body.amount } },
          { $inc: { availableBalance: inc, withdrawableBalance: inc } },
          { new: true, upsert: body.direction === 'credit', setDefaultsOnInsert: true, session },
        );
        if (!wallet) throw new BadRequestException('Insufficient withdrawable balance');
        const [transaction] = await this.transactions.create([{
          userId: new Types.ObjectId(userId), type: body.direction === 'credit' ? 'deposit' : 'withdraw', amount: body.amount,
          method: 'femo-wallet', status: 'completed', description: 'Admin wallet adjustment: ' + body.reason.trim(),
          metadata: { adminAdjustment: true, direction: body.direction, reason: body.reason.trim(), reviewedById: String((admin as any)._id), reviewedByName: adminName, reviewedAt: new Date() },
        }], { session });
        result = { wallet, transaction };
      });
      try { await this.notificationsService.createNotification({ userId: String(userId), type: 'wallet_admin_adjustment', category: 'monetization', title: body.direction === 'credit' ? 'Wallet balance increased' : 'Wallet balance adjusted', message: 'Admin ' + (body.direction === 'credit' ? 'credited ' : 'deducted ') + Number(body.amount).toFixed(2) + ' ' + (result.wallet.currency || 'USD') + '. Reason: ' + body.reason.trim(), entityType: 'wallet-transaction', entityId: String(result.transaction._id), priority: 'high' }); } catch (e) { console.error('Wallet adjustment notification failed', e); }
      return { success: true, data: result };
    } finally {
      await session.endSession();
    }
  }
}
