import { createWorker } from 'tesseract.js';
import sharp from 'sharp';
import { env } from '../config/env.js';

class OcrService {
  async processQuestionImage(buffer, mimeType = '') {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return { success: false, message: 'ملف الصورة فارغ أو غير صالح.' };
    }

    if (!String(mimeType).startsWith('image/')) {
      return { success: false, message: 'الملف المحدد ليس صورة صالحة.' };
    }

    let worker;
    try {
      // تحسين وضوح الصورة قبل تمريرها إلى محرك التعرّف.
      const image = await sharp(buffer, { failOn: 'none' })
        .rotate()
        .resize({ width: 2200, height: 2200, fit: 'inside', withoutEnlargement: true })
        .grayscale()
        .normalize()
        .png()
        .toBuffer();

      worker = await createWorker('ara+eng');
      const result = await worker.recognize(image);
      const text = String(result?.data?.text || '').trim();

      if (!text) {
        return {
          success: false,
          message: 'لم أتمكن من قراءة نص واضح في الصورة. جرّب صورة أوضح وبإضاءة جيدة.',
        };
      }

      return {
        success: true,
        text,
        confidence: Number.isFinite(result?.data?.confidence)
          ? Math.round(result.data.confidence)
          : null,
      };
    } catch (error) {
      console.error('[OCR] image processing failed:', error?.message || error);
      return {
        success: false,
        message: 'تعذّرت قراءة الصورة حالياً. أعد المحاولة بصورة واضحة أو اكتب السؤال يدوياً.',
      };
    } finally {
      if (worker) {
        try {
          await worker.terminate();
        } catch (error) {
          console.warn('[OCR] worker cleanup failed:', error?.message || error);
        }
      }
    }
  }

  async checkHealth() {
    return {
      ok: true,
      provider: env.ocr.provider || 'tesseract',
      engine: 'tesseract.js',
      languages: ['ara', 'eng'],
    };
  }
}

export const ocrService = new OcrService();
