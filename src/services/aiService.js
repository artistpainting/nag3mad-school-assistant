import { env } from '../config/env.js';
import { query } from '../db/pool.js';

class AiService {
  async getConfig() {
    let dbConfig = {};
    try {
      const res = await query(`SELECT value FROM settings WHERE key = 'ai_config' LIMIT 1`);
      if (res.rows.length > 0) dbConfig = res.rows[0].value || {};
    } catch {}

    const apiKey = env.ai.apiKey || '';
    let baseUrl = (dbConfig.baseUrl || env.ai.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    if (baseUrl === 'https://openai.com' || baseUrl === 'https://www.openai.com') baseUrl = 'https://api.openai.com/v1';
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

  async generateChatCompletion(messages, overrideOptions = {}) {
    const config = await this.getConfig();
    const requestApiKey = typeof overrideOptions.apiKey === 'string' ? overrideOptions.apiKey.trim() : '';
    const apiKey = requestApiKey || config.apiKey;
    if (!apiKey || apiKey.length < 20) throw new Error('USER_API_KEY_REQUIRED');

    const provider = overrideOptions.provider || 'openai-compatible';
    if (provider === 'gemini') {
      const model = overrideOptions.model || 'gemini-2.5-flash';
      const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const contents = messages.filter((m) => m.role !== 'system').map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(m.content || '') }],
      }));
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
          contents,
          generationConfig: {
            maxOutputTokens: overrideOptions.maxTokens || config.maxTokens,
            temperature: overrideOptions.temperature ?? config.temperature,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(45000),
      });
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`فشل اتصال Gemini (${response.status}): ${errText.slice(0, 180)}`);
      }
      const data = await response.json();
      const content = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
      if (!content.trim()) throw new Error('أعاد Gemini استجابة فارغة أو لم يُكمل الإجابة.');
      return { content: content.trim(), model };
    }

    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: overrideOptions.model || config.model,
        messages,
        max_tokens: overrideOptions.maxTokens || config.maxTokens,
        temperature: overrideOptions.temperature ?? config.temperature,
      }),
      signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`فشل الاتصال بمزود الذكاء الاصطناعي (${response.status}): ${errText.slice(0, 150)}`);
    }
    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content || '';
    return { content: content.trim(), model: data?.model || config.model };
  }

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
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) return null;
      const data = await response.json();
      return data?.data?.[0]?.embedding || null;
    } catch {
      return null;
    }
  }

  async testConnection() {
    const config = await this.getConfig();
    if (!config.isConfigured) {
      return { ok: false, status: 'unconfigured', message: 'مفتاح AI_API_KEY غير مضاف في متغيرات البيئة.' };
    }
    try {
      const res = await this.generateChatCompletion([{ role: 'user', content: 'أجب بكلمة: جاهز' }], { maxTokens: 10, temperature: 0 });
      return { ok: true, status: 'connected', model: res.model, message: `تم الاتصال بنجاح بالنموذج (${res.model}).` };
    } catch (err) {
      return { ok: false, status: 'error', message: err.message };
    }
  }
}

export const aiService = new AiService();
