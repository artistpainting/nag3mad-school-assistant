import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';

function redirectWithError(res, message) {
  return res.redirect('/?google_error=' + encodeURIComponent(message));
}

export function startGoogleLogin(req, res) {
  if (!env.google.clientId || !env.google.clientSecret || !env.google.redirectUri) {
    return redirectWithError(res, 'تسجيل Google يحتاج إعداد بيانات OAuth في الخادم أولاً.');
  }
  const state = crypto.randomBytes(32).toString('hex');
  req.session.googleOAuthState = state;
  req.session.save((err) => {
    if (err) return redirectWithError(res, 'تعذر بدء تسجيل الدخول. حاول مجدداً.');
    const params = new URLSearchParams({
      client_id: env.google.clientId,
      redirect_uri: env.google.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + params.toString());
  });
}

export async function finishGoogleLogin(req, res) {
  try {
    const { code, state, error } = req.query;
    if (error) return redirectWithError(res, 'ألغيت عملية تسجيل الدخول باستخدام Google.');
    if (!code || !state || !req.session.googleOAuthState || state !== req.session.googleOAuthState) {
      return redirectWithError(res, 'تعذر التحقق من جلسة Google. أعد المحاولة.');
    }
    delete req.session.googleOAuthState;
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: env.google.clientId,
        client_secret: env.google.clientSecret,
        redirect_uri: env.google.redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!tokenResponse.ok) throw new Error('تعذر إكمال المصادقة مع Google.');
    const tokenData = await tokenResponse.json();
    if (!tokenData.id_token) throw new Error('لم تُرجع Google رمز هوية صالحاً.');
    const verifyResponse = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(tokenData.id_token), { signal: AbortSignal.timeout(15000) });
    if (!verifyResponse.ok) throw new Error('تعذر التحقق من هوية Google.');
    const profile = await verifyResponse.json();
    if (profile.aud !== env.google.clientId || profile.email_verified !== 'true' || !profile.sub || !profile.email) {
      throw new Error('تعذر تأكيد البريد الإلكتروني لدى Google.');
    }
    const role = await query("SELECT id FROM roles WHERE name='student' LIMIT 1");
    if (!role.rows.length) throw new Error('دور المستخدم غير مهيأ؛ أعد تشغيل تهيئة قاعدة البيانات.');
    const existing = await query('SELECT id, role_id FROM users WHERE LOWER(email)=LOWER($1) LIMIT 1', [profile.email]);
    if (existing.rows.length) {
      const admin = await query("SELECT 1 FROM roles WHERE id=$1 AND name='admin'", [existing.rows[0].role_id]);
      if (admin.rows.length) throw new Error('هذا البريد مخصص لحساب الإدارة. استخدم صفحة الأدمن.');
    }
    const userResult = await query(
      `INSERT INTO users (email, password_hash, full_name, role_id, google_sub, is_active)
       VALUES ($1, NULL, $2, $3, $4, TRUE)
       ON CONFLICT (email) DO UPDATE SET
         google_sub = COALESCE(users.google_sub, EXCLUDED.google_sub),
         full_name = EXCLUDED.full_name,
         updated_at = NOW()
       RETURNING id, email, full_name, is_active`,
      [profile.email.toLowerCase(), profile.name || profile.email, role.rows[0].id, profile.sub]
    );
    const user = userResult.rows[0];
    if (!user.is_active) throw new Error('هذا الحساب غير مفعّل. تواصل مع إدارة المنصة.');
    req.session.regenerate((err) => {
      if (err) return redirectWithError(res, 'تعذر إنشاء جلسة الدخول.');
      req.session.user = { id: user.id, email: user.email, fullName: user.full_name, role: 'student', authProvider: 'google' };
      req.session.save((saveErr) => {
        if (saveErr) return redirectWithError(res, 'تعذر حفظ جلسة الدخول.');
        res.redirect('/');
      });
    });
  } catch (err) {
    console.error('Google OAuth error:', err.message);
    redirectWithError(res, err.message || 'تعذر تسجيل الدخول باستخدام Google.');
  }
}

export function getCurrentUser(req, res) {
  const user = req.session?.user;
  if (!user || user.role !== 'student') return res.json({ success: true, authenticated: false });
  res.json({ success: true, authenticated: true, data: { email: user.email, fullName: user.fullName } });
}

export function logoutUser(req, res) {
  req.session.destroy(() => {
    res.clearCookie('nag3mad.sid');
    res.json({ success: true });
  });
}
