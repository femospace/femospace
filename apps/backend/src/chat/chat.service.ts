import { Injectable, OnModuleInit, ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Chat, ChatDocument, Message } from './schemas/chat.schema';
import { AISession, AISessionDocument } from './schemas/ai-session.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { User, UserDocument } from '../users/schemas/user.schema';
import { ConfigService } from '@nestjs/config';
import { GoogleGenerativeAI } from '@google/generative-ai';
import OpenAI from 'openai';

@Injectable()
export class ChatService implements OnModuleInit {
    constructor(
        @InjectModel(Chat.name) private chatModel: Model<ChatDocument>,
        @InjectModel(Message.name) private messageModel: Model<Message>,
        @InjectModel(AISession.name) private aiSessionModel: Model<AISessionDocument>,
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        private notificationsService: NotificationsService,
        private readonly configService: ConfigService,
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
            // Never reuse an Account Center thread as the user's dedicated Support chat.
            // Older records may have been stored with type="support" before the channels
            // were separated, so exclude them by channel, initiator, and legacy display name.
            const existing = await this.chatModel.findOne({
                type: 'support',
                participants: { $in: [uId] },
                "supportMeta.status": { $in: ['open', 'pending'] },
                "supportMeta.channel": { $ne: 'account-center' },
                name: { $ne: 'FemoSpace Account Center' },
                $or: [
                    { "supportMeta.initiatedByAdminId": { $exists: false } },
                    { "supportMeta.initiatedByAdminId": null },
                    { "supportMeta.initiatedByAdminId": '' },
                ],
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
            name: 'FemoSpace Support',
            supportMeta: {
                isSupport: true,
                channel: 'support',
                status: 'open',
                createdFrom: 'system'
            }
        });
    }

