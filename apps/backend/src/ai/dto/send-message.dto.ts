import { IsArray, IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class SendAIMessageDto {
    @IsString()
    @IsNotEmpty()
    conversationId: string;

    @IsString()
    @IsNotEmpty()
    content: string;

    @IsOptional()
    @IsIn(['chat', 'image'])
    mode?: 'chat' | 'image';

    @IsArray()
    @IsOptional()
    attachments?: any[];
}
