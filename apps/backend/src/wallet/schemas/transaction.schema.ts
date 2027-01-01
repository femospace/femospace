import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type TransactionStatus = 'pending' | 'completed' | 'failed' | 'cancelled' | 'on-hold';
export type TransactionType = 'deposit' | 'withdraw' | 'purchase' | 'escrow' | 'release' | 'refund' | 'subscription' | 'ai-credit' | 'transfer' | 'advertising' | 'vip';
export type PaymentMethod = 'paypal' | 'binance' | 'stripe' | 'skrill' | 'bank-transfer' | 'femo-wallet' | 'payoneer';

@Schema({ timestamps: true })
export class Transaction extends Document {
    @Prop({ type: Types.ObjectId, ref: 'User', required: true })
    userId: Types.ObjectId;

    // Keep the runtime Mongoose enum in sync with TransactionType.
    @Prop({
        type: String,
        required: true,
        enum: ['deposit', 'withdraw', 'purchase', 'escrow', 'release', 'refund', 'subscription', 'ai-credit', 'transfer', 'advertising', 'vip'],
    })
    // `deposit` is required for bank-transfer proof submissions and Admin review.
    type: TransactionType;

    @Prop({ required: true })
    amount: number;

    @Prop({ required: true, default: 'USD' })
    currency: string;

    @Prop({ required: true, default: 'pending', enum: ['pending', 'completed', 'failed', 'cancelled', 'on-hold'] })
    status: TransactionStatus;

    @Prop({
        required: true,
        enum: ['paypal', 'binance', 'stripe', 'skrill', 'bank-transfer', 'femo-wallet', 'payoneer'],
    })
    method: PaymentMethod;

    @Prop({ unique: true, sparse: true })
    externalTransactionId: string;

    @Prop()
    referenceId: string;

    @Prop()
    description: string;

    @Prop({ type: Object })
    metadata: any;
}

export const TransactionSchema = SchemaFactory.createForClass(Transaction);
TransactionSchema.index({ externalTransactionId: 1 }, { unique: true, sparse: true });
