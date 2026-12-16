import { Body, Controller, Get, Param, Post, Req, UseGuards, ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, Connection } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Chat, ChatDocument, Message, MessageDocument } from './schemas/chat.schema';
import { ChatGateway } from './chat.gateway';

const SUPPORT_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'MANAGER_1', 'MANAGER_2', 'CEO', 'SUPPORT_AGENT']);

@UseGuards(JwtAuthGuard)
@Controller('admin/support')
export class SupportAdminController {
  constructor(
    @InjectModel(Chat.name) private readonly chats: Model<ChatDocument>,
    @InjectModel(Message.name) private readonly messages: Model<MessageDocument>,
    private readonly gateway: ChatGateway,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  private admin(req: any): string {
    const role = String(req.user?.adminRole || '');
    const id = String(req.user?.sub || req.user?.adminId || '');
    if (!SUPPORT_ROLES.has(role) || !Types.ObjectId.isValid(id)) {
      throw new ForbiddenException('An authorized FemoSpace support administrator is required');
    }
    return id;
  }


  @Post('presence')
  async updatePresence(@Req() req: any, @Body() body: { online?: boolean }) {
    const adminId = this.admin(req);
    const online = body?.online !== false;
    await this.connection.collection('support_presence').updateOne(
      { adminId },
      { $set: { adminId, online, lastSeenAt: new Date() } },
      { upsert: true },
    );
    return { success: true, online };
  }

  @Get('requests')
  async listRequests(@Req() req: any) {
    this.admin(req);
    return this.chats.find({
      type: 'support',
      'supportMeta.isSupport': true,
      'supportMeta.liveAgentState': { $in: ['queued', 'assigned'] },
    }).sort({ updatedAt: -1 }).limit(100).populate('participants', 'username profile.firstName profile.lastName profile.avatarUrl femoId').lean().exec();
  }

  @Post(':chatId/accept')
  async acceptRequest(@Req() req: any, @Param('chatId') chatId: string) {
    const adminId = this.admin(req);
    if (!Types.ObjectId.isValid(chatId)) throw new BadRequestException('Invalid support conversation');
    const chat = await this.chats.findOneAndUpdate(
      { _id: chatId, type: 'support', 'supportMeta.isSupport': true, 'supportMeta.liveAgentState': { $in: ['queued', 'assigned'] } },
      { $set: { 'supportMeta.assignedAdminId': adminId, 'supportMeta.liveAgentState': 'assigned', 'supportMeta.assignedAt': new Date() } },
      { new: true },
    ).populate('participants', 'username profile.firstName profile.lastName profile.avatarUrl femoId').exec();
    if (!chat) throw new NotFoundException('Support request is no longer available');
    return chat;
  }

  @Get(':chatId/messages')
  async getMessages(@Req() req: any, @Param('chatId') chatId: string) {
    const adminId = this.admin(req);
    const chat = await this.chats.findOne({ _id: chatId, type: 'support', 'supportMeta.isSupport': true }).lean().exec();
    if (!chat) throw new NotFoundException('Support conversation not found');
    if (String(chat.supportMeta?.assignedAdminId || '') !== adminId && req.user.adminRole !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Accept or assign this support request before viewing its messages');
    }
    return this.messages.find({ chatId }).sort({ createdAt: 1 }).limit(500).lean().exec();
  }

  @Post(':chatId/messages')
  async sendMessage(@Req() req: any, @Param('chatId') chatId: string, @Body() body: { content: string }) {
    const adminId = this.admin(req);
    const content = String(body?.content || '').trim();
    if (!content || content.length > 5000) throw new BadRequestException('Message must contain 1 to 5000 characters');
    const chat = await this.chats.findOne({ _id: chatId, type: 'support', 'supportMeta.isSupport': true }).exec();
    if (!chat) throw new NotFoundException('Support conversation not found');
    if (String(chat.supportMeta?.assignedAdminId || '') !== adminId && req.user.adminRole !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only the assigned support agent can reply to this conversation');
    }
    const message = await this.messages.create({ chatId, senderId: adminId, content, type: 'text', metadata: {}, status: 'sent', seenBy: [] });
    chat.lastMessage = { text: content, senderId: adminId, type: 'text', createdAt: new Date() } as any;
    await chat.save();
    this.gateway.broadcastSupportMessage(chatId, message);
    return message;
  }

  @Post(':chatId/resolve')
  async resolveRequest(@Req() req: any, @Param('chatId') chatId: string) {
    const adminId = this.admin(req);
    const chat = await this.chats.findOne({ _id: chatId, type: 'support', 'supportMeta.isSupport': true }).exec();
    if (!chat) throw new NotFoundException('Support conversation not found');
    if (String(chat.supportMeta?.assignedAdminId || '') !== adminId && req.user.adminRole !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only the assigned support agent can resolve this request');
    }
    chat.supportMeta = { ...(chat.supportMeta as any), status: 'resolved', liveRequestStatus: 'resolved', resolvedAt: new Date(), resolvedBy: adminId } as any;
    await chat.save();
    return { success: true, chatId, status: 'resolved' };
  }
}
