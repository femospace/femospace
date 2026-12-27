import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { StorageController } from './storage.controller';
import { PaymentProof, PaymentProofSchema } from './schemas/payment-proof.schema';

@Module({
    imports: [MongooseModule.forFeature([{ name: PaymentProof.name, schema: PaymentProofSchema }])],
    controllers: [StorageController],
})
export class StorageModule { }
