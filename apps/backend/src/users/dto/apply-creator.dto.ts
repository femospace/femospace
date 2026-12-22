import { IsString, IsArray, IsNotEmpty, MinLength, ArrayMinSize, IsOptional } from 'class-validator';

export class ApplyCreatorDto {
    @IsOptional()
    @IsString()
    accountId?: string;
    @IsString()
    @IsNotEmpty()
    @MinLength(2)
    fullName: string;

    @IsString()
    @IsNotEmpty()
    @MinLength(10)
    reason: string;

    @IsArray()
    @ArrayMinSize(1)
    @IsString({ each: true })
    portfolioLinks: string[];

    @IsString()
    @IsNotEmpty()
    femoEmailOrId: string;

    @IsString()
    @IsNotEmpty()
    mobileNumber: string;

    @IsString()
    @IsNotEmpty()
    creatorAccountName: string;

    @IsString()
    @IsNotEmpty()
    accountType: string;

    @IsString()
    @IsNotEmpty()
    creationDate: string;

    @IsString()
    @IsNotEmpty()
    currentStatus: string;
}
