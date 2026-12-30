import { env } from '../config/env.js';
import { query } from '../db/pool.js';

class AiService {
  /**
   * جلب إعدادات الذكاء الاصطناعي دون كشف المفتاح السري
   */
  async getConfig() {
    let dbConfig = {};
    try {
      const res = await query(`SELECT value FROM settings WHERE key = 'ai_config' LIMIT 1`);
      if (res.rows.length > 0) {
        dbConfig = res.rows[0].value || {};
      }
    } catch {
      // الاعتماد على متغيرات البيئة عند تعذر القراءة
    }

    const apiKey = env.ai.apiKey || '';
    const baseUrl = (dbConfig.baseUrl || env.ai.baseUrl || 'https://openai.com').replace(/\/$/, '');
    const model = dbConfig.model || env.ai.model || 'gpt-4o-mini';
    const maxTokens = Number(dbConfig.maxTokens) || 700;
    const temperature = dbConfig.temperature !== undefined ? Number(dbConfig.temperature) : 0.1;
    const enabled = dbConfig.enabled !== false;

    return {
      enabled,
      apiKey,
      isConfigured: Boolean(apiKey && apiKey.trim().length > 10),
      baseUrl,
      model,
      maxTokens,
      temperature,
    };
  }

  /**
   * استدعاء نموذج المحادثة المتوافق مع OpenAI API
   */
  async generateChatCompletion(messages, overrideOptions = {}) {
    const config = await this.getConfig();

    if (!config.enabled) {
      throw new Error('AI_DISABLED');
    }
    if (!config.isConfigured) {
      throw new Error('AI_UNCONFIGURED');
    }

    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: overrideOptions.model || config.model,
        messages,
        max_tokens: overrideOptions.maxTokens || config.maxTokens,
        temperature: overrideOptions.temperature ?? config.temperature,
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`فشل الاتصال بمزود الذكاء الاصطناعي (${response.status}): ${errText.slice(0, 150)}`);
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content || '';
    return {
      content: content.trim(),
      model: data?.model || config.model,
    };
  }

  /**
   * توليد تضمين دلالي (Embedding) للنص عند دعم المزود لذلك
   */
  async createEmbedding(text) {
    const config = await this.getConfig();
    if (!config.isConfigured || !config.enabled) return null;

    try {
      const response = await fetch(`${config.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: 'text-embedding-3-small',
          input: text.slice(0, 4000),
        }),
      });

      if (!response.ok) return null;
      const data = await response.json();
      return data?.data?.[0]?.embedding || null;
    } catch {
      return null;
    }
  }

  /**
   * اختبار الاتصال بمزود الذكاء الاصطناعي من لوحة الإدارة
   */
  async testConnection() {
    const config = await this.getConfig();
    if (!config.isConfigured) {
      return {
        ok: false,
        status: 'unconfigured',
        message: 'مفتاح AI_API_KEY غير مضاف في متغيرات البيئة.',
      };
    }

    try {
      const res = await this.generateChatCompletion(
        [{ role: 'user', content: 'أجب بكلمة: جاهز' }],
        { maxTokens: 10, temperature: 0 }
      );
      return {
        ok: true,
        status: 'connected',
        model: res.model,
        message: `تم الاتصال بنجاح بالنموذج (${res.model}).`,
      };
    } catch (err) {
      return {
        ok: false,
        status: 'error',
        message: err.message,
      };
    }
  }
}

export const aiService = new AiService();

