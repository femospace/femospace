import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true, collection: 'wallets' })
export class WalletAccount extends Document {
    @Prop({ type: Types.ObjectId, ref: 'User', required: true, unique: true })
    userId: Types.ObjectId;

    @Prop({ required: true, default: 0, min: 0 })
    availableBalance: number;

    @Prop({ required: true, default: 0, min: 0 })
    withdrawableBalance: number;

    @Prop({ required: true, default: 0, min: 0 })
    pendingBalance: number;

    @Prop({ required: true, default: 0, min: 0 })
    escrowBalance: number;

    // Keep legacy monetization wallet fields in the same shared collection.
    @Prop({ default: 0, min: 0 })
    coinBalance: number;

    @Prop({ default: 0, min: 0 })
    cashBalance: number;

    @Prop({ default: 0 })
    totalEarned: number;

    @Prop({ default: 0 })
    totalSpent: number;

    @Prop({ default: 'active', enum: ['active', 'frozen', 'flagged'] })
    status: string;

    @Prop({ required: true, default: 0, min: 0 })
    dailyFreeAICredits: number;

    @Prop({ type: String, default: null })
    dailyFreeAICreditsDate: string | null;

    @Prop({ required: true, default: 'USD' })
    currency: string;
}

export const WalletAccountSchema = SchemaFactory.createForClass(WalletAccount);
