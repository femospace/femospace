import {
    Body,
    Controller,
    Delete,
    Get,
    Param,
    Post,
    UseGuards,
    Req,
} from '@nestjs/common';
import { AIService } from './ai.service';
import { CreateAIConversationDto } from './dto/create-conversation.dto';
import { SendAIMessageDto } from './dto/send-message.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard'; // Adjust path if needed

import { ServiceUnavailableException } from '@nestjs/common';

@Controller('ai')
@UseGuards(JwtAuthGuard)
export class AIController {
    constructor(private readonly aiService: AIService) { }

    @Post('conversations')
    async createConversation(@Req() req: any, @Body() createDto: CreateAIConversationDto) {
        const userId = req.user.userId || req.user.id;
        return this.aiService.createConversation(userId, createDto);
    }

    @Get('conversations')
    async getUserConversations(@Req() req: any) {
        const userId = req.user.userId || req.user.id;
        return this.aiService.getUserConversations(userId);
    }

    @Get('conversations/:id/messages')
    async getConversationMessages(@Req() req: any, @Param('id') id: string) {
        const userId = req.user.userId || req.user.id;
        return this.aiService.getMessages(userId, id);
    }

    @Post('message')
    async sendMessage(@Req() req: any, @Body() sendDto: SendAIMessageDto) {
        const userId = req.user.userId || req.user.id;
        return this.aiService.sendMessage(userId, sendDto);
    }

    @Delete('conversations/:id')
    async deleteConversation(@Req() req: any, @Param('id') id: string) {
        const userId = req.user.userId || req.user.id;
        return this.aiService.deleteConversation(userId, id);
    }

    @Post('upload')
    async uploadFile() {
        throw new ServiceUnavailableException('AI file attachments are disabled until private object storage, malware scanning, and file extraction are configured');
    }
}
