import pdfParse from 'pdf-parse';
import mammoth from 'mammoth';
import { query, withTransaction } from '../db/pool.js';
import { storageService } from './storageService.js';
import { ocrService } from './ocrService.js';
import { aiService } from './aiService.js';
import { normalizeArabic, cleanDisplayText, chunkPageText } from '../utils/arabicText.js';

class IndexingService {
  /**
   * استخراج الصفحات من ملف PDF مع الحفاظ على رقم كل صفحة بدقة
   */
  async extractPdfPages(buffer) {
    const pages = [];
    let currentPage = 0;

    const options = {
      pagerender: async (pageData) => {
        currentPage += 1;
        const textContent = await pageData.getTextContent();
        let lastY = null;
        let pageText = '';

        for (const item of textContent.items) {
          if (lastY !== null && Math.abs(lastY - item.transform[5]) > 5) {
            pageText += '\n';
          } else if (pageText.length > 0 && !pageText.endsWith(' ')) {
            pageText += ' ';
          }
          pageText += item.str;
          lastY = item.transform[5];
        }

        pages.push({
          pageNumber: currentPage,
          text: cleanDisplayText(pageText),
        });
        return pageText;
      },
    };

    const parsed = await pdfParse(buffer, options);
    return {
      pages,
      totalPages: parsed.numpages || pages.length,
    };
  }

  /**
   * استخراج النص من ملف DOCX وتقسيمه إلى صفحات تقديرية
   */
  async extractDocxPages(buffer) {
    const result = await mammoth.extractRawText({ buffer });
    const fullText = cleanDisplayText(result.value || '');
    if (!fullText) return { pages: [], totalPages: 0 };

    const charsPerPage = 1800;
    const pages = [];
    for (let i = 0; i < fullText.length; i += charsPerPage) {
      pages.push({
        pageNumber: pages.length + 1,
        text: fullText.slice(i, i + charsPerPage).trim(),
      });
    }
    return { pages, totalPages: pages.length };
  }

  /**
   * استخراج النص من ملف TXT
   */
  extractTxtPages(buffer) {
    const fullText = cleanDisplayText(buffer.toString('utf-8'));
    if (!fullText) return { pages: [], totalPages: 0 };

    const rawPages = fullText.split(/\f+/);
    const pages = rawPages
      .map((text, idx) => ({
        pageNumber: idx + 1,
        text: cleanDisplayText(text),
      }))
      .filter((p) => p.text.length > 0);

    return { pages, totalPages: pages.length };
  }

  /**
   * استخراج النص من صورة صفحة كتاب عبر OCR
   */
  async extractImagePage(buffer, mimeType) {
    const ocrResult = await ocrService.processQuestionImage(buffer, mimeType);
    if (!ocrResult.success || !ocrResult.text) {
      return { pages: [], totalPages: 0 };
    }
    return {
      pages: [{ pageNumber: 1, text: ocrResult.text }],
      totalPages: 1,
    };
  }

