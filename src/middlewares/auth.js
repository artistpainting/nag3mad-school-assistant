import crypto from 'node:crypto';
import { query } from '../db/pool.js';

export function requireAdmin(req, res, next) {
  if (!req.session || !req.session.user || req.session.user.role !== 'admin') {
    return res.status(401).json({
      success: false,
      error: 'غير مصرح لك بالوصول. يُرجى تسجيل الدخول كمشرف.',
    });
  }
  next();
}

export function ensureCsrfToken(req, res, next) {
  if (!req.session) return next();
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }
  res.locals.csrfToken = req.session.csrfToken;
  next();
}

export function verifyCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }
  const token = req.headers['x-csrf-token'];
  if (!req.session || !req.session.csrfToken || token !== req.session.csrfToken) {
    return res.status(403).json({
      success: false,
      error: 'رمز الحماية (CSRF) غير صالح أو منتهي الصلاحية. حدّث الصفحة وحاول مجدداً.',
    });
  }
  next();
}

export async function logAudit(req, { action, entityType = null, entityId = null, metadata = {} }) {
  try {
    const userId = req.session?.user?.id || null;
    const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
    await query(
      `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, metadata, ip_address)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [userId, action, entityType, entityId ? String(entityId) : null, JSON.stringify(metadata), String(ip)]
    );
  } catch (err) {
    console.error('Audit log error:', err.message);
  }
}
