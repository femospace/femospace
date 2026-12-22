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

@Injectable()
export class AIService {
    private readonly logger = new Logger(AIService.name);
    private readonly AI_CREDIT_COST = 0.05;
    private readonly AI_IMAGE_CREDIT_COST = 0.50;

    constructor(
        @InjectModel(AIConversation.name) private conversationModel: Model<AIConversationDocument>,
        @InjectModel(AIMessage.name) private messageModel: Model<AIMessageDocument>,
        private readonly walletService: WalletService,
        private readonly configService: ConfigService,
        private readonly geminiService: GeminiService,
    ) {}

    async createConversation(userId: string, createDto: CreateAIConversationDto): Promise<AIConversation> {
        const newConversation = new this.conversationModel({ userId, title: createDto.title || 'New Conversation' });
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

    private isImageGenerationPrompt(prompt: string): boolean {
        const value = prompt.trim().toLowerCase();
        return /\b(generate|create|draw|paint|illustrate|render|make)\b.{0,100}\b(image|picture|photo|illustration|poster|logo|artwork|wallpaper)\b/i.test(value)
            || /\b(image|picture|photo|illustration|poster|logo|artwork|wallpaper)\b.{0,80}\b(generate|create|draw|paint|illustrate|render|make)\b/i.test(value)
            || /(රූපයක්|පින්තූරයක්|ඡායාරූපයක්|චිත්‍රයක්|පෝස්ටරයක්|ලෝගෝවක්).{0,100}(හදන්න|නිර්මාණය කරන්න|අඳින්න|ඇඳලා දෙන්න|හදලා දෙන්න)/i.test(prompt)
            || /(හදලා දෙන්න|නිර්මාණය කරන්න|අඳින්න|ඇඳලා දෙන්න).{0,100}(රූපයක්|පින්තූරයක්|ඡායාරූපයක්|චිත්‍රයක්|පෝස්ටරයක්|ලෝගෝවක්)/i.test(prompt);
    }

    private async groqChat(messages: Array<{role: string; content: string}>): Promise<string> {
        const key = this.configService.get<string>('GROQ_API_KEY');
        if (!key) throw new Error('Groq API key is not configured');
        const model = this.configService.get<string>('GROQ_CHAT_MODEL') || this.configService.get<string>('GROQ_MODEL') || 'llama-3.1-8b-instant';
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, messages, max_tokens: 1400 }),
            signal: AbortSignal.timeout(45000),
        });
        if (!response.ok) throw new Error(`Groq HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`);
        const data: any = await response.json();
        const text = data?.choices?.[0]?.message?.content;
        if (typeof text !== 'string' || !text.trim()) throw new Error('Groq returned an empty response');
        return text.trim();
    }

    private async openRouterChat(messages: Array<{role: string; content: string}>): Promise<string> {
        const key = this.configService.get<string>('OPENROUTER_API_KEY');
        if (!key) throw new Error('OpenRouter API key is not configured');
        const model = this.configService.get<string>('OPENROUTER_CHAT_MODEL') || this.configService.get<string>('OPENROUTER_MODEL') || 'openrouter/free';
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${key}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': this.configService.get<string>('FRONTEND_URL') || 'https://femospace.space',
                'X-Title': 'Femo Space',
            },
            body: JSON.stringify({ model, messages, max_tokens: 1400 }),
            signal: AbortSignal.timeout(60000),
        });
        if (!response.ok) throw new Error(`OpenRouter HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`);
        const data: any = await response.json();
        const text = data?.choices?.[0]?.message?.content;
        if (typeof text !== 'string' || !text.trim()) throw new Error('OpenRouter returned an empty response');
        return text.trim();
    }

    private async generateTextWithFailover(messages: Array<{role: string; content: string}>): Promise<{content: string; provider: string}> {
        const providers: Array<{name: string; run: () => Promise<string>}> = [
            { name: 'Gemini', run: () => this.geminiService.generateResponse(messages.map(message => `${message.role.toUpperCase()}: ${message.content}`).join('\n\n')) },
            { name: 'Groq', run: () => this.groqChat(messages) },
            { name: 'OpenRouter', run: () => this.openRouterChat(messages) },
        ];
        const failures: string[] = [];
        for (const provider of providers) {
            try {
                const content = await provider.run();
                if (content) {
                    this.logger.log(`Femo AI completed using ${provider.name}.`);
                    return { content, provider: provider.name };
                }
                throw new Error('Provider returned an empty response');
            } catch (error) {
                const reason = error instanceof Error ? error.message : 'Unknown provider error';
                failures.push(`${provider.name}: ${reason.slice(0, 220)}`);
                this.logger.warn(`${provider.name} unavailable; trying next configured AI provider.`);
            }
        }
        throw new Error(failures.join(' | ') || 'All AI providers are unavailable');
    }

    private async generateImageWithFailover(prompt: string): Promise<{dataUrl: string; mimeType: string; provider: string}> {
        const failures: string[] = [];
        const openRouterKey = this.configService.get<string>('OPENROUTER_API_KEY');
        if (openRouterKey) {
            try {
                const model = this.configService.get<string>('OPENROUTER_IMAGE_MODEL') || 'google/gemini-2.5-flash-image';
                const response = await fetch('https://openrouter.ai/api/v1/images', {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${openRouterKey}`,
                        'Content-Type': 'application/json',
                        'HTTP-Referer': this.configService.get<string>('FRONTEND_URL') || 'https://femospace.space',
                        'X-Title': 'Femo Space',
                    },
                    body: JSON.stringify({ model, prompt }),
                    signal: AbortSignal.timeout(120000),
                });
                if (!response.ok) throw new Error(`OpenRouter image API HTTP ${response.status}: ${(await response.text()).slice(0, 350)}`);
                const data: any = await response.json();
                const item = data?.data?.[0];
                if (item?.b64_json) {
                    const mimeType = item.media_type || 'image/png';
                    const dataUrl = `data:${mimeType};base64,${item.b64_json}`;
                    if (dataUrl.length > 8_000_000) throw new Error('Generated image is too large to save in this chat');
                    return { dataUrl, mimeType, provider: 'OpenRouter' };
                }
                if (item?.url) {
                    const imageResponse = await fetch(item.url, { signal: AbortSignal.timeout(45000) });
                    if (!imageResponse.ok) throw new Error('Could not download generated image');
                    const bytes = Buffer.from(await imageResponse.arrayBuffer());
                    if (bytes.length > 6_000_000) throw new Error('Generated image is too large to save in this chat');
                    const mimeType = imageResponse.headers.get('content-type')?.split(';')[0] || 'image/png';
                    return { dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`, mimeType, provider: 'OpenRouter' };
                }
                throw new Error('OpenRouter returned no image');
            } catch (error) {
                failures.push(`OpenRouter: ${error instanceof Error ? error.message : 'unknown error'}`);
                this.logger.warn('OpenRouter image generation failed; trying Gemini image generation.');
            }
        }
        try {
            const image = await this.geminiService.generateImage(prompt);
            if (image.dataUrl.length > 8_000_000) throw new Error('Generated image is too large to save in this chat');
            return { ...image, provider: 'Gemini' };
        } catch (error) {
            failures.push(`Gemini: ${error instanceof Error ? error.message : 'unknown error'}`);
        }
        throw new Error(failures.join(' | ') || 'No image generation provider is configured');
    }

    async sendMessage(userId: string, sendDto: SendAIMessageDto): Promise<AIMessage[]> {
        const conversation = await this.conversationModel.findOne({ _id: sendDto.conversationId, userId });
        if (!conversation) throw new NotFoundException('Conversation not found or access denied');

        const wantsImage = sendDto.mode === 'image' || (sendDto.mode !== 'chat' && this.isImageGenerationPrompt(sendDto.content));
        const creditCost = wantsImage ? this.AI_IMAGE_CREDIT_COST : this.AI_CREDIT_COST;
        const purpose = wantsImage ? 'Femo AI Image Generation' : 'Femo AI Chat';
        const creditSource = await this.walletService.deductAICredits(userId, creditCost, purpose);

        const userMessage = new this.messageModel({
            conversationId: sendDto.conversationId,
            role: 'user',
            content: sendDto.content,
            attachments: sendDto.attachments || [],
        });
        await userMessage.save();

        const previousMessages = await this.messageModel.find({ conversationId: sendDto.conversationId })
            .sort({ createdAt: 1 }).limit(12).exec();
        const history = previousMessages.slice(0, -1).map(msg => ({
            role: msg.role === 'user' ? 'user' : 'assistant',
            content: msg.content,
        }));
        const systemPrompt = {
            role: 'system',
            content: 'You are Femo AI, the official main AI assistant of FemoSpace. Help with everyday questions, writing, learning, coding, creators, videos, marketplace, business tools and using FemoSpace. Reply in the language used by the user, including Sinhala. Be useful, accurate, safe, and clear. Never claim to have performed actions you cannot perform.',
        };
        let aiMessage: AIMessageDocument;
        try {
            if (wantsImage) {
                const generated = await this.generateImageWithFailover(sendDto.content);
                aiMessage = new this.messageModel({
                    conversationId: sendDto.conversationId,
                    role: 'assistant',
                    content: 'Here is the image I generated for you.',
                    attachments: [{ type: 'image', url: generated.dataUrl, metadata: { mimeType: generated.mimeType, provider: generated.provider, generated: true } }],
                });
            } else {
                const generated = await this.generateTextWithFailover([
                    systemPrompt,
                    ...history,
                    { role: 'user', content: sendDto.content },
                ]);
                aiMessage = new this.messageModel({
                    conversationId: sendDto.conversationId,
                    role: 'assistant',
                    content: generated.content,
                    attachments: [],
                });
            }
            await aiMessage.save();
            await this.conversationModel.updateOne({ _id: sendDto.conversationId }, { updatedAt: new Date() });
            return [userMessage, aiMessage];
        } catch (error) {
            this.logger.error(`Femo AI request failed after provider fallback: ${error instanceof Error ? error.message : 'unknown error'}`);
            await this.walletService.refundAICredits(userId, creditCost, purpose, 'All configured AI providers failed', creditSource);
            throw new BadGatewayException(`Femo AI could not complete this request. Your ${creditCost} AI credits have been refunded. Please try again later.`);
        }
    }

    async generateToolResponse(userId: string, toolType: string, input: any): Promise<any> {
        const cost = 0.50;
        const creditSource = await this.walletService.deductAICredits(userId, cost, `${toolType} Generation`);
        let systemPrompt = 'You are an expert content creator.';
        if (toolType === 'SEO_OPTIMIZER') systemPrompt = 'You are an SEO specialist. Optimize the following text for search engines, focusing on high-intent keywords.';
        if (toolType === 'AD_COPY') systemPrompt = 'You are a professional copywriter. Create high-converting ad copy for social media based on the provided product details.';
        if (toolType === 'POST_GEN') systemPrompt = 'You are a social media influencer. Generate an engaging post with emojis and relevant hashtags.';
        const prompt = `${systemPrompt}\n\nInput: ${typeof input === 'string' ? input : JSON.stringify(input)}`;
        try {
            const result = await this.generateTextWithFailover([{ role: 'user', content: prompt }]);
            return { tool: toolType, content: result.content, meta: { creditsUsed: cost, engine: result.provider, timestamp: new Date().toISOString() } };
        } catch (error) {
            await this.walletService.refundAICredits(userId, cost, `${toolType} Generation`, 'All AI providers failed', creditSource);
            throw new BadGatewayException('AI generation failed. Your credits have been refunded. Please try again.');
        }
    }

    async deleteConversation(userId: string, conversationId: string): Promise<void> {
        const result = await this.conversationModel.deleteOne({ _id: conversationId, userId });
        if (result.deletedCount > 0) await this.messageModel.deleteMany({ conversationId });
    }
}
