import { Controller, Get, Post, Put, Delete, Body, Param, UseGuards, Request, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ChatService } from './chat.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { memoryStorage } from 'multer';
import { extname } from 'path';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { GridFSBucket } from 'mongodb';
import { Readable } from 'stream';

@ApiTags('Chat & AI')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('chat')
export class ChatController {
    constructor(
        private readonly chatService: ChatService,
        @InjectConnection() private readonly connection: Connection,
    ) { }

    @Get()
    @ApiOperation({ summary: 'Get user chat list' })
    async getChats(@Request() req: any) {
        return this.chatService.getChats(req.user.userId || req.user.id || req.user.sub);
    }

    @Post()
    @ApiOperation({ summary: 'Create or get a direct/group chat' })
    async createChat(@Request() req: any, @Body() body: { participants: string[], type?: string, name?: string }) {
        return this.chatService.createChat(req.user.userId || req.user.id || req.user.sub, body);
    }

    @Get(':id/messages')
    @ApiOperation({ summary: 'Get messages for a specific chat' })
    async getMessages(@Request() req: any, @Param('id') id: string, @Query('limit') limit?: number) {
        return this.chatService.getMessages(req.user.userId || req.user.id || req.user.sub, id, limit);
    }

    @Put(':id/settings')
    async updateChatSetting(@Request() req: any, @Param('id') id: string, @Body() body: { key: string; value: boolean }) {
        return this.chatService.updateChatSetting(req.user.userId || req.user.id || req.user.sub, id, body.key, body.value);
    }

    @Delete(':id/me')
    async deleteChatForMe(@Request() req: any, @Param('id') id: string) {
        return this.chatService.deleteChatForMe(req.user.userId || req.user.id || req.user.sub, id);
    }

    @Delete(':id/clear')
    async clearChatForMe(@Request() req: any, @Param('id') id: string) {
        return this.chatService.clearChatForMe(req.user.userId || req.user.id || req.user.sub, id);
    }

    @Put(':id/block')
    async setChatBlock(@Request() req: any, @Param('id') id: string, @Body() body: { blocked: boolean }) {
        return this.chatService.setChatBlock(req.user.userId || req.user.id || req.user.sub, id, body.blocked);
    }

    @Post(':id/seen')
    @ApiOperation({ summary: 'Mark chat as seen' })
    async markAsSeen(@Request() req: any, @Param('id') id: string) {
        return this.chatService.markAsSeen(req.user.userId || req.user.id || req.user.sub, id);
    }

    @Post('upload')
    @UseInterceptors(FileInterceptor('file', {
        storage: memoryStorage(),
        limits: { fileSize: 100 * 1024 * 1024, files: 1 },
        fileFilter: (_req, file, cb) => {
            const allowedExtensions = new Set(['.jpg','.jpeg','.png','.webp','.gif','.bmp','.svg','.mp4','.webm','.mov','.m4v','.mp3','.m4a','.wav','.ogg','.opus','.aac','.pdf','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.txt','.csv','.rtf','.md','.json','.xml','.zip','.rar','.7z','.apk']);
            const extension = extname(file.originalname).toLowerCase();
            if (!allowedExtensions.has(extension)) return cb(new Error('Unsupported chat attachment type'), false);
            cb(null, true);
        }
    }))
    @ApiOperation({ summary: 'Upload file for chat using persistent MongoDB GridFS storage' })
    async uploadFile(@UploadedFile() file: Express.Multer.File) {
        if (!file?.buffer?.length) throw new Error('File upload failed: empty attachment');
        const bucket = new GridFSBucket(this.connection.db!, { bucketName: 'chatFiles' });
        const upload = bucket.openUploadStream(file.originalname, {
            metadata: { originalName: file.originalname, contentType: file.mimetype || 'application/octet-stream', uploadedAt: new Date() }
        });
        await new Promise<void>((resolve, reject) => {
            upload.once('finish', () => resolve());
            upload.once('error', reject);
            Readable.from(file.buffer).pipe(upload);
        });
        const configuredBase = process.env.PUBLIC_API_URL || process.env.BACKEND_URL || 'https://femospace.onrender.com';
        const normalizedBase = configuredBase.replace(/\/+$/, '');
        const publicBase = normalizedBase.endsWith('/api') ? normalizedBase.slice(0, -4) : normalizedBase;
        return {
            url: `${publicBase}/chat-files/${upload.id.toString()}`,
            fileName: file.originalname,
            size: file.size,
            mimetype: file.mimetype
        };
    }

