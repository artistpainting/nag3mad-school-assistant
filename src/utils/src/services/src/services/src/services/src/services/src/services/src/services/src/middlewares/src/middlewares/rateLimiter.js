import rateLimit from 'express-rate-limit';

export const askLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // ساعة واحدة
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'لقد تجاوزت الحد المسموح من الأسئلة في الساعة. يُرجى الانتظار قليلاً ثم المحاولة.',
  },
});

export const ocrLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'تم تجاوز الحد المسموح لقراءة الصور في الساعة.',
  },
});

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 دقيقة
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'محاولات تسجيل دخول كثيرة. يُرجى المحاولة بعد 15 دقيقة.',
  },
});
