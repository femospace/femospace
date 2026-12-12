import { Controller, Get, Post, Put, Delete, Body, Param, UseGuards, Request, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ChatService } from './chat.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { randomBytes } from 'crypto';

@ApiTags('Chat & AI')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('chat')
export class ChatController {
    constructor(private readonly chatService: ChatService) { }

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

    @Post(':id/seen')
    @ApiOperation({ summary: 'Mark chat as seen' })
    async markAsSeen(@Request() req: any, @Param('id') id: string) {
        return this.chatService.markAsSeen(req.user.userId || req.user.id || req.user.sub, id);
    }

    @Post('upload')
    @UseInterceptors(FileInterceptor('file', {
        storage: diskStorage({
            destination: join(process.cwd(), 'uploads', 'chat'),
            filename: (_req, file, cb) => {
                const extension = extname(file.originalname).toLowerCase();
                return cb(null, `${randomBytes(16).toString('hex')}${extension}`);
            }
        }),
        limits: { fileSize: 100 * 1024 * 1024, files: 1 },
        fileFilter: (_req, file, cb) => {
            const allowedExtensions = new Set(['.jpg','.jpeg','.png','.webp','.gif','.bmp','.svg','.mp4','.webm','.mov','.m4v','.mp3','.m4a','.wav','.ogg','.opus','.aac','.pdf','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.txt','.csv','.rtf','.md','.json','.xml','.zip','.rar','.7z','.apk']);
            const extension = extname(file.originalname).toLowerCase();
            if (!allowedExtensions.has(extension)) return cb(new Error('Unsupported chat attachment type'), false);
            cb(null, true);
        }
    }))
    @ApiOperation({ summary: 'Upload file for chat' })
    async uploadFile(@UploadedFile() file: Express.Multer.File) {
        if (!file) throw new Error('File upload failed');
        const configuredBase = process.env.PUBLIC_API_URL || process.env.BACKEND_URL || 'https://femospace.onrender.com';
        const normalizedBase = configuredBase.endsWith('/') ? configuredBase.slice(0, -1) : configuredBase;
        const publicBase = normalizedBase.endsWith('/api') ? normalizedBase.slice(0, -4) : normalizedBase;
        return {
            url: `${publicBase}/uploads/chat/${file.filename}`,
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
