import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { query, withTransaction } from '../db/pool.js';
import { storageService } from '../services/storageService.js';
import { indexingService } from '../services/indexingService.js';
import { sourceService } from '../services/sourceService.js';
import { aiService } from '../services/aiService.js';
import { ocrService } from '../services/ocrService.js';
import { backupService } from '../services/backupService.js';
import { computeSha256 } from '../utils/arabicText.js';
import { logAudit } from '../middlewares/auth.js';

// --- المصادقة ---
export async function adminLogin(req, res, next) {
  try {
    const schema = z.object({
      email: z.string().email('البريد الإلكتروني غير صالح'),
      password: z.string().min(6, 'كلمة المرور غير صالحة'),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: parsed.error.issues[0].message });
    }

    const userRes = await query(
      `SELECT u.id, u.email, u.password_hash, u.full_name, u.is_active, r.name AS role
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       WHERE LOWER(u.email) = LOWER($1) LIMIT 1`,
      [parsed.data.email]
    );

    if (userRes.rows.length === 0) {
      return res.status(401).json({ success: false, error: 'بيانات الدخول غير صحيحة.' });
    }

    const user = userRes.rows[0];
    if (!user.is_active || user.role !== 'admin') {
      return res.status(403).json({ success: false, error: 'هذا الحساب غير مفعّل أو لا يملك صلاحيات الإدارة.' });
    }

    const match = await bcrypt.compare(parsed.data.password, user.password_hash);
    if (!match) {
      return res.status(401).json({ success: false, error: 'بيانات الدخول غير صحيحة.' });
    }

    req.session.regenerate(async (err) => {
      if (err) return next(err);
      req.session.user = {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
      };
      await logAudit(req, { action: 'admin_login', entityType: 'user', entityId: user.id });
      res.json({
        success: true,
        data: {
          user: req.session.user,
          csrfToken: req.session.csrfToken,
        },
      });
    });
  } catch (err) {
    next(err);
  }
}

export async function adminLogout(req, res) {
  await logAudit(req, { action: 'admin_logout' });
  req.session.destroy(() => {
    res.clearCookie('nag3mad.sid');
    res.json({ success: true, message: 'تم تسجيل الخروج بنجاح.' });
  });
}

export function getAdminSession(req, res) {
  if (!req.session?.user) {
    return res.status(401).json({ success: false, authenticated: false });
  }
  res.json({
    success: true,
    authenticated: true,
    data: {
      user: req.session.user,
      csrfToken: req.session.csrfToken,
    },
  });
}

