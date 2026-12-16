import {
    WebSocketGateway,
    WebSocketServer,
    SubscribeMessage,
    OnGatewayConnection,
    OnGatewayDisconnect,
    MessageBody,
    ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../users/schemas/user.schema';
import { Chat, ChatDocument, Message, MessageDocument } from './schemas/chat.schema';
import { ChatService } from './chat.service';

@WebSocketGateway({
    cors: {
        origin: [process.env.FRONTEND_URL, 'https://femospace.space', 'https://www.femospace.space', 'https://femospace-admin.pages.dev'].filter(Boolean),
        credentials: true,
    },
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
    @WebSocketServer()
    server: Server;

    private userSocketMap = new Map<string, Set<string>>();

    constructor(
        private readonly chatService: ChatService,
        private readonly jwtService: JwtService,
        @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
        @InjectModel(Chat.name) private readonly chatModel: Model<ChatDocument>,
        @InjectModel(Message.name) private readonly messageModel: Model<MessageDocument>,
    ) { }

    async handleConnection(client: Socket) {
        const authorization = client.handshake.headers.authorization;
        const headerToken = typeof authorization === 'string' && authorization.startsWith('Bearer ')
            ? authorization.slice(7)
            : undefined;
        const token = client.handshake.auth?.token || headerToken;
        if (typeof token !== 'string' || !token) {
            client.disconnect(true);
            return;
        }
        try {
            const payload = await this.jwtService.verifyAsync(token);
            const userId = payload?.sub;
            if (typeof userId !== 'string' || !Types.ObjectId.isValid(userId)) {
                client.disconnect(true);
                return;
            }
            client.data.userId = userId;
            client.data.adminRole = payload?.adminRole || null;
            // Refresh persisted activity as soon as an authenticated socket connects.
            await this.userModel.updateOne({ _id: userId }, { $set: { lastSeenAt: new Date() } }).exec();
            const sockets = this.userSocketMap.get(userId) || new Set<string>();
            sockets.add(client.id);
            this.userSocketMap.set(userId, sockets);
            client.emit('presence_snapshot', { onlineUserIds: Array.from(this.userSocketMap.keys()) });
            this.server.emit('presence_update', { userId, status: 'online' });
        } catch {
            client.disconnect(true);
        }
    }

    handleDisconnect(client: Socket) {
        const userId = client.data?.userId;
        if (userId) {
            const sockets = this.userSocketMap.get(userId);
            sockets?.delete(client.id);
            if (sockets && sockets.size > 0) return;
            this.userSocketMap.delete(userId);
            const lastSeenAt = new Date();
            void this.userModel.updateOne({ _id: userId }, { $set: { lastSeenAt } }).exec().then(() => {
                this.server.emit('presence_update', { userId, status: 'offline', lastSeenAt: lastSeenAt.toISOString() });
            }).catch(error => console.error('Failed to persist user lastSeenAt:', error));
        }
    }

    @SubscribeMessage('presence_heartbeat')
    async handlePresenceHeartbeat(@ConnectedSocket() client: Socket) {
        const userId = client.data?.userId;
        if (!userId || !Types.ObjectId.isValid(userId)) return { status: 'unauthorized' };
        const lastSeenAt = new Date();
        await this.userModel.updateOne({ _id: userId }, { $set: { lastSeenAt } }).exec();
        return { status: 'ok', lastSeenAt: lastSeenAt.toISOString() };
    }

    broadcastSupportMessage(chatId: string, message: any) {
        if (this.server) this.server.to(chatId).emit('new_message', message);
    }

    @SubscribeMessage('identify')
    handleIdentify(@ConnectedSocket() client: Socket) {
        return { status: 'ok', userId: client.data.userId };
    }

    @SubscribeMessage('join_chat')
    async handleJoinChat(@ConnectedSocket() client: Socket, @MessageBody() data: { chatId: string }) {
        if (client.data.adminRole) {
            const chat = await this.chatModel.findById(data.chatId).select('type supportMeta').lean().exec();
            const roleAllowed = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'MANAGER_1', 'MANAGER_2', 'CEO', 'SUPPORT_AGENT'].includes(client.data.adminRole);
            const assigned = String(chat?.supportMeta?.assignedAdminId || chat?.supportMeta?.initiatedByAdminId || '') === String(client.data.userId);
            if (!chat || !roleAllowed || !(['support', 'account-center'].includes(chat.type)) || (!assigned && client.data.adminRole !== 'SUPER_ADMIN')) {
                return { status: 'forbidden' };
            }
        } else {
            await this.chatService.assertMember(data.chatId, client.data.userId);
        }
        await client.join(data.chatId);
        return { status: 'joined', chatId: data.chatId };
    }

    @SubscribeMessage('send_message')
    async handleSendMessage(
        @ConnectedSocket() client: Socket,
        @MessageBody() data: { chatId: string; content: string; type?: string; metadata?: any }
    ) {
        const senderId = client.data.userId;
        let message: any;
        if (client.data.adminRole) {
            const chat = await this.chatModel.findById(data.chatId).exec();
            const roleAllowed = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'MANAGER_1', 'MANAGER_2', 'CEO', 'SUPPORT_AGENT'].includes(client.data.adminRole);
            const assigned = String(chat?.supportMeta?.assignedAdminId || chat?.supportMeta?.initiatedByAdminId || '') === String(senderId);
            if (!chat || !roleAllowed || !(['support', 'account-center'].includes(chat.type)) || (!assigned && client.data.adminRole !== 'SUPER_ADMIN')) {
                return { status: 'forbidden' };
            }
            const content = String(data.content || '').trim();
            if (!content || content.length > 5000) return { status: 'invalid_message' };
            message = await this.messageModel.create({ chatId: data.chatId, senderId, content, type: data.type || 'text', metadata: data.metadata || {}, status: 'sent', seenBy: [] });
            chat.lastMessage = { text: content, senderId, type: data.type || 'text', createdAt: new Date() } as any;
            await chat.save();
        } else {
            message = await this.chatService.sendMessage(
                senderId,
                data.chatId,
                data.content,
                data.type || 'text',
                data.metadata
            );
        }
        const chat = await this.chatService.getChatById(data.chatId);
        const recipientIds = (chat?.participants || []).map((id: any) => String(id)).filter((id: string) => id !== senderId);
        const joinedSockets = await this.server.in(data.chatId).fetchSockets();
        const recipientIsViewingChat = joinedSockets.some((socket: any) => recipientIds.includes(String(socket.data?.userId || '')));
        if (recipientIsViewingChat) {
            const receipt = await this.chatService.markDelivered(data.chatId, String(message._id), String(joinedSockets.find((socket: any) => recipientIds.includes(String(socket.data?.userId || '')))?.data?.userId));
            if (receipt) Object.assign(message, { status: 'delivered' });
        }
        this.server.to(data.chatId).emit('new_message', message);


        if (chat && chat.type === 'support' && !chat.supportMeta?.assignedAdminId) {
            const currentUserMessageCount = await this.messageModel.countDocuments({ chatId: data.chatId, senderId });
            const userText = String(data.content || '');
            const sinhala = /[\\u0D80-\\u0DFF]/.test(userText);
            const tamil = /[\\u0B80-\\u0BFF]/.test(userText);
            const isAwaitingTopic = chat.supportMeta?.liveAgentState === 'awaiting_topic';

            if (isAwaitingTopic) {
                await this.chatModel.updateOne({ _id: data.chatId }, { $set: {
                    'supportMeta.liveAgentState': 'queued',
                    'supportMeta.status': 'pending',
                    'supportMeta.liveAgentTopic': userText.slice(0, 500),
                    'supportMeta.liveAgentRequestedAt': new Date(),
                    'supportMeta.isSupport': true,
                } }).exec();
                const waitingText = sinhala
                    ? 'හරි, මෙම චැට් එකේ රැඳී සිටින්න. අපගේ නිලධාරියෙකු ඔබ සමඟ සම්බන්ධ වන තෙක් කරුණාකර රැඳී සිටින්න.'
                    : tamil
                        ? 'சரி, எங்கள் ஆதரவு அதிகாரி உங்களைத் தொடர்புகொள்ளும் வரை இந்த அரட்டையில் காத்திருக்கவும்.'
                        : 'Alright, please stay in this chat while a FemoSpace support agent joins you.';
                const botReply = await this.chatService.sendMessage('system_support_bot', data.chatId, waitingText, 'text');
                this.server.to(data.chatId).emit('new_message', botReply);
            } else if (currentUserMessageCount === 3) {
                await this.chatModel.updateOne({ _id: data.chatId }, { $set: {
                    'supportMeta.liveAgentState': 'awaiting_topic',
                    'supportMeta.status': 'open',
                    'supportMeta.isSupport': true,
                } }).exec();
                const question = sinhala
                    ? 'ඔබට කුමන දෙයක් සම්බන්ධවද සහය අවශ්‍ය? කරුණාකර විස්තර කරන්න.'
                    : tamil
                        ? 'எந்த விஷயத்தில் உங்களுக்கு உதவி தேவை? தயவுசெய்து விவரிக்கவும்.'
                        : 'What do you need help with? Please tell us a little more.';
                const botReply = await this.chatService.sendMessage('system_support_bot', data.chatId, question, 'text');
                this.server.to(data.chatId).emit('new_message', botReply);
            } else {
                setTimeout(async () => {
                    const botReply = await this.chatService.handleSupportAIResponse(data.chatId, data.content);
                    this.server.to(data.chatId).emit('new_message', botReply);
                }, 1000);
            }
        }
        return message;
    }

    @SubscribeMessage('typing')
    async handleTyping(
        @ConnectedSocket() client: Socket,
        @MessageBody() data: { chatId: string; isTyping: boolean }
    ) {
        await this.chatService.assertMember(data.chatId, client.data.userId);
        client.to(data.chatId).emit('user_typing', {
            chatId: data.chatId,
            userId: client.data.userId,
            isTyping: Boolean(data.isTyping),
        });
    }

    @SubscribeMessage('call_user')
    async handleCallUser(
        @ConnectedSocket() client: Socket,
        @MessageBody() data: { toUserId: string; chatId: string; type: 'voice' | 'video'; signal: any }
    ) {
        const fromUserId = client.data.userId;
        await this.chatService.assertCallParticipants(data.chatId, fromUserId, data.toUserId);
        const targetSocketIds = this.userSocketMap.get(data.toUserId);
        if (targetSocketIds?.size) {
            this.server.to(Array.from(targetSocketIds)).emit('incoming_call', {
                fromUserId,
                chatId: data.chatId,
                type: data.type,
                signal: data.signal,
            });
        }
    }

    @SubscribeMessage('answer_call')
    async handleAnswerCall(
        @ConnectedSocket() client: Socket,
        @MessageBody() data: { toUserId: string; chatId: string; signal: any }
    ) {
        await this.chatService.assertCallParticipants(data.chatId, client.data.userId, data.toUserId);
        const targetSocketIds = this.userSocketMap.get(data.toUserId);
        if (targetSocketIds?.size) {
            this.server.to(Array.from(targetSocketIds)).emit('call_accepted', {
                fromUserId: client.data.userId,
                chatId: data.chatId,
                signal: data.signal,
            });
        }
    }

    @SubscribeMessage('end_call')
    async handleEndCall(
        @ConnectedSocket() client: Socket,
        @MessageBody() data: { chatId: string; toUserId: string }
    ) {
        await this.chatService.assertCallParticipants(data.chatId, client.data.userId, data.toUserId);
        const targetSocketIds = this.userSocketMap.get(data.toUserId);
        if (targetSocketIds?.size) {
            this.server.to(Array.from(targetSocketIds)).emit('call_ended', { chatId: data.chatId });
        }
    }
}
