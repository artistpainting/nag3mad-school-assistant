import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { storageService } from '../services/storageService.js';
import { aiService } from '../services/aiService.js';
import { ocrService } from '../services/ocrService.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';
import { logAudit } from '../middlewares/auth.js';
import { indexingService } from '../services/indexingService.js';
import { sourceService } from '../services/sourceService.js';
import { backupService } from '../services/backupService.js';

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
      req.session.csrfToken = crypto.randomBytes(24).toString('hex');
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
       ORDER BY g.sort_order ASC, s.sort_order ASC, s.name ASC`
    );
    return res.json({ success: true, data: result.rows });
  } catch (err) {
    next(err);
  }
}

export async function createSubject(req, res, next) {
  try {
    const schema = z.object({
      gradeId: z.string().uuid(),
      name: z.string().trim().min(2).max(150),
      sortOrder: z.number().int().min(0).optional(),
      isActive: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: 'بيانات المادة غير صالحة.' });
    }

    const grade = await query('SELECT id FROM grades WHERE id = $1 AND is_active = TRUE', [parsed.data.gradeId]);
    if (!grade.rows.length) {
      return res.status(400).json({ success: false, error: 'الصف المحدد غير موجود أو غير مفعّل.' });
    }

    const nextOrder = parsed.data.sortOrder ?? (
      await query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM subjects WHERE grade_id = $1', [parsed.data.gradeId])
    ).rows[0].next_order;

    const ins = await query(
      `INSERT INTO subjects (grade_id, name, sort_order, is_active)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [parsed.data.gradeId, parsed.data.name, nextOrder, parsed.data.isActive]
    );
    await logAudit(req, { action: 'create_subject', entityType: 'subject', entityId: ins.rows[0].id });
    return res.status(201).json({ success: true, data: ins.rows[0] });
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
      sortOrder: z.number().int().min(0).optional(),
      isActive: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: 'بيانات التعديل غير صالحة.' });
    }

    const cur = await query('SELECT * FROM subjects WHERE id = $1', [id]);
    if (!cur.rows.length) {
      return res.status(404).json({ success: false, error: 'المادة غير موجودة.' });
    }

    const current = cur.rows[0];
    const nextGradeId = parsed.data.gradeId ?? current.grade_id;
    if (nextGradeId !== current.grade_id) {
      const linkedBooks = await query('SELECT COUNT(*)::int AS count FROM books WHERE subject_id = $1', [id]);
      if (linkedBooks.rows[0].count > 0) {
        return res.status(409).json({
          success: false,
          error: 'لا يمكن نقل المادة إلى صف آخر لوجود كتب مرتبطة بها. احذف الكتب أو أعد ربطها أولاً.',
        });
      }
      const grade = await query('SELECT id FROM grades WHERE id = $1 AND is_active = TRUE', [nextGradeId]);
      if (!grade.rows.length) {
        return res.status(400).json({ success: false, error: 'الصف المحدد غير موجود أو غير مفعّل.' });
      }
    }

    const updated = await query(
      `UPDATE subjects
       SET grade_id = $2, name = $3, sort_order = $4, is_active = $5, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [
        id,
        nextGradeId,
        parsed.data.name ?? current.name,
        parsed.data.sortOrder ?? current.sort_order,
        parsed.data.isActive ?? current.is_active,
      ]
    );
    await logAudit(req, { action: 'update_subject', entityType: 'subject', entityId: id });
    return res.json({ success: true, data: updated.rows[0] });
  } catch (err) {
    next(err);
  }
}

export async function deleteSubject(req, res, next) {
  try {
    const { id } = req.params;
    const used = await query('SELECT COUNT(*)::int AS count FROM books WHERE subject_id = $1', [id]);
    if (!used.rows.length || used.rows[0].count > 0) {
      return res.status(409).json({
        success: false,
        error: used.rows[0]?.count
          ? `لا يمكن حذف المادة لارتباطها بـ (${used.rows[0].count}) كتاب. عطّل المادة بدلاً من حذفها.`
          : 'المادة غير موجودة.',
      });
    }

    const deleted = await query('DELETE FROM subjects WHERE id = $1 RETURNING id', [id]);
    if (!deleted.rows.length) {
      return res.status(404).json({ success: false, error: 'المادة غير موجودة.' });
    }
    await logAudit(req, { action: 'delete_subject', entityType: 'subject', entityId: id });
    return res.json({ success: true, message: 'تم حذف المادة.' });
  } catch (err) {
    next(err);
  }
}

export async function listBooks(req, res, next) {
  try {
    const result = await query(
      `SELECT b.*, g.name AS grade_name, s.name AS subject_name,
              src.name AS source_name,
              (SELECT COUNT(*)::int FROM book_chunks c WHERE c.book_id = b.id) AS chunks_count
       FROM books b
       JOIN grades g ON g.id = b.grade_id
       JOIN subjects s ON s.id = b.subject_id
       LEFT JOIN book_sources src ON src.id = b.source_id
       ORDER BY b.created_at DESC`
    );
    res.json({ success: true, data: result.rows });
  } catch (err) { next(err); }
}

export async function uploadBook(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'يرجى اختيار ملف الكتاب.' });
    const gradeId = req.body.gradeId;
    const subjectId = req.body.subjectId;
    const title = String(req.body.title || req.file.originalname).trim();
    const extension = String(req.file.originalname).split('.').pop()?.toLowerCase() || '';
    const allowedExtensions = new Set(['pdf', 'docx', 'txt', 'jpg', 'jpeg', 'png', 'webp']);
    if (!gradeId || !subjectId) return res.status(400).json({ success: false, error: 'يرجى تحديد الصف والمادة.' });
    if (title.length < 2 || title.length > 255) return res.status(400).json({ success: false, error: 'عنوان الكتاب يجب أن يكون بين حرفين و255 حرفاً.' });
    if (!allowedExtensions.has(extension)) return res.status(400).json({ success: false, error: 'نوع ملف الكتاب غير مدعوم.' });
    const relation = await query(
      `SELECT s.id FROM subjects s
       INNER JOIN grades g ON g.id = s.grade_id
       WHERE s.id = $1 AND s.grade_id = $2 AND s.is_active = TRUE AND g.is_active = TRUE`,
      [subjectId, gradeId]
    );
    if (!relation.rows.length) return res.status(400).json({ success: false, error: 'المادة المحددة لا تتبع الصف المختار أو أنها غير مفعّلة.' });
    const hash = createHash('sha256').update(req.file.buffer).digest('hex');
    const duplicate = await query('SELECT id FROM books WHERE file_hash=$1', [hash]);
    if (duplicate.rows.length) return res.status(409).json({ success: false, error: 'هذا الملف مضاف مسبقاً.' });
    const filePath = await storageService.saveFile(req.file.buffer, {
      folder: 'books', fileName: req.file.originalname, contentType: req.file.mimetype,
    });
    const result = await query(
      `INSERT INTO books (grade_id,subject_id,title,file_name,file_path,file_type,file_hash,indexing_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING *`,
      [gradeId, subjectId, title, req.file.originalname, filePath, req.file.mimetype, hash]
    );
    await logAudit(req, { action: 'upload_book', entityType: 'book', entityId: result.rows[0].id });
    try {
      const indexed = await indexingService.indexBook(result.rows[0].id);
      return res.status(201).json({ success: true, data: { book: result.rows[0], indexing: indexed }, message: 'تم رفع الكتاب وفهرسته بنجاح.' });
    } catch (indexError) {
      return res.status(201).json({ success: true, data: { book: result.rows[0], indexing: { indexed: false, error: indexError.message } }, message: 'تم حفظ الكتاب، لكن تعذرت فهرسته. يمكنك إعادة المحاولة من قائمة الكتب.' });
    }
  } catch (err) { next(err); }
}

export async function reindexBook(req, res, next) {
  try {
    const exists = await query('SELECT id FROM books WHERE id=$1', [req.params.id]);
    if (!exists.rows.length) return res.status(404).json({ success: false, error: 'الكتاب غير موجود.' });
    const result = await indexingService.indexBook(req.params.id);
    await logAudit(req, { action: 'reindex_book', entityType: 'book', entityId: req.params.id });
    return res.json({ success: true, message: 'تمت إعادة الفهرسة بنجاح.', data: result });
  } catch (err) { next(err); }
}

export async function deleteBook(req, res, next) {
  try {
    const found = await query('SELECT file_path FROM books WHERE id=$1', [req.params.id]);
    if (!found.rows.length) return res.status(404).json({ success: false, error: 'الكتاب غير موجود.' });
    await query('DELETE FROM books WHERE id=$1', [req.params.id]);
    await storageService.deleteFile(found.rows[0].file_path);
    await logAudit(req, { action: 'delete_book', entityType: 'book', entityId: req.params.id });
    res.json({ success: true, message: 'تم حذف الكتاب.' });
  } catch (err) { next(err); }
}

export async function listSources(req, res, next) {
  try {
    const result = await query('SELECT * FROM book_sources ORDER BY created_at DESC');
    res.json({ success: true, data: result.rows });
  } catch (err) { next(err); }
}

export async function createSource(req, res, next) {
  try {
    const name = String(req.body.name || '').trim();
    const url = String(req.body.url || '').trim();
    if (!name || !url) return res.status(400).json({ success: false, error: 'اسم المصدر ورابطه مطلوبان.' });
    const result = await query(
      'INSERT INTO book_sources (name,url,source_type) VALUES ($1,$2,$3) RETURNING *',
      [name,url,String(req.body.sourceType || 'web')]
    );
    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (err) { next(err); }
}

export async function testSource(req, res, next) {
  try {
    const result = await sourceService.testSourceAccess(req.params.id);
    await logAudit(req, { action: 'test_source', entityType: 'source', entityId: req.params.id, metadata: result });
    return res.json({ success: true, data: result });
  } catch (err) { next(err); }
}

export async function importFromSourceUrl(req, res, next) {
  try {
    const schema = z.object({
      sourceId: z.string().uuid().optional(),
      directUrl: z.string().url(),
      gradeId: z.string().uuid(),
      subjectId: z.string().uuid(),
      title: z.string().trim().min(2).max(255),
      semester: z.string().trim().max(50).optional(),
      editionYear: z.string().trim().max(20).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: 'بيانات الاستيراد غير مكتملة أو غير صالحة.' });
    const result = await sourceService.importFromDirectUrl(parsed.data);
    await logAudit(req, { action: 'import_book_url', entityType: 'book', entityId: result.bookId });
    return res.status(201).json({
      success: true,
      message: result.indexed ? 'تم استيراد الكتاب وفهرسته.' : 'تم استيراد الكتاب، لكن الفهرسة تحتاج إعادة المحاولة.',
      data: result,
    });
  } catch (err) { next(err); }
}

export async function deleteSource(req, res, next) {
  try {
    await query('DELETE FROM book_sources WHERE id=$1', [req.params.id]);
    res.json({ success: true, message: 'تم حذف المصدر.' });
  } catch (err) { next(err); }
}

export async function updateAiSettings(req, res, next) {
  try {
    const current = await aiService.getConfig();
    const value = {
      enabled: req.body.enabled !== false,
      baseUrl: String(req.body.baseUrl || current.baseUrl).replace(/\/$/, ''),
      model: String(req.body.model || current.model),
      maxTokens: Number(req.body.maxTokens) || current.maxTokens,
      temperature: req.body.temperature === undefined ? current.temperature : Number(req.body.temperature),
    };
    await query(
      `INSERT INTO settings (key,value,is_secret,updated_at) VALUES ('ai_config',$1::jsonb,false,NOW())
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()`,
      [JSON.stringify(value)]
    );
    await logAudit(req, { action: 'update_ai_settings', entityType: 'settings' });
    res.json({ success: true, data: { ...value, apiKeyConfigured: current.isConfigured } });
  } catch (err) { next(err); }
}

export async function testAiConnection(req, res, next) {
  try {
    const result = await aiService.testConnection();
    res.status(result.ok ? 200 : 400).json({ success: result.ok, data: result, error: result.ok ? undefined : result.message });
  } catch (err) { next(err); }
}

export async function getSystemLogs(req, res, next) {
  try {
    const result = await query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200');
    res.json({ success: true, data: result.rows });
  } catch (err) { next(err); }
}

export async function triggerBackup(req, res, next) {
  try {
    const backup = await backupService.createBackup(req.session.user.id);
    await logAudit(req, {
      action: 'create_backup',
      entityType: 'backup',
      entityId: backup.id,
      metadata: { fileSizeBytes: backup.fileSizeBytes },
    });
    return res.status(201).json({
      success: true,
      message: 'تم إنشاء النسخة الاحتياطية بنجاح.',
      data: backup,
    });
  } catch (err) {
    next(err);
  }
}


export async function listBackups(req, res, next) {
  try {
    const result = await query(
      `SELECT id, status, file_path, file_size_bytes, error_message, created_at
       FROM backup_logs
       ORDER BY created_at DESC
       LIMIT 50`
    );
    return res.json({ success: true, data: result.rows });
  } catch (err) {
    next(err);
  }
}

export async function downloadBackup(req, res, next) {
  try {
    const result = await query(
      `SELECT id, status, file_path FROM backup_logs WHERE id = $1 LIMIT 1`,
      [req.params.id]
    );
    if (!result.rows.length || result.rows[0].status !== 'success' || !result.rows[0].file_path) {
      return res.status(404).json({ success: false, error: 'ملف النسخة الاحتياطية غير موجود.' });
    }

    const root = path.resolve(env.storage.localPath, 'backups');
    const filePath = path.resolve(env.storage.localPath, result.rows[0].file_path);
    if (!filePath.startsWith(root + path.sep)) {
      return res.status(400).json({ success: false, error: 'مسار النسخة الاحتياطية غير صالح.' });
    }

    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      return res.status(404).json({ success: false, error: 'ملف النسخة غير موجود على وحدة التخزين.' });
    }
    if (!stat.isFile()) {
      return res.status(404).json({ success: false, error: 'ملف النسخة غير صالح.' });
    }

    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', `attachment; filename="nag3mad-backup-${result.rows[0].id}.tar.gz"`);
    const stream = fs.createReadStream(filePath);
    stream.on('error', next);
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
}
