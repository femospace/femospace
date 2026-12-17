import { Body, Controller, Get, Param, Post, Req, Query, UseGuards, ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, Connection } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Chat, ChatDocument, Message, MessageDocument } from './schemas/chat.schema';
import { ChatGateway } from './chat.gateway';
import { User, UserDocument } from '../users/schemas/user.schema';
import { AdminStaff, AdminStaffDocument } from '../admin/schemas/admin-staff.schema';
import { NotificationsService } from '../notifications/notifications.service';

const SUPPORT_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'MANAGER_1', 'MANAGER_2', 'CEO', 'SUPPORT_AGENT']);

@UseGuards(JwtAuthGuard)
@Controller('admin/support')
export class SupportAdminController {
  constructor(
    @InjectModel(Chat.name) private readonly chats: Model<ChatDocument>,
    @InjectModel(Message.name) private readonly messages: Model<MessageDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(AdminStaff.name) private readonly staff: Model<AdminStaffDocument>,
    private readonly gateway: ChatGateway,
    @InjectConnection() private readonly connection: Connection,
    private readonly notifications: NotificationsService,
  ) {}

  private async getUserMessageLanguage(chatId: string, userId: string): Promise<'si' | 'ta' | 'en'> {
    const latestUserMessage = await this.messages.findOne({ chatId, senderId: userId }).sort({ createdAt: -1 }).select('content').lean().exec();
    const text = String(latestUserMessage?.content || '');
    if (/[\u0D80-\u0DFF]/.test(text)) return 'si';
    if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
    return 'en';
  }

  private getResolutionMessage(language: 'si' | 'ta' | 'en', action: 'submit' | 'reject', firstName: string): string {
    if (language === 'si') {
      return action === 'submit'
        ? `FemoSpace Support සම්බන්ධ කරගත්තාට ස්තූතියි, ${firstName}. සුබ දවසක්!`
        : `FemoSpace Support සම්බන්ධ කරගත් ${firstName}, ඔබව විසන්ධි වීම හේතුවෙන් හෝ එම ගැටලුව Support Team එකට විසඳීමට නොහැකි වීම හේතුවෙන් අපි කනගාටු වෙනවා. සුබ දවසක්!`;
    }
    if (language === 'ta') {
      return action === 'submit'
        ? `FemoSpace Support-ஐ தொடர்புகொண்டதற்கு நன்றி, ${firstName}. இனிய நாள் வாழ்த்துகள்!`
        : `FemoSpace Support-ஐ தொடர்புகொண்ட ${firstName}, இணைப்பு துண்டிக்கப்பட்டதற்காக அல்லது உங்கள் பிரச்சினையை எங்கள் ஆதரவுக் குழுவால் தீர்க்க முடியாததற்காக வருந்துகிறோம். இனிய நாள் வாழ்த்துகள்!`;
    }
    return action === 'submit'
      ? `Thank you for contacting FemoSpace Support, ${firstName}. Have a great day!`
      : `We're sorry, ${firstName}. Your FemoSpace Support connection was interrupted, or our Support Team was unable to resolve your issue. Have a great day.`;
  }

