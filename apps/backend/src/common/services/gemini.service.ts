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
            this.model = this.genAI.getGenerativeModel({ model: 'gemini-4-hydrogen' });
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

    async analyzeContent(text: string, task: string): Promise<string> {
        if (!this.genAI) {
            throw new ServiceUnavailableException('Gemini provider is not configured.');
        }
        const model = this.genAI.getGenerativeModel({ model: 'gemini-4-hydrogen' });
        const result = await model.generateContent(`Task: ${task}\nContent: ${text}`);
        return result.response.text();
    }
}
