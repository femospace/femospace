import { Injectable, OnModuleInit, ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Chat, ChatDocument, Message } from './schemas/chat.schema';
import { AISession, AISessionDocument } from './schemas/ai-session.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { User, UserDocument } from '../users/schemas/user.schema';

@Injectable()
export class ChatService implements OnModuleInit {
    constructor(
        @InjectModel(Chat.name) private chatModel: Model<ChatDocument>,
        @InjectModel(Message.name) private messageModel: Model<Message>,
        @InjectModel(AISession.name) private aiSessionModel: Model<AISessionDocument>,
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        private notificationsService: NotificationsService,
    ) { }

    async onModuleInit() {
        const chatCount = await this.chatModel.countDocuments();
        if (chatCount === 0) {
            // Seed with proper ObjectIds if possible, or just leave empty for now
            // since we don't have user IDs handy here.
        }
    }

    async getChats(userId: string) {
        return this.chatModel.find({ participants: new Types.ObjectId(userId), hiddenFor: { $ne: userId } })
            .sort({ updatedAt: -1 })
            .populate('participants', 'username femoId lastSeenAt createdAt profile.firstName profile.lastName profile.avatarUrl isVip vipExpiresAt isCreatorCertified')
            .exec();
    }

    async updateChatSetting(userId: string, chatId: string, key: string, value: any) {
        const allowed = ['muted', 'pinned', 'archived'];
        if (!allowed.includes(key)) throw new BadRequestException('Unsupported chat setting');
        await this.assertMember(chatId, userId);
        await this.chatModel.updateOne({ _id: chatId }, { $set: { [`userSettings.${userId}.${key}`]: Boolean(value) } }).exec();
        return { success: true, key, value: Boolean(value) };
    }

    async deleteChatForMe(userId: string, chatId: string) {
        await this.assertMember(chatId, userId);
        await this.chatModel.updateOne({ _id: chatId }, { $addToSet: { hiddenFor: userId } }).exec();
        return { success: true, scope: 'me' };
    }

    async clearChatForMe(userId: string, chatId: string) {
        await this.assertMember(chatId, userId);
        await this.messageModel.updateMany({ chatId, hiddenFor: { $ne: userId } }, { $addToSet: { hiddenFor: userId } }).exec();
        return { success: true, scope: 'me' };
    }

    async setChatBlock(userId: string, chatId: string, blocked: boolean) {
        const chat = await this.assertMember(chatId, userId);
        if (chat.type !== 'direct') throw new BadRequestException('Blocking is available for direct chats only');
        const otherId = chat.participants.map((id: any) => String(id)).find((id: string) => id !== userId);
        if (!otherId) throw new BadRequestException('Other participant not found');
        const pair = `${userId}:${otherId}`;
        await this.chatModel.updateOne({ _id: chatId }, blocked
            ? { $addToSet: { blockedBy: pair } }
            : { $pull: { blockedBy: pair } }).exec();
        return { success: true, blocked };
    }

    async getChatById(chatId: string) {
        return this.chatModel.findById(chatId).exec();
    }

    async assertMember(chatId: string, userId: string) {
        if (!Types.ObjectId.isValid(chatId) || !Types.ObjectId.isValid(userId)) throw new BadRequestException('Invalid chat or user identifier');
        const chat = await this.chatModel.findOne({ _id: chatId, participants: new Types.ObjectId(userId) }).exec();
        if (!chat) throw new NotFoundException('Chat not found or access denied');
        return chat;
    }

    async assertCallParticipants(chatId: string, userId: string, targetUserId: string) {
        if (![chatId, userId, targetUserId].every(Types.ObjectId.isValid)) throw new BadRequestException('Invalid call participant or chat identifier');
        const chat = await this.chatModel.findOne({ _id: chatId, participants: { $all: [new Types.ObjectId(userId), new Types.ObjectId(targetUserId)] } }).select('_id').exec();
        if (!chat) throw new NotFoundException('Both call participants must belong to the chat');
        return true;
    }

    async createChat(userId: string, data: { participants: string[], type?: string, name?: string, supportMeta?: any }) {
        const participantIds = data.participants.map(id => new Types.ObjectId(id));
        const uId = new Types.ObjectId(userId);

        if (!participantIds.some(id => id.equals(uId))) {
            participantIds.push(uId);
        }

        if (data.type === 'direct' || !data.type) {
            const existing = await this.chatModel.findOne({
                type: 'direct',
                participants: { $all: participantIds, $size: 2 }
            });
            if (existing) return existing;
        }

        if (data.type === 'support') {
            const existing = await this.chatModel.findOne({
                type: 'support',
                participants: { $in: [uId] },
                "supportMeta.status": { $in: ['open', 'pending'] }
            });
            if (existing) return existing;
        }

        return this.chatModel.create({
            ...data,
            participants: participantIds,
            admins: [userId]
        });
    }

