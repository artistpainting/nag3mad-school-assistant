import crypto from 'node:crypto';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { env } from '../config/env.js';

function encryptionKey() {
  const value = env.userKeysEncryptionKey || '';
  if (!/^[a-f0-9]{64}$/i.test(value)) return null;
  return Buffer.from(value, 'hex');
}

function encryptKey(apiKey) {
  const key = encryptionKey();
  if (!key) throw new Error('USER_KEYS_ENCRYPTION_KEY_NOT_CONFIGURED');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  return { encrypted_key: encrypted.toString('base64'), iv: iv.toString('hex'), auth_tag: cipher.getAuthTag().toString('hex') };
}

export function decryptStoredKey(row) {
  const key = encryptionKey();
  if (!key) throw new Error('USER_KEYS_ENCRYPTION_KEY_NOT_CONFIGURED');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(row.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(row.auth_tag, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(row.encrypted_key, 'base64')), decipher.final()]).toString('utf8');
}

function requireStudent(req, res) {
  if (!req.session?.user || req.session.user.role !== 'student') {
    res.status(401).json({ success: false, error: 'سجّل الدخول باستخدام Google أولاً لحفظ مفتاحك بأمان.' });
    return false;
  }
  return true;
}

export async function getUserAiKeyStatus(req, res, next) {
  try {
    if (!requireStudent(req, res)) return;
    const result = await query('SELECT provider, model, updated_at FROM user_ai_keys WHERE user_id=$1 LIMIT 1', [req.session.user.id]);
    const row = result.rows[0];
    res.json({ success: true, data: { configured: Boolean(row), provider: row?.provider || 'gemini', model: row?.model || 'gemini-2.5-flash', updatedAt: row?.updated_at || null } });
  } catch (err) { next(err); }
}

export async function saveUserAiKey(req, res, next) {
  try {
    if (!requireStudent(req, res)) return;
    const schema = z.object({
      apiKey: z.string().trim().min(20).max(500),
      provider: z.enum(['gemini', 'openai-compatible']).default('gemini'),
      model: z.string().trim().min(2).max(120).default('gemini-2.5-flash'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: 'تحقق من المفتاح واسم النموذج.' });
    if (!encryptionKey()) return res.status(503).json({ success: false, error: 'لم يكتمل إعداد تشفير المفاتيح في الخادم بعد.' });
    const encrypted = encryptKey(parsed.data.apiKey);
    await query(
      `INSERT INTO user_ai_keys (user_id, provider, model, encrypted_key, iv, auth_tag)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id) DO UPDATE SET provider=EXCLUDED.provider, model=EXCLUDED.model,
         encrypted_key=EXCLUDED.encrypted_key, iv=EXCLUDED.iv, auth_tag=EXCLUDED.auth_tag, updated_at=NOW()`,
      [req.session.user.id, parsed.data.provider, parsed.data.model, encrypted.encrypted_key, encrypted.iv, encrypted.auth_tag]
    );
    res.json({ success: true, message: 'حُفظ مفتاحك مشفّراً في حسابك. لن يظهر المفتاح مرة أخرى في الواجهة.' });
  } catch (err) { next(err); }
}

export async function deleteUserAiKey(req, res, next) {
  try {
    if (!requireStudent(req, res)) return;
    await query('DELETE FROM user_ai_keys WHERE user_id=$1', [req.session.user.id]);
    res.json({ success: true, message: 'حُذف مفتاح الذكاء الاصطناعي من حسابك.' });
  } catch (err) { next(err); }
}

export async function loadUserAiKey(userId) {
  const result = await query('SELECT provider, model, encrypted_key, iv, auth_tag FROM user_ai_keys WHERE user_id=$1 LIMIT 1', [userId]);
  if (!result.rows.length) return null;
  return { apiKey: decryptStoredKey(result.rows[0]), provider: result.rows[0].provider, model: result.rows[0].model };
}
