import { IsNotEmpty, IsNumber, IsEnum, IsString, IsOptional, Min, Max } from 'class-validator';

export class BuyVipDto {
    @IsNotEmpty()
    @IsEnum(['card', 'paypal', 'crypto', 'wallet', 'stripe', 'binance', 'skrill', 'bank-transfer', 'payoneer', 'google'])
    paymentMethod: string;

    @IsNotEmpty()
    @IsNumber()
    @Min(1)
    @Max(12)
    durationMonths: number; // 1, 3, 6, or 12 months

    @IsOptional()
    @IsString()
    transactionId?: string;

    @IsOptional()
    @IsString()
    proofUrl?: string;
}
