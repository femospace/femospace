import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenerativeAI, GenerativeModel } from '@google/generative-ai';

@Injectable()
export class GeminiService {
    private readonly logger = new Logger(GeminiService.name);
    private readonly genAI?: GoogleGenerativeAI;
    private readonly model?: GenerativeModel;

    constructor(private readonly configService: ConfigService) {
        const apiKey = this.configService.get<string>('GEMINI_API_KEY');
        if (apiKey) {
            this.genAI = new GoogleGenerativeAI(apiKey);
            this.model = this.genAI.getGenerativeModel({ model: this.configService.get<string>('GEMINI_CHAT_MODEL') || 'gemini-2.5-flash' });
            this.logger.log('Gemini provider configured.');
        } else {
            this.logger.warn('GEMINI_API_KEY is not configured.');
        }
    }

    async generateResponse(
        prompt: string,
        history: { role: string; parts: { text: string }[] }[] = [],
    ): Promise<string> {
        if (!this.model) {
            throw new ServiceUnavailableException('Gemini provider is not configured.');
        }

        try {
            const chat = this.model.startChat({
                history,
                generationConfig: { maxOutputTokens: 1000 },
            });
            const result = await chat.sendMessage(prompt);
            return result.response.text();
        } catch (error) {
            this.logger.error(`Gemini request failed: ${error instanceof Error ? error.message : 'unknown error'}`);
            throw error;
        }
    }


    async generateImage(prompt: string): Promise<{ dataUrl: string; mimeType: string }> {
        const apiKey = this.configService.get<string>('GEMINI_API_KEY');
        if (!apiKey) throw new ServiceUnavailableException('Gemini image generation is not configured.');
        const model = this.configService.get<string>('GEMINI_IMAGE_MODEL') || 'gemini-2.5-flash-image';
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
            }),
            signal: AbortSignal.timeout(90000),
        });
        if (!response.ok) {
            const body = await response.text();
            throw new Error(`Gemini image API returned HTTP ${response.status}: ${body.slice(0, 500)}`);
        }
        const payload: any = await response.json();
        const parts = payload?.candidates?.[0]?.content?.parts || [];
        const image = parts.find((part: any) => part?.inlineData?.data);
        if (!image) throw new Error('Gemini returned no image data.');
        const mimeType = image.inlineData.mimeType || 'image/png';
        return { dataUrl: `data:${mimeType};base64,${image.inlineData.data}`, mimeType };
    }

    async analyzeContent(text: string, task: string): Promise<string> {
        if (!this.genAI) {
            throw new ServiceUnavailableException('Gemini provider is not configured.');
        }
        const model = this.genAI.getGenerativeModel({ model: this.configService.get<string>('GEMINI_CHAT_MODEL') || 'gemini-2.5-flash' });
        const result = await model.generateContent(`Task: ${task}\nContent: ${text}`);
        return result.response.text();
    }
}
