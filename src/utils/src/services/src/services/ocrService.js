import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';
import { cleanDisplayText } from '../utils/arabicText.js';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const ALLOWED_FORMATS = new Set(['jpeg', 'jpg', 'png', 'webp']);
const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

class OcrService {
  /**
   * جلب إعدادات OCR الحالية (تجمع بين متغيرات البيئة وإعدادات لوحة الإدارة)
   */
  async getConfig() {
    let dbConfig = {};
    try {
      const res = await query(`SELECT value FROM settings WHERE key = 'ocr_config' LIMIT 1`);
      if (res.rows.length > 0) {
        dbConfig = res.rows[0].value || {};
      }
    } catch {
      // الاعتماد على متغيرات البيئة في حال تعذر الوصول للجدول مؤقتاً
    }

    return {
      provider: dbConfig.provider || env.ocr.provider || 'tesseract',
      apiUrl: dbConfig.apiUrl || env.ocr.apiUrl || '',
      apiKey: env.ocr.apiKey || '', // المفتاح يُقرأ من البيئة فقط للأمان
      enabled: dbConfig.enabled !== false,
    };
  }

  /**
   * التحقق الصارم من سلامة الصورة ونوعها الفعلي وحجمها
   */
  async validateImage(buffer, declaredMimeType, maxBytes = MAX_IMAGE_SIZE_BYTES) {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error('ملف الصورة فارغ أو غير صالح.');
    }

    if (buffer.length > maxBytes) {
      const maxMb = Math.round(maxBytes / (1024 * 1024));
      throw new Error(`حجم الصورة يتجاوز الحد المسموح به (${maxMb} ميجابايت).`);
    }

    if (declaredMimeType && !ALLOWED_MIME_TYPES.has(declaredMimeType.toLowerCase())) {
      throw new Error('صيغة الملف غير مدعومة. الصيغ المسموحة: JPG, JPEG, PNG, WEBP.');
    }

    // فحص التوقيع الفعلي للصورة باستخدام sharp لمنع الملفات الضارة المموهة
    let metadata;
    try {
      metadata = await sharp(buffer).metadata();
    } catch {
      throw new Error('تعذر قراءة الصورة؛ الملف تالف أو ليس صورة حقيقية.');
    }

    if (!metadata.format || !ALLOWED_FORMATS.has(metadata.format.toLowerCase())) {
      throw new Error('نوع الصورة الفعلي غير مدعوم. يُرجى رفع صورة بصيغة JPG أو PNG أو WEBP.');
    }

    if (!metadata.width || !metadata.height || metadata.width < 30 || metadata.height < 30) {
      throw new Error('أبعاد الصورة صغيرة جداً ولا يمكن قراءة النص منها.');
    }