    async createSupportChat(userId: string) {
        return this.createChat(userId, {
            participants: [userId],
            type: 'support',
            name: 'Femo Support Bot',
            supportMeta: {
                isSupport: true,
                status: 'open',
                createdFrom: 'system'
            }
        });
    }

    async handleSupportAIResponse(chatId: string, content: string) {
        const aiResponse = `I'm the Femo Support Assistant. You said: "${content}". A human admin will assist you shortly if needed.`;
        return this.sendMessage('system_support_bot', chatId, aiResponse, 'text');
    }

    async markAsSeen(userId: string, chatId: string) {
        if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(chatId)) throw new BadRequestException('Invalid chat or user identifier');
        const chat = await this.chatModel.findOne({ _id: chatId, participants: new Types.ObjectId(userId) }).select('_id').exec();
        if (!chat) throw new NotFoundException('Chat not found or access denied');
        await this.chatModel.findByIdAndUpdate(chatId, {
            $set: { [`unreadCounts.${userId}`]: 0 }
        });
        await this.messageModel.updateMany(
            { chatId, senderId: { $ne: userId }, seenBy: { $ne: userId } },
            { $addToSet: { seenBy: userId }, $set: { status: 'seen' } }
        );
    }

    async markDelivered(chatId: string, messageId: string, recipientId: string) {
        if (![chatId, messageId, recipientId].every(Types.ObjectId.isValid)) throw new BadRequestException('Invalid delivery receipt identifiers');
        await this.assertMember(chatId, recipientId);
        return this.messageModel.findOneAndUpdate(
            { _id: messageId, chatId, senderId: { $ne: recipientId }, status: { $ne: 'seen' } },
            { $set: { status: 'delivered' } },
            { new: true }
        ).exec();
    }

    async getMessages(userId: string, chatId: string, limit: number = 50) {
        if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(chatId)) throw new BadRequestException('Invalid chat or user identifier');
        const chat = await this.chatModel.findOne({ _id: chatId, participants: new Types.ObjectId(userId) }).select('_id').exec();
        if (!chat) throw new NotFoundException('Chat not found or access denied');
        const safeLimit = Number.isFinite(Number(limit)) ? Math.min(100, Math.max(1, Math.floor(Number(limit)))) : 50;
        return this.messageModel.find({ chatId, hiddenFor: { $ne: userId } }).sort({ createdAt: -1 }).limit(safeLimit).exec();
    }

    async sendMessage(senderId: string, chatId: string, content: string, type: string = 'text', metadata: any = {}) {
        if (senderId === 'system_support_bot') {
            const supportChat = await this.chatModel.findOne({ _id: chatId, type: 'support' }).select('_id').exec();
            if (!supportChat) throw new NotFoundException('Support chat not found');
        } else {
            await this.assertMember(chatId, senderId);
        }
        const chatForSend = await this.chatModel.findById(chatId).select('participants blockedBy').exec();
        if (senderId !== 'system_support_bot' && chatForSend?.blockedBy?.some((pair: string) => pair.endsWith(':' + senderId))) throw new ForbiddenException('You are blocked by this user');
        const message = await this.messageModel.create({
            chatId,
            senderId,
            content,
            type,
            metadata,
            status: 'sent'
        });

        const chat = await this.chatModel.findById(chatId).select('participants').exec();
        const unreadIncrement: Record<string, number> = {};
        for (const participantId of (chat?.participants || [])) {
            const recipientId = String(participantId);
            if (recipientId !== senderId) unreadIncrement[`unreadCounts.${recipientId}`] = 1;
        }
        await this.chatModel.findByIdAndUpdate(chatId, {
            $set: {
                lastMessage: {
                    text: type === 'text' ? content : `Sent a ${type}`,
                    senderId,
                    type,
                    createdAt: new Date(),
                },
                updatedAt: new Date(),
            },
            ...(Object.keys(unreadIncrement).length ? { $inc: unreadIncrement } : {}),
        });

        if (senderId !== 'system_support_bot' && Object.keys(unreadIncrement).length) {
            const sender = Types.ObjectId.isValid(senderId)
                ? await this.userModel.findById(senderId).select('username profile').lean().exec()
                : null;
            const senderName = [sender?.profile?.firstName, sender?.profile?.lastName].filter(Boolean).join(' ') || sender?.username || 'Femo Space member';
            const preview = type === 'text' ? String(content || '').slice(0, 100) : `Sent a ${type}`;
            await this.notificationsService.createMany(Object.keys(unreadIncrement).map(path => {
                const recipientId = path.replace('unreadCounts.', '');
                return {
                    userId: recipientId, type: 'message', category: 'social', title: 'New message',
                    message: `${senderName}: ${preview}`, senderId, senderName, senderUsername: sender?.username,
                    senderAvatarUrl: sender?.profile?.avatarUrl, entityType: 'chat', entityId: chatId, priority: 'medium' as const,
                };
            }));
        }

        return message;
    }

    async getOrCreateAISession(userId: string, mode: string = 'casual') {
        let session = await this.aiSessionModel.findOne({ userId, mode }).exec();
        if (!session) {
            session = await this.aiSessionModel.create({ userId, mode, history: [] });
        }
        return session;
    }

    async chatWithAI(userId: string, mode: string, message: string) {
        const session = await this.getOrCreateAISession(userId, mode);

        // In a real app, integrate with AI API here
        const aiResponse = `I am your Femo AI ${mode} assistant. You said: "${message}". How can I help you further?`;

        session.history.push({ role: 'user', content: message, timestamp: new Date() });
        session.history.push({ role: 'assistant', content: aiResponse, timestamp: new Date() });

        await session.save();
        return { response: aiResponse, session };
    }

    async addParticipant(chatId: string, userId: string, targetUserId: string) {
        const chat = await this.chatModel.findById(chatId);
        if (!chat) throw new Error('Chat not found');
        if (chat.type !== 'group' || !chat.admins.some((admin: any) => admin.toString() === userId)) throw new ForbiddenException('Only group admins can add participants');

        await this.chatModel.findByIdAndUpdate(chatId, {
            $addToSet: { participants: new Types.ObjectId(targetUserId) }
        });
        return this.chatModel.findById(chatId).populate('participants');
    }

    async removeParticipant(chatId: string, userId: string, targetUserId: string) {
        const chat = await this.chatModel.findById(chatId);
        if (!chat) throw new Error('Chat not found');
        if (!chat.admins.some((admin: any) => admin.toString() === userId)) throw new ForbiddenException('Only group admins can remove participants');

        await this.chatModel.findByIdAndUpdate(chatId, {
            $pull: { participants: new Types.ObjectId(targetUserId), admins: targetUserId }
        });
        return this.chatModel.findById(chatId).populate('participants');
    }

    async leaveChat(chatId: string, userId: string) {
        if (!Types.ObjectId.isValid(chatId) || !Types.ObjectId.isValid(userId)) throw new BadRequestException('Invalid chat or user identifier');
        const membership = await this.chatModel.findOne({ _id: chatId, participants: new Types.ObjectId(userId) }).select('_id').exec();
        if (!membership) throw new NotFoundException('Chat not found or access denied');
        await this.chatModel.findByIdAndUpdate(chatId, {
            $pull: { participants: new Types.ObjectId(userId), admins: userId }
        });
        return { message: 'Left chat' };
    }

    async starMessage(userId: string, messageId: string) {
        const message = await this.messageModel.findById(messageId);
        if (!message) throw new NotFoundException('Message not found');
        const membership = await this.chatModel.findOne({ _id: message.chatId, participants: new Types.ObjectId(userId) }).select('_id').exec();
        if (!membership) throw new NotFoundException('Chat not found or access denied');

        if (message.starredBy.includes(userId)) {
            await this.messageModel.findByIdAndUpdate(messageId, { $pull: { starredBy: userId } });
            message.starredBy = message.starredBy.filter(id => id !== userId);
        } else {
            await this.messageModel.findByIdAndUpdate(messageId, { $addToSet: { starredBy: userId } });
            message.starredBy.push(userId);
        }
        return message;
    }

    async addReaction(userId: string, messageId: string, emoji: string) {
        if (!emoji || emoji.length > 16) throw new BadRequestException('Invalid reaction');
        const message = await this.messageModel.findById(messageId);
        if (!message) throw new NotFoundException('Message not found');
        const membership = await this.chatModel.findOne({ _id: message.chatId, participants: new Types.ObjectId(userId) }).select('_id').exec();
        if (!membership) throw new NotFoundException('Chat not found or access denied');
        const reactions = (message as any).reactions || [];
        const existing = reactions.find((item: any) => String(item.userId) === userId);
        if (existing?.emoji === emoji) {
            await this.messageModel.updateOne({ _id: messageId }, { $pull: { reactions: { userId } } });
        } else if (existing) {
            await this.messageModel.updateOne({ _id: messageId, 'reactions.userId': userId }, { $set: { 'reactions.$.emoji': emoji } });
        } else {
            await this.messageModel.updateOne({ _id: messageId }, { $push: { reactions: { userId, emoji } } });
        }
        return this.messageModel.findById(messageId).exec();
    }

    async deleteMessage(userId: string, messageId: string) {
        const message = await this.messageModel.findById(messageId);
        if (!message) throw new Error('Message not found');
        if (message.senderId !== userId) throw new Error('Unauthorized');

        await this.messageModel.findByIdAndDelete(messageId);
        return { message: 'Message deleted' };
    }
}
