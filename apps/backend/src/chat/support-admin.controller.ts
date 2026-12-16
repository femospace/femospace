import { Body, Controller, Get, Param, Post, Req, Query, UseGuards, ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, Connection } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Chat, ChatDocument, Message, MessageDocument } from './schemas/chat.schema';
import { ChatGateway } from './chat.gateway';
import { User, UserDocument } from '../users/schemas/user.schema';
import { NotificationsService } from '../notifications/notifications.service';

const SUPPORT_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'MANAGER_1', 'MANAGER_2', 'CEO', 'SUPPORT_AGENT']);

@UseGuards(JwtAuthGuard)
@Controller('admin/support')
export class SupportAdminController {
  constructor(
    @InjectModel(Chat.name) private readonly chats: Model<ChatDocument>,
    @InjectModel(Message.name) private readonly messages: Model<MessageDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly gateway: ChatGateway,
    @InjectConnection() private readonly connection: Connection,
    private readonly notifications: NotificationsService,
  ) {}

  private admin(req: any): string {
    const roleCandidates = [
      req.user?.adminRole,
      req.user?.role,
      ...(Array.isArray(req.user?.roles) ? req.user.roles : []),
    ];
    const role = roleCandidates
      .map((value: unknown) => String(value || '').trim().toUpperCase().replace(/ /g, '_'))
      .find((value: string) => SUPPORT_ROLES.has(value)) || '';
    const id = String(req.user?.userId || req.user?.adminId || req.user?.sub || req.user?.id || req.user?._id || '');
    if (!role || !Types.ObjectId.isValid(id)) {
      throw new ForbiddenException('An authorized FemoSpace support administrator is required');
    }
    return id;
  }



  @Get('account-center/users')
  async searchAccountCenterUsers(@Req() req: any, @Query('q') query = '') {
    this.admin(req);
    const term = String(query || '').trim().slice(0, 80);
    if (term.length < 2) return [];
    const escaped = term.replace(/[.*+?^$()|[\]{}\\]/g, (match) => String.fromCharCode(92) + match);
    const regex = new RegExp(escaped, 'i');
    return this.users.find({ $or: [
      { username: regex }, { email: regex }, { femoId: regex },
      { 'profile.firstName': regex }, { 'profile.lastName': regex },
      { femoMail: regex },
    ] } as any).select('_id username email femoId femoMail profile.firstName profile.lastName profile.avatarUrl').limit(20).lean().exec();
  }

  @Post('account-center/:userId')
  async startAccountCenter(@Req() req: any, @Param('userId') userId: string) {
    const adminId = this.admin(req);
    if (!Types.ObjectId.isValid(userId)) throw new BadRequestException('Invalid user identifier');
    const user = await this.users.findById(userId).select('_id').lean().exec();
    if (!user) throw new NotFoundException('FemoSpace user not found');
    let chat = await this.chats.findOne({ type: 'account-center', participants: new Types.ObjectId(userId), 'supportMeta.initiatedByAdminId': adminId, 'supportMeta.status': { $ne: 'resolved' } }).exec();
    if (!chat) {
      chat = await this.chats.create({
        type: 'account-center',
        participants: [new Types.ObjectId(userId)],
        name: 'FemoSpace Account Center',
        admins: [adminId],
        hiddenFor: [userId],
        supportMeta: { isSupport: false, channel: 'account-center', initiatedByAdminId: adminId, status: 'open', createdFrom: 'admin' },
      });
    }
    return chat;
  }

  @Get('account-center/:chatId/messages')
  async getAccountCenterMessages(@Req() req: any, @Param('chatId') chatId: string) {
    const adminId = this.admin(req);
    const chat = await this.chats.findOne({ _id: chatId, type: 'account-center' }).lean().exec();
    if (!chat) throw new NotFoundException('Account Center conversation not found');
    if (String(chat.supportMeta?.initiatedByAdminId || '') !== adminId && req.user.adminRole !== 'SUPER_ADMIN') throw new ForbiddenException('Account Center conversation not assigned to you');
    return this.messages.find({ chatId }).sort({ createdAt: 1 }).limit(500).lean().exec();
  }

  @Post('account-center/:chatId/messages')
  async sendAccountCenterMessage(@Req() req: any, @Param('chatId') chatId: string, @Body() body: { content: string }) {
    const adminId = this.admin(req);
    const content = String(body?.content || '').trim();
    if (!content || content.length > 5000) throw new BadRequestException('Message must contain 1 to 5000 characters');
    const chat = await this.chats.findOne({ _id: chatId, type: 'account-center' }).exec();
    if (!chat) throw new NotFoundException('Account Center conversation not found');
    if (String(chat.supportMeta?.initiatedByAdminId || '') !== adminId && req.user.adminRole !== 'SUPER_ADMIN') throw new ForbiddenException('Account Center conversation not assigned to you');
    const message = await this.messages.create({ chatId, senderId: adminId, content, type: 'text', metadata: {}, status: 'sent', seenBy: [] });
    if (chat) { chat.hiddenFor = []; chat.lastMessage = { text: content, senderId: adminId, type: 'text', createdAt: new Date() } as any; await chat.save(); }
    this.gateway.broadcastSupportMessage(chatId, message);
    const recipientId = chat.participants.map((id: any) => String(id)).find((id: string) => id !== adminId);
    if (recipientId) await this.notifications.createNotification({ userId: recipientId, type: 'message', category: 'system', title: 'New FemoSpace Account Center message', message: content.slice(0, 240), senderId: adminId, senderName: 'FemoSpace Account Center', entityType: 'chat', entityId: chatId, priority: 'high' });
    return message;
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
    const recipientId = chat?.participants.map((id: any) => String(id)).find((id: string) => id !== adminId);
    if (recipientId) await this.notifications.createNotification({ userId: recipientId, type: 'message', category: 'system', title: 'New FemoSpace Support reply', message: content.slice(0, 240), senderId: adminId, senderName: 'FemoSpace Support', entityType: 'chat', entityId: chatId, priority: 'high' });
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