// --- لوحة التحكم ---
export async function getDashboardStats(req, res, next) {
  try {
    const [booksStats, questionsStats, aiConfig, ocrHealth, storageHealth] = await Promise.all([
      query(`
        SELECT
          COUNT(*)::int AS total_books,
          COUNT(*) FILTER (WHERE indexing_status = 'indexed')::int AS indexed_books,
          COUNT(*) FILTER (WHERE indexing_status = 'failed')::int AS failed_books,
          COUNT(*) FILTER (WHERE indexing_status IN ('pending', 'processing'))::int AS pending_books
        FROM books
      `),
      query(`
        SELECT
          COUNT(*)::int AS total_questions,
          COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::int AS today_questions
        FROM questions
      `),
      aiService.getConfig(),
      ocrService.checkHealth(),
      storageService.checkHealth(),
    ]);

    res.json({
      success: true,
      data: {
        books: booksStats.rows[0],
        questions: questionsStats.rows[0],
        services: {
          database: { ok: true, message: 'متصلة وتعمل بكفاءة' },
          ai: {
            ok: aiConfig.enabled && aiConfig.isConfigured,
            enabled: aiConfig.enabled,
            configured: aiConfig.isConfigured,
            baseUrl: aiConfig.baseUrl,
            model: aiConfig.model,
            maxTokens: aiConfig.maxTokens,
            temperature: aiConfig.temperature,
          },
          ocr: ocrHealth,
          storage: storageHealth,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

// --- إدارة الصفوف ---
export async function listGrades(req, res, next) {
  try {
    const result = await query(
      `SELECT g.*, COUNT(s.id)::int AS subjects_count
       FROM grades g
       LEFT JOIN subjects s ON s.grade_id = g.id
       GROUP BY g.id
       ORDER BY g.sort_order ASC, g.name ASC`
    );
    res.json({ success: true, data: result.rows });
  } catch (err) {
    next(err);
  }
}

export async function createGrade(req, res, next) {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(100),
      sortOrder: z.number().int().optional().default(0),
      isActive: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: 'بيانات الصف غير صالحة.' });

    const ins = await query(
      `INSERT INTO grades (name, sort_order, is_active) VALUES ($1, $2, $3) RETURNING *`,
      [parsed.data.name, parsed.data.sortOrder, parsed.data.isActive]
    );
    await logAudit(req, { action: 'create_grade', entityType: 'grade', entityId: ins.rows[0].id });
    res.status(201).json({ success: true, data: ins.rows[0] });
  } catch (err) {
    next(err);
  }
}

export async function updateGrade(req, res, next) {
  try {
    const { id } = req.params;
    const schema = z.object({
      name: z.string().trim().min(2).max(100).optional(),
      sortOrder: z.number().int().optional(),
      isActive: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: 'بيانات التعديل غير صالحة.' });

    const current = await query(`SELECT * FROM grades WHERE id = $1`, [id]);
    if (current.rows.length === 0) return res.status(404).json({ success: false, error: 'الصف غير موجود.' });

    const g = current.rows[0];
    const updated = await query(
      `UPDATE grades SET name = $2, sort_order = $3, is_active = $4, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [
        id,
        parsed.data.name ?? g.name,
        parsed.data.sortOrder ?? g.sort_order,
        parsed.data.isActive ?? g.is_active,
      ]
    );
    await logAudit(req, { action: 'update_grade', entityType: 'grade', entityId: id });
    res.json({ success: true, data: updated.rows[0] });
  } catch (err) {
    next(err);
  }
}

export async function deleteGrade(req, res, next) {
  try {
    const { id } = req.params;
    const check = await query(
      `SELECT
        (SELECT COUNT(*)::int FROM subjects WHERE grade_id = $1) AS subjects_count,
        (SELECT COUNT(*)::int FROM books WHERE grade_id = $1) AS books_count`,
      [id]
    );
    const { subjects_count, books_count } = check.rows[0];
    if (subjects_count > 0 || books_count > 0) {
      return res.status(400).json({
        success: false,
        error: `لا يمكن حذف الصف لارتباطه بـ (${subjects_count}) مادة و (${books_count}) كتاب. يمكنك تعطيله بدلاً من الحذف.`,
      });
    }

    await query(`DELETE FROM grades WHERE id = $1`, [id]);
    await logAudit(req, { action: 'delete_grade', entityType: 'grade', entityId: id });
    res.json({ success: true, message: 'تم حذف الصف بنجاح.' });
  } catch (err) {
    next(err);
  }
}

// --- إدارة المواد ---
export async function listSubjects(req, res, next) {
  try {
    const result = await query(
      `SELECT s.*, g.name AS grade_name, COUNT(b.id)::int AS books_count
       FROM subjects s
       INNER JOIN grades g ON g.id = s.grade_id
       LEFT JOIN books b ON b.subject_id = s.id
       GROUP BY s.id, g.name, g.sort_order
       ORDER BY g.sort_order ASC, s.name ASC`
    );
    res.json({ success: true, data: result.rows });
  } catch (err) {
    next(err);
  }
}

export async function createSubject(req, res, next) {
  try {
    const schema = z.object({
      gradeId: z.string().uuid(),
      name: z.string().trim().min(2).max(150),
      isActive: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: 'بيانات المادة غير صالحة.' });

    const ins = await query(
      `INSERT INTO subjects (grade_id, name, is_active) VALUES ($1, $2, $3) RETURNING *`,
      [parsed.data.gradeId, parsed.data.name, parsed.data.isActive]
    );
    await logAudit(req, { action: 'create_subject', entityType: 'subject', entityId: ins.rows[0].id });
    res.status(201).json({ success: true, data: ins.rows[0] });
  } catch (err) {
    next(err);
  }
}

export async function updateSubject(req, res, next) {
  try {
    const { id } = req.params;
    const schema = z.object({
      gradeId: z.string().uuid().optional(),
      name: z.string().trim().min(2).max(150).optional(),
      isActive: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: 'بيانات التعديل غير صالحة.' });

    const cur = await query(`SELECT * FROM subjects WHERE id = $1`, [id]);
    if (cur.rows.length === 0) return res.status(404).json({ success: false, error: 'المادة غير موجودة.' });

    const s = cur.rows[0];
    const updated = await query(
      `UPDATE subjects SET grade_id = $2, name = $3, is_active = $4, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id, parsed.data.gradeId ?? s.grade_id, parsed.data.name ?? s.name, parsed.data.isActive ?? s.is_active]
    );
    await logAudit(req, { action: 'update_subject', entityType: 'subject', entityId: id });