  /**
   * تنفيذ عملية الفهرسة الكاملة لكتاب مسجل في قاعدة البيانات
   */
  async indexBook(bookId) {
    const bookRes = await query(`SELECT * FROM books WHERE id = $1`, [bookId]);
    if (bookRes.rows.length === 0) {
      throw new Error('الكتاب المطلوب فهرسته غير موجود.');
    }
    const book = bookRes.rows[0];

    // تسجيل بدء عملية الفهرسة
    const jobRes = await query(
      `INSERT INTO import_jobs (book_id, source_id, status, details)
       VALUES ($1, $2, 'running', $3) RETURNING id`,
      [book.id, book.source_id, `بدء فهرسة الكتاب: ${book.title}`]
    );
    const jobId = jobRes.rows[0].id;

    await query(
      `UPDATE books SET indexing_status = 'processing', error_message = NULL, updated_at = NOW() WHERE id = $1`,
      [book.id]
    );

    try {
      const fileBuffer = await storageService.getFileBuffer(book.file_path);
      const ext = book.file_type.toLowerCase();

      let extracted;
      if (ext === 'pdf') {
        extracted = await this.extractPdfPages(fileBuffer);
      } else if (ext === 'docx') {
        extracted = await this.extractDocxPages(fileBuffer);
      } else if (ext === 'txt') {
        extracted = this.extractTxtPages(fileBuffer);
      } else if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
        extracted = await this.extractImagePage(fileBuffer, `image/${ext === 'jpg' ? 'jpeg' : ext}`);
      } else {
        throw new Error(`صيغة الملف (${ext}) غير مدعومة للفهرسة.`);
      }

      const validPages = extracted.pages.filter((p) => p.text && p.text.trim().length > 15);
      if (validPages.length === 0) {
        throw new Error('لم يتم استخراج أي نص قابل للفهرسة من الملف (قد يكون ملف PDF ممسوحاً ضوئياً كصور).');
      }

      // بناء المقاطع (Chunks) مع الحفاظ على رقم الصفحة
      const allChunks = [];
      let globalChunkIdx = 0;

      for (const page of validPages) {
        const pageChunks = chunkPageText(page.text, 900, 150);
        for (const chunkContent of pageChunks) {
          const normalized = normalizeArabic(chunkContent);
          if (normalized.length < 10) continue;

          allChunks.push({
            pageNumber: page.pageNumber,
            chunkIndex: globalChunkIdx++,
            content: chunkContent,
            normalizedContent: normalized,
          });
        }
      }

      if (allChunks.length === 0) {
        throw new Error('فشل تقسيم النص المستخرج إلى مقاطع بحث صالحة.');
      }

      // حفظ المقاطع داخل معاملة قاعدة بيانات آمنة
      const insertedChunks = await withTransaction(async (client) => {
        await client.query(`DELETE FROM book_chunks WHERE book_id = $1`, [book.id]);

        const created = [];
        for (const ch of allChunks) {
          const ins = await client.query(
            `INSERT INTO book_chunks (
              book_id, grade_id, subject_id, page_number, chunk_index,
              content, normalized_content, search_vector
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, to_tsvector('simple', $7))
            RETURNING id, normalized_content`,
            [
              book.id,
              book.grade_id,
              book.subject_id,
              ch.pageNumber,
              ch.chunkIndex,
              ch.content,
              ch.normalizedContent,
            ]
          );
          created.push(ins.rows[0]);
        }

        const finalPageCount = book.page_count > 0 ? book.page_count : extracted.totalPages;
        await client.query(
          `UPDATE books
           SET indexing_status = 'indexed',
               page_count = $2,
               error_message = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [book.id, finalPageCount]
        );

        return created;
      });

      // توليد Embeddings دلالية في الخلفية إذا كانت خدمة الذكاء الاصطناعي مهيأة
      this.generateEmbeddingsInBackground(insertedChunks).catch((err) => {
        console.warn('Embedding generation skipped or failed:', err.message);
      });

      await query(
        `UPDATE import_jobs
         SET status = 'completed',
             details = $2,
             finished_at = NOW()
         WHERE id = $1`,
        [jobId, `تمت الفهرسة بنجاح: ${allChunks.length} مقطع من ${extracted.totalPages} صفحة.`]
      );

      return {
        success: true,
        bookId: book.id,
        chunksCount: allChunks.length,
        totalPages: extracted.totalPages,
      };
    } catch (err) {
      await query(
        `UPDATE books
         SET indexing_status = 'failed',
             error_message = $2,
             updated_at = NOW()
         WHERE id = $1`,
        [book.id, err.message]
      );

      await query(
        `UPDATE import_jobs
         SET status = 'failed',
             error_log = $2,
             finished_at = NOW()
         WHERE id = $1`,
        [jobId, err.message]
      );

      throw err;
    }
  }

  /**
   * توليد التضمينات الدلالية (Embeddings) للمقاطع عند توفر مزود AI
   */
  async generateEmbeddingsInBackground(chunks) {
    const aiConfig = await aiService.getConfig();
    if (!aiConfig.isConfigured || !aiConfig.enabled) return;

    for (const chunk of chunks) {
      const vector = await aiService.createEmbedding(chunk.normalized_content);
      if (vector && Array.isArray(vector)) {
        await query(
          `INSERT INTO embeddings (chunk_id, model, vector)
           VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (chunk_id) DO UPDATE SET vector = EXCLUDED.vector, model = EXCLUDED.model`,
          [chunk.id, 'text-embedding-3-small', JSON.stringify(vector)]
        );
      }
    }
  }
}

export const indexingService = new IndexingService();

