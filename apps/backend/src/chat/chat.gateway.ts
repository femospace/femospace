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
import { Types } from 'mongoose';
import { ChatService } from './chat.service';

@WebSocketGateway({
    cors: {
        origin: [process.env.FRONTEND_URL, 'https://femospace.space', 'https://www.femospace.space'].filter(Boolean),
        credentials: true,
    },
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
    @WebSocketServer()
    server: Server;

    private userSocketMap = new Map<string, string>();

    constructor(
        private readonly chatService: ChatService,
        private readonly jwtService: JwtService,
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
            this.userSocketMap.set(userId, client.id);
            this.server.emit('presence_update', { userId, status: 'online' });
        } catch {
            client.disconnect(true);
        }
    }

    handleDisconnect(client: Socket) {
        const userId = client.data?.userId;
        if (userId && this.userSocketMap.get(userId) === client.id) {
            this.userSocketMap.delete(userId);
            this.server.emit('presence_update', { userId, status: 'offline' });
        }
    }

    @SubscribeMessage('identify')
    handleIdentify(@ConnectedSocket() client: Socket) {
        return { status: 'ok', userId: client.data.userId };
    }

    @SubscribeMessage('join_chat')
    async handleJoinChat(@ConnectedSocket() client: Socket, @MessageBody() data: { chatId: string }) {
        await this.chatService.assertMember(data.chatId, client.data.userId);
        await client.join(data.chatId);
        return { status: 'joined', chatId: data.chatId };
    }

    @SubscribeMessage('send_message')
    async handleSendMessage(
        @ConnectedSocket() client: Socket,
        @MessageBody() data: { chatId: string; content: string; type?: string; metadata?: any }
    ) {
        const senderId = client.data.userId;
        const message = await this.chatService.sendMessage(
            senderId,
            data.chatId,
            data.content,
            data.type || 'text',
            data.metadata
        );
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
            setTimeout(async () => {
                const botReply = await this.chatService.handleSupportAIResponse(data.chatId, data.content);
                this.server.to(data.chatId).emit('new_message', botReply);
            }, 1000);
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
        const targetSocketId = this.userSocketMap.get(data.toUserId);
        if (targetSocketId) {
            this.server.to(targetSocketId).emit('incoming_call', {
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
        const targetSocketId = this.userSocketMap.get(data.toUserId);
        if (targetSocketId) {
            this.server.to(targetSocketId).emit('call_accepted', {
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
        const targetSocketId = this.userSocketMap.get(data.toUserId);
        if (targetSocketId) {
            this.server.to(targetSocketId).emit('call_ended', { chatId: data.chatId });
        }
    }
}
