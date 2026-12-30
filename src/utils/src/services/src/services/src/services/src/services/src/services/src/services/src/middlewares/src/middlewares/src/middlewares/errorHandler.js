import { env } from '../config/env.js';

export function notFoundHandler(req, res) {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({
      success: false,
      error: 'المسار المطلوب غير موجود.',
    });
  }
  res.status(404).send('الصفحة غير موجودة');
}

export function errorHandler(err, req, res, _next) {
  if (!env.isProd) {
    console.error('Server Error:', err);
  } else {
    console.error('Server Error:', err.message);
  }

  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({
      success: false,
      error: 'حجم الملف المرفوع يتجاوز الحد الأقصى المسموح به.',
    });
  }

  const statusCode = err.statusCode || 400;
  res.status(statusCode).json({
    success: false,
    error: err.message || 'حدث خطأ غير متوقع أثناء معالجة الطلب.',
  });
}
