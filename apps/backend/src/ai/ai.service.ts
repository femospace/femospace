import { Injectable, Logger, NotFoundException, BadGatewayException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AIConversation, AIConversationDocument } from './schemas/ai-conversation.schema';
import { AIMessage, AIMessageDocument } from './schemas/ai-message.schema';
import { CreateAIConversationDto } from './dto/create-conversation.dto';
import { SendAIMessageDto } from './dto/send-message.dto';
import { WalletService } from '../wallet/wallet.service';
import { ConfigService } from '@nestjs/config';
import { GeminiService } from '../common/services/gemini.service';
import OpenAI from 'openai';

@Injectable()
export class AIService {
    private readonly logger = new Logger(AIService.name);
    private readonly AI_CREDIT_COST = 0.05;
    private readonly openai?: OpenAI;

    constructor(
        @InjectModel(AIConversation.name) private conversationModel: Model<AIConversationDocument>,
        @InjectModel(AIMessage.name) private messageModel: Model<AIMessageDocument>,
        private readonly walletService: WalletService,
        private readonly configService: ConfigService,
        private readonly geminiService: GeminiService,
    ) {
        const apiKey = this.configService.get<string>('OPENAI_API_KEY');
        if (apiKey) {
            this.openai = new OpenAI({ apiKey });
            this.logger.log('OpenAI provider configured.');
        } else {
            this.logger.warn('OPENAI_API_KEY is not configured.');
        }
    }

    async createConversation(userId: string, createDto: CreateAIConversationDto): Promise<AIConversation> {
        const newConversation = new this.conversationModel({
            userId,
            title: createDto.title || 'New Conversation',
        });
        return newConversation.save();
    }

    async getUserConversations(userId: string): Promise<AIConversation[]> {
        return this.conversationModel.find({ userId }).sort({ updatedAt: -1 }).exec();
    }

    async getMessages(userId: string, conversationId: string): Promise<AIMessage[]> {
        const conversation = await this.conversationModel.findOne({ _id: conversationId, userId }).select('_id').exec();
        if (!conversation) throw new NotFoundException('Conversation not found or access denied');
        return this.messageModel.find({ conversationId }).sort({ createdAt: 1 }).exec();
    }

    async sendMessage(userId: string, sendDto: SendAIMessageDto): Promise<AIMessage[]> {
        const conversation = await this.conversationModel.findOne({ _id: sendDto.conversationId, userId });
        if (!conversation) {
            throw new NotFoundException('Conversation not found or access denied');
        }

        // Keep the existing wallet policy: do not provide paid AI usage without credits.
        await this.walletService.deductAICredits(userId, this.AI_CREDIT_COST, 'Femo AI Chat');

        const userMessage = new this.messageModel({
            conversationId: sendDto.conversationId,
            role: 'user',
            content: sendDto.content,
            attachments: sendDto.attachments || [],
        });
        await userMessage.save();

        const previousMessages = await this.messageModel
            .find({ conversationId: sendDto.conversationId })
            .sort({ createdAt: 1 })
            .limit(10)
            .exec();

        let aiResponseContent = '';
        if (this.openai) {
            try {
                const messages = previousMessages.map(msg => ({
                    role: msg.role === 'user' ? 'user' as const : 'assistant' as const,
                    content: msg.content,
                }));
                const completion = await this.openai.chat.completions.create({
                    model: 'gpt-4o-mini',
                    messages: [
                        {
                            role: 'system',
                            content: 'You are Femo AI, the official AI assistant of FemoSpace. Help users with marketplace deals, video content, and business tools. Be accurate, safe, concise, and professional.',
                        },
                        ...messages,
                    ],
                    temperature: 0.7,
                });
                aiResponseContent = completion.choices[0]?.message?.content || '';
                if (aiResponseContent) this.logger.log('Femo AI response generated with OpenAI.');
            } catch (error) {
                this.logger.warn(`OpenAI request failed; trying Gemini fallback: ${error instanceof Error ? error.message : 'unknown error'}`);
            }
        }

        if (!aiResponseContent) {
            try {
                const history = previousMessages.slice(0, -1).map(msg => ({
                    role: msg.role === 'user' ? 'user' : 'model',
                    parts: [{ text: msg.content }],
                }));
                aiResponseContent = await this.geminiService.generateResponse(sendDto.content, history);
                if (aiResponseContent) this.logger.log('Femo AI response generated with Gemini fallback.');
            } catch (error) {
                this.logger.error(`Gemini fallback failed: ${error instanceof Error ? error.message : 'unknown error'}`);
                await this.walletService.refundAICredits(userId, this.AI_CREDIT_COST, 'Femo AI Chat', 'Both AI providers failed');
                throw new BadGatewayException('Femo AI is temporarily unavailable. Your credits have been refunded. Please try again shortly.');
            }
        }

        if (!aiResponseContent) {
            await this.walletService.refundAICredits(userId, this.AI_CREDIT_COST, 'Femo AI Chat', 'AI provider returned an empty response');
            throw new BadGatewayException('Femo AI did not return a response. Your credits have been refunded. Please try again.');
        }

        const aiMessage = new this.messageModel({
            conversationId: sendDto.conversationId,
            role: 'assistant',
            content: aiResponseContent,
        });
        await aiMessage.save();

        await this.conversationModel.updateOne(
            { _id: sendDto.conversationId },
            { updatedAt: new Date() },
        );

        return [userMessage, aiMessage];
    }

    async generateToolResponse(userId: string, toolType: string, input: any): Promise<any> {
        const cost = 0.50;
        await this.walletService.deductAICredits(userId, cost, `${toolType} Generation`);

        let systemPrompt = 'You are an expert content creator.';
        if (toolType === 'SEO_OPTIMIZER') systemPrompt = 'You are an SEO specialist. Optimize the following text for search engines, focusing on high-intent keywords.';
        if (toolType === 'AD_COPY') systemPrompt = 'You are a professional copywriter. Create high-converting ad copy for social media based on the provided product details.';
        if (toolType === 'POST_GEN') systemPrompt = 'You are a social media influencer. Generate an engaging post with emojis and relevant hashtags.';

        const prompt = `${systemPrompt}\n\nInput: ${typeof input === 'string' ? input : JSON.stringify(input)}`;
        let content: string;
        try {
            content = await this.geminiService.generateResponse(prompt);
            if (!content) throw new Error('AI provider returned an empty response');
        } catch (error) {
            await this.walletService.refundAICredits(userId, cost, `${toolType} Generation`, 'AI generation failed');
            throw new BadGatewayException('AI generation failed. Your credits have been refunded. Please try again.');
        }

        return {
            tool: toolType,
            content,
            meta: {
                creditsUsed: cost,
                engine: 'gemini-3.8-flash',
                timestamp: new Date().toISOString(),
            },
        };
    }

    async deleteConversation(userId: string, conversationId: string): Promise<void> {
        const result = await this.conversationModel.deleteOne({ _id: conversationId, userId });
        if (result.deletedCount > 0) {
            await this.messageModel.deleteMany({ conversationId });
        }
    }
}
