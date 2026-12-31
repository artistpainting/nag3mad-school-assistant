import { z } from 'zod';
import { query } from '../db/pool.js';
import { ragService } from '../services/ragService.js';
import { ocrService } from '../services/ocrService.js';
import { aiService } from '../services/aiService.js';
import { storageService } from '../services/storageService.js';
import { loadUserAiKey } from './userAiKeyController.js';

const askSchema = z.object({
  gradeId: z.string().uuid('معرّف الصف الدراسي غير صالح'),
  subjectId: z.string().uuid('معرّف المادة الدراسية غير صالح'),
  question: z.string().trim().min(3, 'السؤال قصير جداً').max(2000, 'السؤال طويل جداً'),
  inputMethod: z.enum(['text', 'ocr']).optional().default('text'),
  detailed: z.boolean().optional().default(false),
});

export async function getGrades(req, res, next) {
  try {
    const result = await query(
      `SELECT id, name, sort_order FROM grades WHERE is_active = TRUE ORDER BY sort_order ASC, name ASC`
    );
    res.json({ success: true, data: result.rows });
  } catch (err) {
    next(err);
  }
}

export async function getSubjects(req, res, next) {
  try {
    const { gradeId } = req.query;
    if (gradeId) {
      const parsed = z.string().uuid().safeParse(gradeId);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: 'معرّف الصف غير صالح.' });
      }
      const result = await query(
        `SELECT s.id, s.grade_id, s.name
         FROM subjects s
         INNER JOIN grades g ON g.id = s.grade_id
         WHERE s.grade_id = $1 AND s.is_active = TRUE AND g.is_active = TRUE
         ORDER BY s.sort_order ASC, s.name ASC`,
        [gradeId]
      );
      return res.json({ success: true, data: result.rows });
    }

    const result = await query(
      `SELECT s.id, s.grade_id, s.name, g.name AS grade_name
       FROM subjects s
       INNER JOIN grades g ON g.id = s.grade_id
       WHERE s.is_active = TRUE AND g.is_active = TRUE
       ORDER BY g.sort_order ASC, s.sort_order ASC, s.name ASC`
    );
    res.json({ success: true, data: result.rows });
  } catch (err) {
    next(err);
  }
}

export async function askQuestion(req, res, next) {
  try {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues[0]?.message || 'بيانات السؤال غير مكتملة.',
      });
    }

    const clientIp = req.ip || req.headers['x-forwarded-for'] || '';
    const personalAi = req.session?.user?.role === 'student'
      ? await loadUserAiKey(req.session.user.id)
      : null;
    const result = await ragService.answerQuestion({
      ...parsed.data,
      questionText: parsed.data.question,
      clientIp: String(clientIp),
      userApiKey: personalAi?.apiKey || '',
      userAiProvider: personalAi?.provider || 'gemini',
      userAiModel: personalAi?.model || 'gemini-2.5-flash',
    });

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function extractOcrFromImage(req, res, next) {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: 'يُرجى اختيار صورة للسؤال أولاً.',
      });
    }

    const result = await ocrService.processQuestionImage(req.file.buffer, req.file.mimetype);
    if (!result.success) {
      return res.status(422).json({
        success: false,
        error: result.message,
      });
    }

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function getHealth(req, res) {
  let dbOk = false;
  try {
    await query('SELECT 1');
    dbOk = true;
  } catch {
    dbOk = false;
  }

  const [aiStatus, ocrStatus, storageStatus] = await Promise.all([
    aiService.getConfig(),
    ocrService.checkHealth(),
    storageService.checkHealth(),
  ]);

  const healthy = dbOk && storageStatus.ok;
  res.status(healthy ? 200 : 503).json({
    success: healthy,
    service: 'المجيب المدرسي الذكي',
    timestamp: new Date().toISOString(),
    components: {
      database: dbOk ? 'connected' : 'disconnected',
      storage: storageStatus,
      ai: {
        enabled: aiStatus.enabled,
        configured: aiStatus.isConfigured,
        model: aiStatus.model,
      },
      ocr: ocrStatus,
    },
  });
}