    async requestLiveSupport(userId: string, topic: string, chatId?: string) {
        const allowedTopics = ['Account access', 'Payments and VIP', 'Verification and KYC', 'Profile and settings', 'Safety and reports', 'Technical issue', 'Other'];
        if (!allowedTopics.includes(topic)) throw new BadRequestException('Please select a valid support topic');

        let chat: any;
        if (chatId) {
            chat = await this.assertMember(chatId, userId);
            if (!['support', 'account-center'].includes(chat.type)) throw new BadRequestException('This is not a FemoSpace support conversation');
        } else {
            chat = await this.createSupportChat(userId);
        }

        const currentState = String(chat.supportMeta?.liveAgentState || '');
        // A request already waiting for an agent or currently assigned is idempotent:
        // do not create duplicate queue entries when the user taps Submit twice.
        if (['queued', 'assigned'].includes(currentState)) {
            return {
                chat,
                requestCount: Number(chat.supportMeta?.liveAgentRequestCount || 0),
                showLiveAgentOffer: false,
                requestStatus: currentState,
                topic: String(chat.supportMeta?.liveAgentTopic || topic),
            };
        }

        const requestedAt = new Date();
        const queued = await this.chatModel.findOneAndUpdate(
            { _id: chat._id, participants: new Types.ObjectId(userId), type: { $in: ['support', 'account-center'] } },
            {
                $inc: { 'supportMeta.liveAgentRequestCount': 1 },
                $set: {
                    'supportMeta.isSupport': true,
                    'supportMeta.channel': chat.type === 'account-center' ? 'account-center' : 'support',
                    'supportMeta.liveAgentState': 'queued',
                    'supportMeta.liveRequestStatus': 'queued',
                    'supportMeta.status': 'pending',
                    'supportMeta.liveAgentTopic': topic,
                    'supportMeta.liveAgentRequestedAt': requestedAt,
                    hiddenFor: [],
                },
                $unset: {
                    'supportMeta.liveAgentTopicExpiresAt': 1,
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

        if (!queued) throw new NotFoundException('Support conversation not found');

        // Keep the selected topic visible in the same FemoSpace Support transcript
        // that the Admin Inbox opens; the queue itself is backed by supportMeta above.
        const firstName = String((await this.userModel.findById(userId).select('profile.firstName username').lean().exec())?.profile?.firstName || 'there').trim().split(/\\s+/)[0] || 'there';
        const waitingText = `Hi ${firstName}, your live support request has been sent. Topic: ${topic}. Please stay in this chat until a support agent joins.`;
        try {
            const systemMessage = await this.messageModel.create({
                chatId: String(queued._id),
                senderId: 'system_support_bot',
                content: waitingText,
                type: 'text',
                metadata: { system: 'live-agent-request', topic },
                status: 'sent',
                seenBy: [],
            });
            await this.chatModel.updateOne(
                { _id: queued._id },
                { $set: { lastMessage: { text: waitingText, senderId: 'system_support_bot', type: 'text', createdAt: requestedAt } } },
            ).exec();
            void systemMessage;
        } catch (error) {
            // Do not lose a valid queue entry because a transcript notice failed.
            console.error('[LiveSupport] Request queued but transcript notice could not be saved:', error);
        }

        const refreshed = await this.chatModel.findById(queued._id).exec();
        return {
            chat: refreshed,
            requestCount: Number(refreshed?.supportMeta?.liveAgentRequestCount || 1),
            showLiveAgentOffer: false,
            showTopicPrompt: false,
            requestStatus: 'queued',
            topic,
        };
    }

    async confirmLiveSupportConsent(userId: string, chatId: string, consent: boolean) {
        const chat = await this.assertMember(chatId, userId);
        if (chat.type !== 'support' || !chat.supportMeta?.isSupport) throw new BadRequestException('Invalid FemoSpace Support conversation');
        if (chat.supportMeta?.liveAgentState !== 'awaiting_consent') throw new BadRequestException('No live-agent consent is pending');
        const state = consent ? 'queued' : 'consent_declined';
        await this.chatModel.updateOne({ _id: chatId }, { $set: {
            'supportMeta.liveAgentState': state,
            'supportMeta.status': consent ? 'pending' : 'open',
            'supportMeta.liveAgentConsentAt': new Date(),
            'supportMeta.liveAgentConsent': Boolean(consent),
        } }).exec();
        return { success: true, requestStatus: state, consent: Boolean(consent) };
    }

    async handleSupportAIResponse(chatId: string, content: string) {
        const chat = await this.chatModel.findOne({ _id: chatId, type: { $in: ['support', 'account-center'] } }).select('_id supportMeta type').exec();
        if (!chat) throw new NotFoundException('Support conversation not found');

        const containsSinhala = /[\u0D80-\u0DFF]/.test(content);
        const containsTamil = /[\u0B80-\u0BFF]/.test(content);
        const languageInstruction = containsSinhala
            ? 'The user is writing in Sinhala. Reply entirely in natural, clear Sinhala.'
            : containsTamil
                ? 'The user is writing in Tamil. Reply entirely in natural, clear Tamil.'
                : /[A-Za-z]/.test(content) ? 'The user is writing in English. Reply entirely in clear, natural English only. Do not reply in Sinhala or Tamil, even if earlier chat messages used those languages.' : 'Reply in the same language as the latest user message.';
        const systemPrompt = [
            'You are FemoSpace Support, the official customer-support assistant for FemoSpace.',
            'Answer clearly, politely and accurately. Do not claim to have performed account actions, payments, verification, refunds, or admin changes.',
            'For private account access, payment investigations, identity verification, or staff-only decisions, explain the limitation and offer a human support agent.',
            'Never ask for passwords, one-time codes, API keys, or full payment-card details.',
            'Do not invent FemoSpace policies. Keep the answer concise. ' + languageInstruction,
        ].join(' ');

        // Providers are deliberately called ONE AT A TIME. A provider is skipped
        // when its key is absent; quota/rate-limit/server errors move to the next.
        // This avoids burning all three daily quotas on a single user message.
        const prompt = systemPrompt + '\n\nUser question: ' + String(content || '').slice(0, 8000);
        const providerErrors: string[] = [];
        let answer = '';

        const geminiKey = this.configService.get<string>('GEMINI_API_KEY');
        if (geminiKey) {
            try {
                const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=' + encodeURIComponent(geminiKey), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{ role: 'user', parts: [{ text: prompt }] }],
                        generationConfig: { maxOutputTokens: 700, temperature: 0.3 },
                    }),
                    signal: AbortSignal.timeout(9000),
                });
                const payload: any = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error('HTTP ' + response.status + ': ' + String(payload?.error?.message || 'Gemini request failed').slice(0, 180));
                answer = (payload?.candidates?.[0]?.content?.parts || []).map((part: any) => String(part?.text || '')).join('').trim();
                if (!answer) throw new Error('Gemini returned an empty response');
                console.info('[SupportAI] Reply generated by Gemini');
            } catch (error: any) {
                providerErrors.push('Gemini: ' + String(error?.message || error).slice(0, 220));
                console.warn('[SupportAI] Gemini unavailable; trying Groq next:', providerErrors[providerErrors.length - 1]);
            }
        } else {
            providerErrors.push('Gemini: API key not configured');
        }

