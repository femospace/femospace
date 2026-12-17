import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GeminiService } from '../common/services/gemini.service';

type SupportMessage = { role: 'user' | 'assistant'; content: string };
type ProviderReply = { content: string; provider: string };

@Injectable()
export class PublicSupportAIService {
  constructor(
    private readonly config: ConfigService,
    private readonly gemini: GeminiService,
  ) {}

  async reply(message: string, history: SupportMessage[] = []): Promise<ProviderReply> {
    const cleanHistory = history.slice(-8).map(item => ({
      role: item.role,
      content: String(item.content || '').slice(0, 3000),
    }));
    const system = 'You are FemoSpace Support AI, the official support assistant for FemoSpace. Help visitors with registration, login, profiles, posts, videos, live streaming, VIP subscriptions, payments, verification, privacy, safety and troubleshooting. Be friendly, concise and accurate. Never claim to have accessed or changed an account. Never ask for passwords, one-time codes, payment card details or API keys. If a request requires account-specific action or a human decision, explain that the visitor can sign in and continue with a human support agent. Reply in the language used by the visitor.';
    const prompt = `${system}\n\nConversation:\n${cleanHistory.map(item => `${item.role === 'assistant' ? 'FemoSpace Support' : 'Visitor'}: ${item.content}`).join('\n')}\nVisitor: ${message}\nFemoSpace Support:`;

    if (this.config.get<string>('GEMINI_API_KEY')) {
      try {
        const content = await this.gemini.generateResponse(prompt);
        if (content?.trim()) return { content: content.trim(), provider: 'Gemini' };
      } catch (error) { /* fallback to Groq */ }
    }

    const groqKey = this.config.get<string>('GROQ_API_KEY');
    if (groqKey) {
      try {
        const content = await this.openAICompatible('https://api.groq.com/openai/v1/chat/completions', groqKey, this.config.get<string>('GROQ_MODEL') || 'llama-3.1-8b-instant', [
          { role: 'system', content: system }, ...cleanHistory, { role: 'user', content: message },
        ]);
        if (content) return { content, provider: 'Groq' };
      } catch (error) { /* fallback to OpenRouter */ }
    }

    const openRouterKey = this.config.get<string>('OPENROUTER_API_KEY');
    if (openRouterKey) {
      try {
        const content = await this.openAICompatible('https://openrouter.ai/api/v1/chat/completions', openRouterKey, this.config.get<string>('OPENROUTER_MODEL') || 'openrouter/free', [
          { role: 'system', content: system }, ...cleanHistory, { role: 'user', content: message },
        ]);
        if (content) return { content, provider: 'OpenRouter' };
      } catch (error) { /* all configured providers failed */ }
    }

    throw new ServiceUnavailableException('FemoSpace AI support is temporarily unavailable. Please try again shortly.');
  }

  private async openAICompatible(url: string, key: string, model: string, messages: Array<{ role: string; content: string }>): Promise<string> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        ...(url.includes('openrouter') ? { 'HTTP-Referer': 'https://femospace.space', 'X-Title': 'FemoSpace Support' } : {}),
      },
      body: JSON.stringify({ model, messages, temperature: 0.4, max_tokens: 900 }),
    });
    if (!response.ok) throw new Error(`AI provider returned HTTP ${response.status}`);
    const data: any = await response.json();
    return String(data.choices?.[0]?.message?.content || '').trim();
  }
}
