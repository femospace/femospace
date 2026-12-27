import { IsNotEmpty, IsNumber, IsEnum, IsString, IsOptional, Min, Max, IsArray } from 'class-validator';

export class BuyVipDto {
    @IsOptional()
    @IsArray()
    @IsString({ each: true })
    accountIds?: string[];
    @IsNotEmpty()
    @IsEnum(['card', 'paypal', 'crypto', 'wallet', 'stripe', 'binance', 'skrill', 'bank-transfer', 'payoneer', 'google'])
    paymentMethod: string;

    @IsNotEmpty()
    @IsNumber()
    @Min(1)
    @Max(1)
    durationMonths: number; // Monthly subscription only

    @IsOptional()
    @IsString()
    transactionId?: string;

    @IsOptional()
    @IsString()
    proofUrl?: string;

    @IsOptional()
    @IsString()
    paymentUrl?: string;

    @IsOptional()
    @IsString()
    proofFileUrl?: string;
}
