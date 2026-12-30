import crypto from 'node:crypto';

/**
 * تطبيع النص العربي لأغراض البحث والفهرسة مع الحفاظ على بنية الكلمات
 */
export function normalizeArabic(text = '') {
  if (!text || typeof text !== 'string') return '';

  return text
    // إزالة التشكيل وعلامات الضبط
    .replace(/[\u064B-\u065F\u0670]/g, '')
    // إزالة التطويل (الكشيدة)
    .replace(/\u0640/g, '')
    // توحيد أشكال الألف (أ، إ، آ -> ا)
    .replace(/[\u0622\u0623\u0625]/g, '\u0627')
    // توحيد الألف المقصورة إلى ياء (ى -> ي)
    .replace(/\u0649/g, '\u064A')
    // توحيد التاء المربوطة إلى هاء في الفهرس فقط (ة -> ه)
    .replace(/\u0629/g, '\u0647')
    // توحيد الهمزات على واو وياء
    .replace(/\u0624/g, '\u0648')
    .replace(/\u0626/g, '\u064A')
    // إزالة الرموز غير الحرفية أو الرقمية مع الإبقاء على المسافات
    .replace(/[^\u0600-\u06FFa-zA-Z0-9\s]/g, ' ')
    // توحيد المسافات المتعددة
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * تنظيف النص الأصلي للعرض مع الحفاظ على التشكيل وعلامات الترقيم السليمة
 */
export function cleanDisplayText(text = '') {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * تقسيم نص الصفحة إلى مقاطع (Chunks) متداخلة للحفاظ على السياق
 */
export function chunkPageText(pageText, maxChunkSize = 900, overlap = 150) {
  const cleaned = cleanDisplayText(pageText);
  if (!cleaned) return [];

  if (cleaned.length <= maxChunkSize) {
    return [cleaned];
  }

  const chunks = [];
  let start = 0;

  while (start < cleaned.length) {
    let end = start + maxChunkSize;

    if (end < cleaned.length) {
      // محاولة القطع عند نهاية جملة أو مسافة لتجنب بتر الكلمات
      const lastPeriod = cleaned.lastIndexOf('.', end);
      const lastNewline = cleaned.lastIndexOf('\n', end);
      const lastSpace = cleaned.lastIndexOf(' ', end);

      const breakPoint = Math.max(lastPeriod, lastNewline, lastSpace);
      if (breakPoint > start + maxChunkSize * 0.5) {
        end = breakPoint + 1;
      }
    }

    const slice = cleaned.slice(start, end).trim();
    if (slice.length > 20) {
      chunks.push(slice);
    }

    if (end >= cleaned.length) break;
    start = Math.max(end - overlap, start + 1);
  }

  return chunks;
}

/**
 * حساب بصمة SHA-256 للملف لاكتشاف التكرار
 */
export function computeSha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * تجزئة عنوان IP لحماية خصوصية الطالب في السجلات
 */
export function hashClientIp(ip = '') {
  return crypto.createHash('sha256').update(String(ip)).digest('hex').slice(0, 32);
}
