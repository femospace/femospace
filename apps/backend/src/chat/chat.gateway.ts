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

    // Final support messages must reach the user even if their socket has not
    // joined the chat room yet. Persisting in MongoDB remains the source of truth.
    broadcastSupportMessageToUser(chatId: string, userId: string, message: any) {
        if (!this.server) return;
        this.server.to(chatId).emit('new_message', message);
        const socketIds = this.userSocketMap.get(String(userId));
        if (socketIds?.size) this.server.to(Array.from(socketIds)).emit('new_message', message);
    }

    private scheduleLiveAgentTopicExpiry(chatId: string, expiresAt: Date) {
        const timer: any = setTimeout(async () => {
            try {
                const result = await this.chatModel.updateOne(
                    { _id: chatId, 'supportMeta.liveAgentState': 'awaiting_topic', 'supportMeta.liveAgentTopicExpiresAt': expiresAt },
                    {
                        $set: { 'supportMeta.liveAgentRequestCount': 0, 'supportMeta.status': 'open' },
                        $unset: {
                            'supportMeta.liveAgentState': 1,
                            'supportMeta.liveAgentTopic': 1,
                            'supportMeta.liveAgentRequestedAt': 1,
                            'supportMeta.liveAgentTopicExpiresAt': 1,
                        },
                    },
                ).exec();
                if (result.modifiedCount) console.info('[LiveSupport] Topic prompt expired after 60 seconds:', chatId);
            } catch (error) {
                console.error('[LiveSupport] Topic expiry cleanup failed:', error);
            }
        }, 60_000);
        if (typeof timer.unref === 'function') timer.unref();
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
        let chat = await this.chatService.getChatById(data.chatId);
        // A user reply after Submit/Reject starts a fresh AI-assisted exchange in
        // the same support thread. Clear terminal/live-agent metadata before routing.
        const currentSupportMeta: any = chat?.supportMeta || {};
        if (chat && !client.data.adminRole && ['support', 'account-center'].includes(chat.type) &&
            (currentSupportMeta.status === 'resolved' || currentSupportMeta.liveAgentState === 'resolved' ||
             currentSupportMeta.liveAgentState === 'rejected' || ['submit', 'reject'].includes(String(currentSupportMeta.resolution || '')))) {
            await this.chatModel.updateOne({ _id: data.chatId }, {
                $set: {
                    'supportMeta.status': 'open',
                    'supportMeta.liveAgentState': 'idle',
                    'supportMeta.liveRequestStatus': 'open',
                    'supportMeta.liveAgentRequestCount': 0,
                    'supportMeta.isSupport': true,
                },
                $unset: {
                    'supportMeta.resolution': 1, 'supportMeta.resolvedAt': 1, 'supportMeta.resolvedBy': 1,
                    'supportMeta.rejectedAt': 1, 'supportMeta.rejectedBy': 1,
                    'supportMeta.assignedAdminId': 1, 'supportMeta.assignedAt': 1,
                },
            }).exec();
            chat = await this.chatService.getChatById(data.chatId);
        }
        const recipientIds = (chat?.participants || []).map((id: any) => String(id)).filter((id: string) => id !== senderId);
        const joinedSockets = await this.server.in(data.chatId).fetchSockets();
        const recipientIsViewingChat = joinedSockets.some((socket: any) => recipientIds.includes(String(socket.data?.userId || '')));
        if (recipientIsViewingChat) {
            const receipt = await this.chatService.markDelivered(data.chatId, String(message._id), String(joinedSockets.find((socket: any) => recipientIds.includes(String(socket.data?.userId || '')))?.data?.userId));
            if (receipt) Object.assign(message, { status: 'delivered' });
        }
        this.server.to(data.chatId).emit('new_message', message);


        if (chat && ['support', 'account-center'].includes(chat.type)) {
            console.info('[SupportChat] Incoming message routing', {
                chatId: data.chatId,
                chatType: chat.type,
                userId: senderId,
                messageType: data.type || 'text',
                liveAgentState: chat.supportMeta?.liveAgentState || 'none',
                hasAssignedAdmin: Boolean(chat.supportMeta?.assignedAdminId),
            });
            const userText = String(data.content || '').trim();
            const normalizedText = userText.toLowerCase();
            const sinhala = /[\u0D80-\u0DFF]/.test(userText);
            const tamil = /[\u0B80-\u0BFF]/.test(userText);
            let isAwaitingTopic = chat.supportMeta?.liveAgentState === 'awaiting_topic';
            if (isAwaitingTopic) {
                const expiresAt = chat.supportMeta?.liveAgentTopicExpiresAt
                    ? new Date(chat.supportMeta.liveAgentTopicExpiresAt)
                    : new Date(new Date(chat.supportMeta?.liveAgentRequestedAt || 0).getTime() + 60_000);
                if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
                    await this.chatModel.updateOne(
                        { _id: data.chatId, 'supportMeta.liveAgentState': 'awaiting_topic' },
                        {
                            $set: { 'supportMeta.liveAgentRequestCount': 0, 'supportMeta.status': 'open' },
                            $unset: {
                                'supportMeta.liveAgentState': 1,
                                'supportMeta.liveAgentTopic': 1,
                                'supportMeta.liveAgentRequestedAt': 1,
                                'supportMeta.liveAgentTopicExpiresAt': 1,
                            },
                        },
                    ).exec();
                    isAwaitingTopic = false;
                    console.info('[LiveSupport] Expired topic prompt reset on next message:', data.chatId);
                }
            }
            const isQueuedOrAssigned = ['queued', 'assigned'].includes(String(chat.supportMeta?.liveAgentState || ''));
            // Recognize natural requests for a human representative across common wording.
            const isLiveAgentRequest =
                /\b(live\s*agent|human\s*agent|human\s*support|real\s*person|real\s*human|talk\s*(to|with)\s*(a\s*)?(person|human|agent|representative|rep)|speak\s*(to|with)\s*(a\s*)?(person|human|agent|representative|rep)|talk\s*(to|with)\s*support|speak\s*(to|with)\s*support|connect\s*me\s*(to|with)\s*(a\s*)?(person|human|agent|representative|support)|contact\s*support|customer\s*(care|service)\s*(agent|representative)|support\s*(agent|representative|staff)|human\s*representative|someone\s*from\s*support|actual\s*person|talk\s*to\s*someone|need\s*an?\s*(agent|representative|operator)|want\s*an?\s*(agent|representative)|agent\s*please|speak\s*to\s*a?\s*human|live\s*support)\b/i.test(normalizedText)
                || /(ලයිව්\s*ඒජන්ට්|live\s*agen|සජීවී\s*(සහාය|සහය|නිලධාරී|උදව්)|සජීවී\s*සහාය\s*(නිලධාරී|සේවාව|කණ්ඩායම)|සහාය\s*(නිලධාරී|නිලධාරිය|කණ්ඩායම|කාර්ය\s*මණ්ඩලය)|නිලධාරියෙකු?\s*(සම්බන්ධ|කතා|ලබා)|නිලධාරියෙක්\s*(එක්ක|සමඟ)|කෙනෙක්\s*(එක්ක|සමඟ)\s*කතා|මනුස්සයෙක්\s*(එක්ක|සමඟ)|මට\s*කෙනෙක්\s*(ඕන|අවශ්‍ය|සම්බන්ධ)|මට\s*(සහාය|support)\s*නිලධාරියෙක්\s*(ඕන|අවශ්‍ය)|සජීවී\s*සහය\s*සේවාව|support\s*team\s*එකට\s*(කතා|සම්බන්ධ)|support\s*officer)/i.test(userText)
                || /(நேரடி\s*முகவர்|மனித\s*முகவர்|ஆதரவு\s*அதிகாரி|வாடிக்கையாளர்\s*(சேவை|பராமரிப்பு)\s*பிரதிநிதி|ஒரு\s*மனிதரிடம்\s*பேச|ஒருவரிடம்\s*பேச|நேரடி\s*ஆதரவு|ஆதரவு\s*குழுவிடம்\s*பேச)/i.test(userText);

            if (isAwaitingTopic) {
                const queued = await this.chatModel.findOneAndUpdate(
                    { _id: data.chatId, 'supportMeta.liveAgentState': 'awaiting_topic' },
                    { $set: {
                        'supportMeta.liveAgentState': 'queued',
                        'supportMeta.status': 'pending',
                        'supportMeta.liveAgentTopic': userText.slice(0, 500),
                        'supportMeta.liveAgentRequestedAt': new Date(),
                        'supportMeta.liveRequestStatus': 'queued',
                        'supportMeta.isSupport': true,
                    },
                    $unset: {
                        'supportMeta.resolution': 1,
                        'supportMeta.rejectedAt': 1,
                        'supportMeta.rejectedBy': 1,
                        'supportMeta.resolvedAt': 1,
                        'supportMeta.resolvedBy': 1,
                        'supportMeta.assignedAdminId': 1,
                        'supportMeta.assignedAt': 1,
                        'supportMeta.agentJoinedAt': 1,
                        'supportMeta.assignedAdminName': 1,
                        'supportMeta.assignedAdminRole': 1,
                        'supportMeta.agentFirstName': 1,
                    },
                },
                    { new: true },
                ).exec();
                if (queued) {
                    const waitingText = sinhala
                        ? 'හරි මෙම චැට් එකේ රැඳී සිටින්න සම්බන්ධ වන තෙක්'
                        : tamil
                            ? 'சரி, உங்களைத் தொடர்புகொள்ளும் வரை இந்த அரட்டையில் காத்திருக்கவும்.'
                            : 'Alright, please stay in this chat until a support agent joins.';
                    let botReply: any;
                    try {
                        botReply = await this.chatService.sendMessage('system_support_bot', data.chatId, waitingText, 'text');
                    } catch (deliveryError) {
                        console.error('[LiveSupport] Request queued but waiting message service failed:', deliveryError);
                        botReply = await this.messageModel.create({
                            chatId: data.chatId, senderId: 'system_support_bot', content: waitingText,
                            type: 'text', metadata: { system: 'live-agent-queued' }, status: 'sent', seenBy: [],
                        });
                        await this.chatModel.updateOne({ _id: data.chatId }, { $set: {
                            lastMessage: { text: waitingText, senderId: 'system_support_bot', type: 'text', createdAt: new Date() },
                        } }).exec();
                    }
                    console.info('[LiveSupport] Topic received and queued:', data.chatId);
                    this.broadcastSupportMessageToUser(data.chatId, senderId, botReply);
                }
            } else if (isQueuedOrAssigned) {
                // Suppress AI fallback while a live agent request is queued or assigned.
                console.info('[SupportChat] AI reply intentionally paused for live-agent handoff:', data.chatId);
            } else if (isLiveAgentRequest) {
                // The state checks above already route awaiting-topic and queued/assigned
                // chats. Do not repeat the old $nin guard here: a stale state value or
                // legacy metadata could make findOneAndUpdate return null, resetting the
                // local count to zero and sending the same reminder forever.
                const updated = await this.chatModel.findOneAndUpdate(
                    { _id: data.chatId },
                    { $inc: { 'supportMeta.liveAgentRequestCount': 1 }, $set: { 'supportMeta.isSupport': true } },
                    { new: true },
                ).exec();
                const requestCount = Number(updated?.supportMeta?.liveAgentRequestCount || 0);
                if (requestCount >= 3) {
                    const topicExpiresAt = new Date(Date.now() + 60_000);
                    await this.chatModel.updateOne({ _id: data.chatId }, { $set: {
                        'supportMeta.liveAgentState': 'awaiting_topic',
                        'supportMeta.status': 'open',
                        'supportMeta.liveAgentTopicExpiresAt': topicExpiresAt,
                    } }).exec();
                    this.scheduleLiveAgentTopicExpiry(data.chatId, topicExpiresAt);
                    const question = 'What assistance do you need?';
                    let botReply: any;
                    try {
                        botReply = await this.chatService.sendMessage('system_support_bot', data.chatId, question, 'text');
                    } catch (error) {
                        console.error('[LiveSupport] Could not send topic question through chat service:', error);
                        botReply = await this.messageModel.create({
                            chatId: data.chatId, senderId: 'system_support_bot', content: question,
                            type: 'text', metadata: { system: 'live-agent-topic-question' }, status: 'sent', seenBy: [],
                        });
                        await this.chatModel.updateOne({ _id: data.chatId }, { $set: {
                            lastMessage: { text: question, senderId: 'system_support_bot', type: 'text', createdAt: new Date() },
                        } }).exec();
                    }
                    this.broadcastSupportMessageToUser(data.chatId, senderId, botReply);
                } else {
                    const reminder = sinhala
                        ? 'ඔබගේ Live Agent ඉල්ලීම සටහන් කළා. Live Agent වෙත යොමු වීමට ඉල්ලීම තුන්වන වරටත් කරන්න.'
                        : tamil
                            ? 'உங்கள் நேரடி முகவர் கோரிக்கை பதிவு செய்யப்பட்டது. மூன்றாவது முறையாகக் கோரியதும் முகவருடன் இணைக்கப்படும்.'
                            : 'Your live-agent request has been noted. The handoff will begin on your third live-agent request.';
                    let botReply: any;
                    try {
                        botReply = await this.chatService.sendMessage('system_support_bot', data.chatId, reminder, 'text');
                    } catch (error) {
                        console.error('[LiveSupport] Could not send request reminder:', error);
                        botReply = await this.messageModel.create({
                            chatId: data.chatId, senderId: 'system_support_bot', content: reminder,
                            type: 'text', metadata: { system: 'live-agent-request-reminder' }, status: 'sent', seenBy: [],
                        });
                        await this.chatModel.updateOne({ _id: data.chatId }, { $set: {
                            lastMessage: { text: reminder, senderId: 'system_support_bot', type: 'text', createdAt: new Date() },
                        } }).exec();
                    }
                    this.broadcastSupportMessageToUser(data.chatId, senderId, botReply);
                }
            } else if (['support', 'account-center'].includes(chat.type) && (chat.type === 'account-center' || chat.supportMeta?.channel === 'account-center' || String(chat.name || '').trim().toLowerCase() === 'femospace account center' || (chat.supportMeta?.liveAgentState !== 'resolved' && chat.supportMeta?.status !== 'resolved'))) {
                // A submitted/rejected live-support conversation is closed. Do not silently
                // restart the AI conversation in the same thread after the final message.
                // Users can still request a fresh live-agent handoff explicitly above.
                // Run AI response independently from the user's send acknowledgement, but
                // always persist and deliver a safe fallback if a provider or service call fails.
                setTimeout(async () => {
                    try {
                        console.info('[SupportChat] Starting sequential AI response:', data.chatId);
                        // The ChatService tries Gemini -> Groq -> OpenRouter sequentially.
                        // Do not race it with a shorter timeout: that would emit a second
                        // fallback while a later provider is still generating its answer.
                        const botReply = await this.chatService.handleSupportAIResponse(data.chatId, data.content);
                        this.broadcastSupportMessageToUser(data.chatId, senderId, botReply);
                    } catch (error) {
                        console.error('[SupportChat] AI reply failed; sending fallback:', error);
                        try {
                            const fallback = await this.chatService.sendMessage(
                                'system_support_bot',
                                data.chatId,
                                Array.from(String(data.content || '')).some((char) => { const code = char.charCodeAt(0); return code >= 0x0D80 && code <= 0x0DFF; })
                                    ? 'ඔබගේ පණිවිඩය ලැබුණා. දැනට ස්වයංක්‍රීය පිළිතුරු සේවාවට සම්බන්ධ වීමට නොහැකියි. කරුණාකර Live Agent සහාය ඉල්ලන්න.'
                                    : 'Your message was received, but automated support is temporarily unavailable. Please request a Live Agent.',
                                'text',
                            );
                            this.broadcastSupportMessageToUser(data.chatId, senderId, fallback);
                        } catch (fallbackError) {
                            console.error('[SupportChat] Could not persist or deliver fallback reply:', fallbackError);
                        }
                    }
                }, 500);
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