    return metadata;
  }

  /**
   * تحسين جودة الصورة قبل التعرف الضوئي لرفع دقة قراءة الخط العربي
   */
  async preprocessImage(buffer) {
    const metadata = await sharp(buffer).metadata();
    let pipeline = sharp(buffer)
      .rotate() // تصحيح اتجاه الصورة تلقائياً حسب EXIF
      .grayscale() // تحويل إلى تدرج رمادي
      .normalize() // تحسين التباين بين النص والخلفية
      .sharpen({ sigma: 1.2 }); // زيادة حدة الحروف العربية

    // تكبير الصور الصغيرة لتحسين دقة Tesseract
    if (metadata.width && metadata.width < 1200) {
      pipeline = pipeline.resize({
        width: Math.min(metadata.width * 2, 2200),
        withoutEnlargement: false,
      });
    }

    return pipeline.png().toBuffer();
  }

  /**
   * استخراج النص باستخدام محرك Tesseract المحلي (اللغة العربية + الإنجليزية للرموز)
   */
  async extractWithTesseract(processedBuffer) {
    const worker = await createWorker(['ara', 'eng']);
    try {
      const { data } = await worker.recognize(processedBuffer);
      return {
        text: data?.text || '',
        confidence: data?.confidence || 0,
      };
    } finally {
      await worker.terminate();
    }
  }

  /**
   * استخراج النص عبر مزود خارجي (Vision API متوافق مع OpenAI)
   */
  async extractWithExternalApi(imageBuffer, config) {
    if (!config.apiKey || !config.apiUrl) {
      throw new Error('مزود OCR الخارجي غير مهيأ بمفتاح أو رابط اتصال.');
    }

    const base64Image = imageBuffer.toString('base64');
    const endpoint = `${config.apiUrl.replace(/\/$/, '')}/chat/completions`;

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0,
        max_tokens: 1000,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'استخرج النص العربي الموجود في هذه الصورة بدقة تامة كما هو مكتوب دون شرح أو إضافة. إذا كان هناك أكثر من سؤال، افصل بين كل سؤال بسطر جديد.',
              },
              {
                type: 'image_url',
                image_url: {
                  url: `data:image/png;base64,${base64Image}`,
                },
              },
            ],
          },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`فشل الاتصال بمزود OCR الخارجي (رمز الحالة: ${response.status}).`);
    }

    const data = await response.json();
    const extracted = data?.choices?.[0]?.message?.content || '';
    return {
      text: extracted,
      confidence: 95,
    };
  }

  /**
   * اكتشاف وتفكيك الأسئلة المتعددة داخل الصورة الواحدة
   */
  splitMultipleQuestions(rawText) {
    const cleaned = cleanDisplayText(rawText);
    if (!cleaned) return [];

    // أنماط ترقيم الأسئلة الشائعة في الاختبارات والكتب المدرسية
    const questionSplitter = /(?=(?:^|\n)\s*(?:س\s*\d+|السؤال\s*(?:الأول|الثاني|الثالث|الرابع|الخامس|\d+)|[\d٠-٩]+\s*[-–.)]))/g;
    const parts = cleaned
      .split(questionSplitter)
      .map((part) => part.trim())
      .filter((part) => part.length >= 6);

    return parts.length > 1 ? parts : [cleaned];
  }

  /**
   * الدالة الرئيسية لمعالجة صورة السؤال وإرجاع النص المستخرج
   */
  async processQuestionImage(fileBuffer, mimeType) {
    const config = await this.getConfig();
    if (!config.enabled) {
      throw new Error('خدمة قراءة الصور (OCR) معطلة حالياً من قبل الإدارة.');
    }

    await this.validateImage(fileBuffer, mimeType);
    const enhancedBuffer = await this.preprocessImage(fileBuffer);

    let result;
    if (config.provider === 'external_api') {
      result = await this.extractWithExternalApi(enhancedBuffer, config);
    } else {
      result = await this.extractWithTesseract(enhancedBuffer);
    }

    const cleanedText = cleanDisplayText(result.text);

    // التحقق من وجود نص عربي أو محتوى مقروء فعلياً
    const hasReadableChars = /[\u0600-\u06FFa-zA-Z0-9]{2,}/.test(cleanedText);
    if (!cleanedText || !hasReadableChars) {
      return {
        success: false,
        text: '',
        questions: [],
        provider: config.provider,
        message: 'لم يتم العثور على نص واضح في الصورة. يرجى التأكد من وضوح الإضاءة والخط أو كتابة السؤال يدوياً.',
      };
    }

    const questions = this.splitMultipleQuestions(cleanedText);

    return {
      success: true,
      text: cleanedText,
      questions,
      hasMultipleQuestions: questions.length > 1,
      confidence: Math.round(result.confidence || 0),
      provider: config.provider,
    };
  }

  /**
   * فحص حالة خدمة OCR للوحة الإدارة
   */
  async checkHealth() {
    const config = await this.getConfig();
    if (!config.enabled) {
      return { ok: false, provider: config.provider, status: 'disabled', message: 'معطلة من الإعدادات' };
    }

    if (config.provider === 'external_api') {
      const configured = Boolean(config.apiKey && config.apiUrl);
      return {
        ok: configured,
        provider: 'external_api',
        status: configured ? 'ready' : 'unconfigured',
        message: configured ? 'مزود OCR الخارجي مهيأ' : 'مفتاح أو رابط OCR الخارجي غير متوفر',
      };
    }

    return {
      ok: true,
      provider: 'tesseract',
      status: 'ready',
      message: 'محرك Tesseract المحلي جاهز (يدعم العربية)',
    };
  }
}

export const ocrService = new OcrService();
