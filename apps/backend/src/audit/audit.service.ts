import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AuditLog, AuditLogDocument } from './schemas/audit-log.schema';

@Injectable()
export class AuditService {
    constructor(
        @InjectModel(AuditLog.name) private auditLogModel: Model<AuditLogDocument>,
    ) { }

    async log(data: {
        userId?: string;
        action: string;
        category: string;
        metadata?: any;
        status?: string;
        ipAddress?: string;
        userAgent?: string;
    }) {
        const log = new this.auditLogModel(data);
        return log.save();
    }


    async findAdminActivities(filters: { actorAdminId?: string; from?: Date; to?: Date; limit?: number } = {}) {
        const query: any = { category: 'ADMIN_ACTIVITY' };
        if (filters.actorAdminId) query['metadata.actorAdminId'] = filters.actorAdminId;
        if (filters.from || filters.to) {
            query.createdAt = {};
            if (filters.from) query.createdAt.$gte = filters.from;
            if (filters.to) query.createdAt.$lte = filters.to;
        }
        return this.auditLogModel.find(query).sort({ createdAt: -1 }).limit(Math.min(5000, Math.max(1, filters.limit || 200))).lean().exec();
    }

    async countAdminActivitiesByEmployee() {
        const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
        const previousMonthStart = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1);
        return this.auditLogModel.aggregate([
            { $match: { category: 'ADMIN_ACTIVITY', 'metadata.actorAdminId': { $exists: true, $ne: '' } } },
            { $group: {
                _id: '$metadata.actorAdminId',
                total: { $sum: 1 },
                currentMonth: { $sum: { $cond: [{ $gte: ['$createdAt', monthStart] }, 1, 0] } },
                previousMonth: { $sum: { $cond: [{ $and: [{ $gte: ['$createdAt', previousMonthStart] }, { $lt: ['$createdAt', monthStart] }] }, 1, 0] } },
            } },
        ]).exec();
    }

    async findByUser(userId: string) {
        return this.auditLogModel
            .find({ userId })
            .sort({ createdAt: -1 })
            .limit(100)
            .exec();
    }
}