    @Post('support')
    @ApiOperation({ summary: 'Create or get a support chat' })
    async createSupportChat(@Request() req: any) {
        return this.chatService.createSupportChat(req.user.userId || req.user.id || req.user.sub);
    }

    @Get('support/availability')
    @ApiOperation({ summary: 'Get live support agent availability' })
    async getSupportAvailability() {
        const activeSince = new Date(Date.now() - 60_000);
        const onlineAgents = await this.connection.collection('support_presence').countDocuments({ online: true, lastSeenAt: { $gte: activeSince } });
        return { online: onlineAgents > 0, onlineAgents, checkedAt: new Date().toISOString() };
    }

    @Post('support/live-request')
    @ApiOperation({ summary: 'Request a human FemoSpace Support agent' })
    async requestLiveSupport(@Request() req: any, @Body() body: { topic: string; chatId?: string }) {
        return this.chatService.requestLiveSupport(
            req.user.userId || req.user.id || req.user.sub,
            body.topic,
            body.chatId,
        );
    }

    @Post('support/live-request/confirm')
    @ApiOperation({ summary: 'Confirm or decline a human-agent connection offer' })
    async confirmLiveSupport(@Request() req: any, @Body() body: { chatId: string; consent: boolean }) {
        return this.chatService.confirmLiveSupportConsent(
            req.user.userId || req.user.id || req.user.sub,
            body.chatId,
            body.consent === true,
        );
    }

    @Post('group')
    @ApiOperation({ summary: 'Create a group chat' })
    async createGroup(@Request() req: any, @Body() body: { name: string, participants: string[], description?: string }) {
        return this.chatService.createChat(req.user.userId || req.user.id || req.user.sub, {
            participants: body.participants,
            type: 'group',
            name: body.name
        });
    }

    @Post('ai')
    @ApiOperation({ summary: 'Chat with AI Assistant' })
    async chatWithAI(@Request() req: any, @Body() body: { message: string, mode?: string }) {
        return this.chatService.chatWithAI(req.user.userId || req.user.id || req.user.sub, body.mode || 'casual', body.message);
    }
    @Put(':id/participants')
    @ApiOperation({ summary: 'Add participant to group' })
    async addParticipant(@Request() req: any, @Param('id') id: string, @Body() body: { userId: string }) {
        return this.chatService.addParticipant(id, req.user.userId || req.user.id || req.user.sub, body.userId);
    }

    @Delete(':id/participants/:participantId')
    @ApiOperation({ summary: 'Remove participant from group' })
    async removeParticipant(@Request() req: any, @Param('id') id: string, @Param('participantId') participantId: string) {
        return this.chatService.removeParticipant(id, req.user.userId || req.user.id || req.user.sub, participantId);
    }

    @Put(':id/leave')
    @ApiOperation({ summary: 'Leave chat' })
    async leaveChat(@Request() req: any, @Param('id') id: string) {
        return this.chatService.leaveChat(id, req.user.userId || req.user.id || req.user.sub);
    }

    @Post('message/:id/reaction')
    @ApiOperation({ summary: 'Add or toggle a message emoji reaction' })
    async addReaction(@Request() req: any, @Param('id') id: string, @Body() body: { emoji: string }) {
        return this.chatService.addReaction(req.user.userId || req.user.id || req.user.sub, id, body.emoji);
    }

    @Post('message/:id/star')
    @ApiOperation({ summary: 'Star a message' })
    async starMessage(@Request() req: any, @Param('id') id: string) {
        return this.chatService.starMessage(req.user.userId || req.user.id || req.user.sub, id);
    }

    @Delete('message/:id')
    @ApiOperation({ summary: 'Delete a message' })
    async deleteMessage(@Request() req: any, @Param('id') id: string) {
        return this.chatService.deleteMessage(req.user.userId || req.user.id || req.user.sub, id);
    }
}