  private admin(req: any): string {
    const roleCandidates = [
      req.user?.adminRole,
      req.user?.role,
      ...(Array.isArray(req.user?.roles) ? req.user.roles : []),
    ];
    const role = roleCandidates
      .map((value: unknown) => String(value || '').trim().toUpperCase().replace(/ /g, '_'))
      .find((value: string) => SUPPORT_ROLES.has(value)) || '';
    const id = String(req.user?.adminId || req.user?.userId || req.user?.sub || req.user?.id || req.user?._id || '');
    const isSuperAdmin = role === 'SUPER_ADMIN' && id === 'femospace-super-admin';
    if (!role || (!isSuperAdmin && !Types.ObjectId.isValid(id))) {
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
    const recipientId = chat.participants.map((id: any) => String(id)).find((id: string) => id !== adminId);
    if (recipientId) this.gateway.broadcastSupportMessageToUser(chatId, recipientId, message);
    else this.gateway.broadcastSupportMessage(chatId, message);
    if (recipientId) {
      try { await this.notifications.createNotification({ userId: recipientId, type: 'message', category: 'system', title: 'New FemoSpace Account Center message', message: content.slice(0, 240), senderId: adminId, senderName: 'FemoSpace Account Center', entityType: 'chat', entityId: chatId, priority: 'high' }); }
      catch (error) { console.error('[AccountCenter] Message notification failed:', error); }
    }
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
    // Read-only listing. Enrich older records with the authoritative staff
    // service number so cards created before the JWT claim fix also display it.
    const rows: any[] = await this.chats.find({
      type: { $in: ['support', 'account-center'] },
      $or: [
        { 'supportMeta.liveAgentState': { $in: ['queued', 'assigned', 'resolved', 'rejected'] } },
        { 'supportMeta.liveRequestStatus': { $in: ['queued', 'assigned', 'resolved', 'rejected'] } },
        { 'supportMeta.resolution': { $in: ['submit', 'reject'] } },
      ],
    } as any).sort({ updatedAt: -1 }).limit(500)
      .populate('participants', 'username email femoId femoMail profile.firstName profile.lastName profile.avatarUrl')
      .lean().exec();
    const staffIds = [...new Set(rows.flatMap((row: any) => {
      const meta = row.supportMeta || {};
      return [meta.assignedAdminId, meta.lastActionAdminId, meta.resolvedBy, meta.rejectedBy,
        ...(Array.isArray(meta.history) ? meta.history.map((event: any) => event.adminId) : [])];
    }).map((id: any) => String(id || '')).filter((id: string) => Types.ObjectId.isValid(id)))];
    const staff = staffIds.length
      ? await this.staff.find({ _id: { $in: staffIds.map(id => new Types.ObjectId(id)) } })
          .select('firstName lastName serviceNumber role department jobTitle').lean().exec()
      : [];
    const staffMap = new Map(staff.map((employee: any) => [String(employee._id), employee]));
    return rows.map((row: any) => {
      const meta = row.supportMeta || {};
      const resolveNumber = (id: any) => {
        const key = String(id || '');
        if (key === 'femospace-super-admin') return process.env.ADMIN_SERVICE_NUMBER || '';
        return String((staffMap.get(key) as any)?.serviceNumber || '');
      };
      const assignedNumber = meta.assignedAdminServiceNumber || resolveNumber(meta.assignedAdminId);
      const history = Array.isArray(meta.history) ? meta.history.map((event: any) => ({
        ...event,
        serviceNumber: event.serviceNumber || resolveNumber(event.adminId),
      })) : [];
      const latestActionId = meta.lastActionAdminId || meta.resolvedBy || meta.rejectedBy;
      const lastNumber = meta.lastActionAdminServiceNumber || resolveNumber(latestActionId);
      return { ...row, supportMeta: {
        ...meta,
        assignedAdminServiceNumber: assignedNumber || undefined,
        lastActionAdminServiceNumber: lastNumber || undefined,
        history,
      } };
    });
  }

  @Post(':chatId/accept')
  async acceptRequest(@Req() req: any, @Param('chatId') chatId: string) {
    const adminId = this.admin(req);
    if (!Types.ObjectId.isValid(chatId)) throw new BadRequestException('Invalid support conversation');
    const acceptedAt = new Date();
    const adminFullName = [req.user?.firstName, req.user?.lastName].map((v: any) => String(v || '').trim()).filter(Boolean).join(' ') || String(req.user?.fullName || req.user?.name || 'FemoSpace Support');
    const adminServiceNumber = String(req.user?.serviceNumber || req.user?.staff?.serviceNumber || '');
    const adminServiceType = String(req.user?.jobTitle || req.user?.department || req.user?.adminRole || req.user?.role || 'Support Agent');
    const adminRole = String(req.user?.adminRole || req.user?.role || (Array.isArray(req.user?.roles) ? req.user.roles[0] : '') || 'SUPPORT_AGENT');
    const chat = await this.chats.findOneAndUpdate(
      { _id: chatId, type: { $in: ['support', 'account-center'] }, 'supportMeta.liveAgentState': 'queued' },
      {
        $set: {
          'supportMeta.assignedAdminId': adminId,
          'supportMeta.liveAgentState': 'assigned',
          'supportMeta.liveRequestStatus': 'assigned',
          'supportMeta.assignedAt': acceptedAt,
          'supportMeta.assignedAdminName': adminFullName,
          'supportMeta.assignedAdminServiceNumber': adminServiceNumber,
          'supportMeta.assignedAdminServiceType': adminServiceType,
          'supportMeta.assignedAdminRole': adminRole,
          hiddenFor: [],
        },
        $push: { 'supportMeta.history': { action: 'accepted', at: acceptedAt, adminId, adminFullName, serviceNumber: adminServiceNumber, serviceType: adminServiceType } },
      },
      { new: true },
    ).populate('participants', 'username email femoId femoMail profile.firstName profile.lastName profile.avatarUrl').exec();
    if (!chat) throw new NotFoundException('Support request is no longer available');

    const participant: any = (chat.participants as any[]).find((item: any) => String(item?._id || item) !== adminId) || (chat.participants as any[])[0];
    const userId = String(participant?._id || participant || '');
    const latestUserMessage = await this.messages.findOne({ chatId, senderId: userId }).sort({ createdAt: -1 }).lean().exec();
    const text = String(latestUserMessage?.content || '');
    const sinhala = /[\u0D80-\u0DFF]/.test(text);
    const tamil = /[\u0B80-\u0BFF]/.test(text);
    const adminFirstName = String(req.user?.firstName || 'Support').trim().split(/\s+/)[0];
    const greeting = sinhala
      ? `හායි ${String(participant?.profile?.firstName || participant?.username || 'මිතුරා').trim().split(/\\s+/)[0]} ආයුබෝවන්! FemoSpace Support වෙතින් මම ${adminFirstName}. ඔබට සහය අවශ්‍ය කුමක් සඳහාද?`
      : tamil
        ? `வணக்கம் ${String(participant?.profile?.firstName || participant?.username || 'நண்பரே').trim().split(/\\s+/)[0]}! FemoSpace Support குழுவிலிருந்து நான் ${adminFirstName}. உங்களுக்கு என்ன உதவி தேவை?`
        : `Hi ${String(participant?.profile?.firstName || participant?.username || 'there').trim().split(/\\s+/)[0]}, welcome to FemoSpace Support. I'm ${adminFirstName} from the Support Team. What can I help you with?`;
    const welcome = await this.messages.create({ chatId, senderId: adminId, content: greeting, type: 'text', metadata: { system: 'support-agent-joined' }, status: 'sent', seenBy: [] });
    chat.lastMessage = { text: greeting, senderId: adminId, type: 'text', createdAt: new Date() } as any;
    chat.supportMeta = { ...(chat.supportMeta as any), agentJoinedAt: new Date(), agentFirstName: adminFirstName, assignedAdminName: adminFullName, assignedAdminServiceNumber: adminServiceNumber, assignedAdminServiceType: adminServiceType, assignedAdminRole: adminRole } as any;
    await chat.save();
    this.gateway.broadcastSupportMessageToUser(chatId, userId, welcome);
    if (userId && Types.ObjectId.isValid(userId)) {
      try {
        await this.notifications.createNotification({ userId, type: 'message', category: 'system', title: 'FemoSpace Support agent joined', message: greeting, senderId: adminId, senderName: 'FemoSpace Support', entityType: 'chat', entityId: chatId, priority: 'high' });
      } catch (error) {
        console.error('[LiveSupport] Agent joined, but notification delivery failed:', error);
      }
    }
    return chat;
  }

  @Get(':chatId/messages')
  async getMessages(@Req() req: any, @Param('chatId') chatId: string) {
    const adminId = this.admin(req);
    const chat = await this.chats.findOne({ _id: chatId, type: { $in: ['support', 'account-center'] }, 'supportMeta.isSupport': true }).lean().exec();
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
    const chat = await this.chats.findOne({ _id: chatId, type: { $in: ['support', 'account-center'] }, 'supportMeta.isSupport': true }).exec();
    if (!chat) throw new NotFoundException('Support conversation not found');
    if (String(chat.supportMeta?.assignedAdminId || '') !== adminId && req.user.adminRole !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only the assigned support agent can reply to this conversation');
    }
    const message = await this.messages.create({ chatId, senderId: adminId, content, type: 'text', metadata: {}, status: 'sent', seenBy: [] });
    chat.hiddenFor = [];
    chat.lastMessage = { text: content, senderId: adminId, type: 'text', createdAt: new Date() } as any;
    await chat.save();
    const recipientId = chat?.participants.map((id: any) => String(id)).find((id: string) => id !== adminId);
    if (recipientId) {
      await this.chats.updateOne({ _id: chatId }, { $inc: { [`unreadCounts.${recipientId}`]: 1 } }).exec();
      this.gateway.broadcastSupportMessageToUser(chatId, recipientId, message);
    }
    else this.gateway.broadcastSupportMessage(chatId, message);
    if (recipientId) {
      try {
        await this.notifications.createNotification({ userId: recipientId, type: 'message', category: 'system', title: 'New FemoSpace Support reply', message: content.slice(0, 240), senderId: adminId, senderName: 'FemoSpace Support', entityType: 'chat', entityId: chatId, priority: 'high' });
      } catch (error) {
        console.error('[LiveSupport] Admin reply persisted and delivered, but notification failed:', error);
      }
    }
    return message;
  }


  private async finishSupportConversation(req: any, chatId: string, action: 'submit' | 'reject') {
    const adminId = this.admin(req);
    if (!Types.ObjectId.isValid(chatId)) throw new BadRequestException('Invalid support conversation');
    const chat = await this.chats.findOne({ _id: chatId, type: { $in: ['support', 'account-center'] }, 'supportMeta.isSupport': true }).exec();
    if (!chat) throw new NotFoundException('Support conversation not found');
    const isSuperAdmin = [req.user?.adminRole, req.user?.role, ...(Array.isArray(req.user?.roles) ? req.user.roles : [])].some((value: unknown) => String(value || '').trim().toUpperCase().replace(/ /g, '_') === 'SUPER_ADMIN');
    if (String(chat.supportMeta?.assignedAdminId || '') !== adminId && !isSuperAdmin) throw new ForbiddenException('Only the assigned support agent can close this conversation');
    const participantId = chat.participants.map((id: any) => String(id)).find((id: string) => id !== adminId) || String(chat.participants[0] || '');
    const systemAction = action === 'submit' ? 'support-submitted' : 'support-request-rejected';
    const user = Types.ObjectId.isValid(participantId) ? await this.users.findById(participantId).select('username profile.firstName').lean().exec() : null;
    const firstName = String(user?.profile?.firstName || user?.username || 'there').trim().split(/\s+/)[0] || 'there';
    const content = action === 'submit'
      ? `Thank you, ${firstName}, for contacting the FemoSpace support team. We hope your issue has been resolved. Have a great day!`
      : `Thank you for contacting FemoSpace Support, ${firstName}. We regret to inform you that we are unable to proceed with your request at this time—either because the support team is currently unavailable or due to an issue preventing a live connection. Have a great day!`;

    // Persist the terminal state atomically. Do not rely on assigning the
    // Mixed supportMeta object and calling save(), which can leave stale
    // assigned/live state visible to the Admin Inbox.
    const now = new Date();
    const terminalFields = action === 'submit'
      ? { 'supportMeta.status': 'resolved', 'supportMeta.liveAgentState': 'resolved', 'supportMeta.liveRequestStatus': 'resolved', 'supportMeta.liveAgentRequestCount': 0, 'supportMeta.resolution': 'submit', 'supportMeta.resolvedAt': now, 'supportMeta.resolvedBy': adminId }
      : { 'supportMeta.status': 'open', 'supportMeta.liveAgentState': 'rejected', 'supportMeta.liveRequestStatus': 'rejected', 'supportMeta.liveAgentRequestCount': 0, 'supportMeta.resolution': 'reject', 'supportMeta.rejectedAt': now, 'supportMeta.rejectedBy': adminId };
    const adminFullName = [req.user?.firstName, req.user?.lastName].map((v: any) => String(v || '').trim()).filter(Boolean).join(' ') || String(req.user?.fullName || req.user?.name || 'FemoSpace Support');
    const adminServiceNumber = String(req.user?.serviceNumber || req.user?.staff?.serviceNumber || '');
    const adminServiceType = String(req.user?.jobTitle || req.user?.department || req.user?.adminRole || req.user?.role || 'Support Agent');
    const adminRole = String(req.user?.adminRole || req.user?.role || (Array.isArray(req.user?.roles) ? req.user.roles[0] : '') || 'SUPPORT_AGENT');
    const auditEvent = { action, at: now, adminId, adminFullName, serviceNumber: adminServiceNumber, serviceType: adminServiceType };
    await this.chats.updateOne(
      { _id: chatId, type: { $in: ['support', 'account-center'] }, 'supportMeta.isSupport': true },
      {
        $set: { ...terminalFields, hiddenFor: [], lastMessage: { text: content, senderId: adminId, type: 'text', createdAt: now }, 'supportMeta.lastActionAdminName': adminFullName, 'supportMeta.lastActionAdminServiceNumber': adminServiceNumber, 'supportMeta.lastActionAdminServiceType': adminServiceType, 'supportMeta.lastActionAdminRole': adminRole },
        $push: { 'supportMeta.history': auditEvent },
        $unset: { 'supportMeta.assignedAdminId': 1 },
      },
    ).exec();

    // Always persist a fresh user-visible action message. Reusing an older
    // message with the same system tag can silently resend stale copy or leave
    // the current action invisible in the user's conversation timeline.
    const message = await this.messages.create({ chatId, senderId: adminId, content, type: 'text', metadata: { system: systemAction }, status: 'sent', seenBy: [] });
    await this.chats.updateOne(
      { _id: chatId },
      {
        $set: { lastMessage: { text: content, senderId: adminId, type: 'text', createdAt: (message as any).createdAt || now }, hiddenFor: [] },
        ...(participantId && Types.ObjectId.isValid(participantId) ? { $inc: { [`unreadCounts.${participantId}`]: 1 } } : {}),
      },
    ).exec();
    if (participantId && Types.ObjectId.isValid(participantId)) {
      this.gateway.broadcastSupportMessageToUser(chatId, participantId, message);
      try {
        await this.notifications.createNotification({ userId: participantId, type: 'message', category: 'system', title: action === 'submit' ? 'FemoSpace Support conversation completed' : 'FemoSpace Live Support request declined', message: content, senderId: adminId, senderName: 'FemoSpace Support', entityType: 'chat', entityId: chatId, priority: 'high' });
      } catch (notificationError) {
        console.error('[LiveSupport] Support action saved, but notification delivery failed', notificationError);
      }
    }
    return { success: true, chatId, status: action === 'submit' ? 'resolved' : 'open', resolution: action, message };
  }

  @Post(':chatId/confirm-completion')
  async confirmCompletion(@Req() req: any, @Param('chatId') chatId: string) {
    const adminId = this.admin(req);
    const chat = await this.chats.findOne({ _id: chatId, type: { $in: ['support', 'account-center'] }, 'supportMeta.isSupport': true }).exec();
    if (!chat) throw new NotFoundException('Support conversation not found');
    const isSuperAdmin = [req.user?.adminRole, req.user?.role, ...(Array.isArray(req.user?.roles) ? req.user.roles : [])].some((value: unknown) => String(value || '').trim().toUpperCase().replace(/ /g, '_') === 'SUPER_ADMIN');
    if (String(chat.supportMeta?.assignedAdminId || '') !== adminId && !isSuperAdmin) throw new ForbiddenException('Only the assigned support agent can update this conversation');
    if (chat.supportMeta?.liveAgentState !== 'assigned') throw new BadRequestException('Accept this support request before confirming completion');
    const participantId = chat.participants.map((id: any) => String(id)).find((id: string) => id !== adminId) || String(chat.participants[0] || '');
    const language = await this.getUserMessageLanguage(chatId, participantId);
    const content = language === 'si'
      ? 'ඔබට තවත් සහය අවශ්‍යද?'
      : language === 'ta'
        ? 'உங்களுக்கு மேலும் உதவி தேவையா?'
        : 'Do you need any further assistance?';
    const message = await this.messages.create({ chatId, senderId: adminId, content, type: 'text', metadata: { system: 'support-completion-check' }, status: 'sent', seenBy: [] });
    chat.hiddenFor = [];
    chat.lastMessage = { text: content, senderId: adminId, type: 'text', createdAt: new Date() } as any;
    chat.supportMeta = { ...(chat.supportMeta as any), completionCheckSentAt: new Date() } as any;
    await chat.save();
    if (participantId && Types.ObjectId.isValid(participantId)) {
      await this.chats.updateOne({ _id: chatId }, { $inc: { [`unreadCounts.${participantId}`]: 1 } }).exec();
    }
    this.gateway.broadcastSupportMessageToUser(chatId, participantId, message);
    if (participantId && Types.ObjectId.isValid(participantId)) {
      try { await this.notifications.createNotification({ userId: participantId, type: 'message', category: 'system', title: 'FemoSpace Support', message: content, senderId: adminId, senderName: 'FemoSpace Support', entityType: 'chat', entityId: chatId, priority: 'high' }); }
      catch (error) { console.error('[LiveSupport] Completion prompt notification failed:', error); }
    }
    return { success: true, chatId, message };
  }

  @Post(':chatId/submit-support')
  async submitSupport(@Req() req: any, @Param('chatId') chatId: string) {
    return this.finishSupportConversation(req, chatId, 'submit');
  }

  @Post(':chatId/reject')
  async rejectSupport(@Req() req: any, @Param('chatId') chatId: string) {
    return this.finishSupportConversation(req, chatId, 'reject');
  }

  @Post(':chatId/resolve')
  async resolveRequest(@Req() req: any, @Param('chatId') chatId: string) {
    const adminId = this.admin(req);
    const chat = await this.chats.findOne({ _id: chatId, type: { $in: ['support', 'account-center'] }, 'supportMeta.isSupport': true }).exec();
    if (!chat) throw new NotFoundException('Support conversation not found');
    if (String(chat.supportMeta?.assignedAdminId || '') !== adminId && req.user.adminRole !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only the assigned support agent can resolve this request');
    }
    chat.supportMeta = { ...(chat.supportMeta as any), status: 'resolved', liveRequestStatus: 'resolved', resolvedAt: new Date(), resolvedBy: adminId } as any;
    await chat.save();
    return { success: true, chatId, status: 'resolved' };
  }
}
