import pdfParse from 'pdf-parse';
import mammoth from 'mammoth';
import { query, withTransaction } from '../db/pool.js';
import { storageService } from './storageService.js';
import { ocrService } from './ocrService.js';
import { chunkPageText, normalizeArabic } from '../utils/arabicText.js';

function extensionOf(book) {
  const name = String(book.file_name || '').toLowerCase();
  const fromName = name.includes('.') ? name.split('.').pop() : '';
  const type = String(book.file_type || '').toLowerCase();
  if (['pdf','docx','txt','jpg','jpeg','png','webp'].includes(fromName)) return fromName;
  if (type.includes('pdf')) return 'pdf';
  if (type.includes('wordprocessingml')) return 'docx';
  if (type.startsWith('text/')) return 'txt';
  if (type.startsWith('image/')) return type.split('/')[1] === 'jpeg' ? 'jpg' : type.split('/')[1];
  return fromName;
}

async function extractPages(buffer, ext, mimeType) {
  if (ext === 'pdf') {
    const parsed = await pdfParse(buffer);
    const pages = String(parsed.text || '').split(/\f/).map((text, i) => ({ pageNumber: i + 1, text }));
    return pages.length ? pages : [{ pageNumber: 1, text: parsed.text || '' }];
  }
  if (ext === 'docx') {
    const parsed = await mammoth.extractRawText({ buffer });
    return [{ pageNumber: 1, text: parsed.value || '' }];
  }
  if (ext === 'txt') return [{ pageNumber: 1, text: buffer.toString('utf8') }];
  if (['jpg','jpeg','png','webp'].includes(ext)) {
    const result = await ocrService.processQuestionImage(buffer, mimeType || `image/${ext}`);
    if (!result.success) throw new Error(result.message);
    return [{ pageNumber: 1, text: result.text }];
  }
  throw new Error('صيغة الملف غير مدعومة للفهرسة.');
}

class IndexingService {
  async indexBook(bookId) {
    const found = await query('SELECT * FROM books WHERE id=$1', [bookId]);
    if (!found.rows.length) throw new Error('الكتاب غير موجود.');
    const book = found.rows[0];
    await query("UPDATE books SET indexing_status='processing', error_message=NULL, updated_at=NOW() WHERE id=$1", [bookId]);
    try {
      const buffer = await storageService.getFileBuffer(book.file_path);
      const ext = extensionOf(book);
      const pages = await extractPages(buffer, ext, book.file_type);
      const chunks = [];
      for (const page of pages) {
        const pageNumber = Number(page.pageNumber) || 1;
        for (const content of chunkPageText(page.text, 1000, 160)) {
          const normalized = normalizeArabic(content);
          if (normalized.length >= 20) chunks.push({ pageNumber, content, normalized });
        }
      }
      if (!chunks.length) throw new Error('لم يُستخرج نص قابل للفهرسة من الملف.');
      await withTransaction(async (client) => {
        await client.query('DELETE FROM book_chunks WHERE book_id=$1', [bookId]);
        for (let i = 0; i < chunks.length; i++) {
          const item = chunks[i];
          await client.query(
            `INSERT INTO book_chunks (book_id,grade_id,subject_id,page_number,chunk_index,content,normalized_content,search_vector)
             VALUES ($1,$2,$3,$4,$5,$6,$7,to_tsvector('simple',$7))`,
            [bookId, book.grade_id, book.subject_id, item.pageNumber, i, item.content, item.normalized]
          );
        }
        await client.query(
          "UPDATE books SET indexing_status='indexed', page_count=$2, error_message=NULL, updated_at=NOW() WHERE id=$1",
          [bookId, pages.length]
        );
      });
      return { indexed: true, chunksCount: chunks.length, pagesCount: pages.length };
    } catch (error) {
      await query("UPDATE books SET indexing_status='failed', error_message=$2, updated_at=NOW() WHERE id=$1", [bookId, String(error.message || error).slice(0, 1000)]);
      throw error;
    }
  }
}
export const indexingService = new IndexingService();