        const groqKey = this.configService.get<string>('GROQ_API_KEY');
        if (!answer && groqKey) {
            try {
                const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + groqKey },
                    body: JSON.stringify({
                        model: this.configService.get<string>('GROQ_MODEL') || 'llama-3.1-8b-instant',
                        messages: [{ role: 'user', content: prompt }],
                        max_tokens: 700,
                        temperature: 0.3,
                    }),
                    signal: AbortSignal.timeout(9000),
                });
                const payload: any = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error('HTTP ' + response.status + ': ' + String(payload?.error?.message || 'Groq request failed').slice(0, 180));
                answer = String(payload?.choices?.[0]?.message?.content || '').trim();
                if (!answer) throw new Error('Groq returned an empty response');
                console.info('[SupportAI] Reply generated by Groq');
            } catch (error: any) {
                providerErrors.push('Groq: ' + String(error?.message || error).slice(0, 220));
                console.warn('[SupportAI] Groq unavailable; trying OpenRouter next:', providerErrors[providerErrors.length - 1]);
            }
        } else if (!answer) {
            providerErrors.push('Groq: API key not configured');
        }

        const openRouterKey = this.configService.get<string>('OPENROUTER_API_KEY');
        if (!answer && openRouterKey) {
            try {
                const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + openRouterKey,
                        'HTTP-Referer': 'https://femospace.space',
                        'X-Title': 'FemoSpace Support',
                    },
                    body: JSON.stringify({
                        model: this.configService.get<string>('OPENROUTER_MODEL') || 'openrouter/free',
                        messages: [{ role: 'user', content: prompt }],
                        max_tokens: 700,
                        temperature: 0.3,
                    }),
                    signal: AbortSignal.timeout(9000),
                });
                const payload: any = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error('HTTP ' + response.status + ': ' + String(payload?.error?.message || 'OpenRouter request failed').slice(0, 180));
                answer = String(payload?.choices?.[0]?.message?.content || '').trim();
                if (!answer) throw new Error('OpenRouter returned an empty response');
                console.info('[SupportAI] Reply generated by OpenRouter');
            } catch (error: any) {
                providerErrors.push('OpenRouter: ' + String(error?.message || error).slice(0, 220));
                console.error('[SupportAI] All configured providers exhausted or unavailable:', providerErrors);
            }
        } else if (!answer) {
            providerErrors.push('OpenRouter: API key not configured');
        }

        if (!answer) {
            answer = containsSinhala
                ? 'ඔබගේ පණිවිඩය ලැබුණා. මේ මොහොතේ AI සහාය සේවා තුනම ලබාගත නොහැකියි. කරුණාකර Live Agent සහාය ඉල්ලන්න; ඔබගේ පණිවිඩය අපට ලැබී තිබෙනවා.'
                : containsTamil
                    ? 'உங்கள் செய்தி கிடைத்தது. தற்போது மூன்று AI உதவி சேவைகளும் கிடைக்கவில்லை. தயவுசெய்து நேரடி ஆதரவு முகவரைக் கோரவும்; உங்கள் செய்தி எங்களிடம் உள்ளது.'
                    : 'Your message has been received. The automated support providers are temporarily unavailable. Please request a Live Agent; your message has been saved.';
        }

        if (containsSinhala && !/[\u0D80-\u0DFF]/.test(answer)) {
            answer = 'ඔබගේ ප්‍රශ්නයට සිංහලෙන් පිළිතුරු සකස් කිරීමට දැනට අපහසුයි. කරුණාකර Live Support Agent සහාය ඉල්ලන්න.';
        } else if (containsTamil && !/[\u0B80-\u0BFF]/.test(answer)) {
            answer = 'உங்கள் கேள்விக்கு தமிழில் பதிலளிக்க தற்போது முடியவில்லை. தயவுசெய்து நேரடி ஆதரவு முகவரைக் கோரவும்.';
        } else if (/[A-Za-z]/.test(content) && /[\u0D80-\u0DFF]/.test(answer)) {
            answer = 'Thank you for contacting FemoSpace Support. I have received your message. Please describe the issue and I will help you.';
        }
        return this.sendMessage('system_support_bot', chatId, answer, 'text');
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
            const supportChat = await this.chatModel.findOne({ _id: chatId, type: { $in: ['support', 'account-center'] } }).select('_id').exec();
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
            try {
                await this.notificationsService.createMany(Object.keys(unreadIncrement).map(path => {
                    const recipientId = path.replace('unreadCounts.', '');
                    return {
                        userId: recipientId, type: 'message', category: 'social', title: 'New message',
                        message: `${senderName}: ${preview}`, senderId, senderName, senderUsername: sender?.username,
                        senderAvatarUrl: sender?.profile?.avatarUrl, entityType: 'chat', entityId: chatId, priority: 'medium' as const,
                    };
                }));
            } catch (notificationError) {
                // Chat delivery and Live Agent routing must not depend on the optional
                // notification subsystem being available.
                console.error('[Chat] Message persisted; notification fan-out failed:', notificationError);
            }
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
