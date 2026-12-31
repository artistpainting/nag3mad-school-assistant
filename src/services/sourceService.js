import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { query } from '../db/pool.js';
import { storageService } from './storageService.js';
import { indexingService } from './indexingService.js';
import { computeSha256 } from '../utils/arabicText.js';

function isPrivateAddress(address) {
  if (isIP(address) === 4) {
    const p = address.split('.').map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 ||
      (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
      p[0] >= 224;
  }
  const v = address.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80:') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.');
}

async function validatePublicUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('يُسمح بروابط HTTPS العامة فقط.');
  if (url.port && url.port !== '443') throw new Error('منفذ الرابط غير مسموح.');
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('عنوان المصدر غير مسموح.');
  const records = await lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some((r) => isPrivateAddress(r.address))) throw new Error('عنوان المصدر يشير إلى شبكة داخلية أو غير عامة.');
  return url;
}

async function fetchSafe(urlValue) {
  let url = urlValue;
  const maxBytes = 60 * 1024 * 1024;
  for (let hop = 0; hop < 4; hop++) {
    await validatePublicUrl(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': 'Nag3madSchoolAssistant/1.0' },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw new Error('تحويل المصدر غير صالح.');
        url = new URL(location, url).toString();
        continue;
      }
      if (!response.ok) throw new Error(`تعذر تنزيل المصدر (HTTP ${response.status}).`);
      const declaredLength = Number(response.headers.get('content-length') || 0);
      if (declaredLength > maxBytes) throw new Error('حجم الملف يتجاوز 60 ميغابايت.');
      if (!response.body) throw new Error('المصدر لم يُرجع محتوى قابلاً للتنزيل.');

      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error('حجم الملف يتجاوز 60 ميغابايت.');
        }
        chunks.push(Buffer.from(value));
      }
      return {
        buffer: Buffer.concat(chunks, total),
        contentType: response.headers.get('content-type') || 'application/octet-stream',
        finalUrl: url,
      };
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('انتهت مهلة تنزيل الملف من المصدر.');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('تجاوز الرابط عدد التحويلات المسموح.');
}

class SourceService {
  async testSourceAccess(id) {
    const result = await query('SELECT * FROM book_sources WHERE id=$1', [id]);
    if (!result.rows.length) throw new Error('المصدر غير موجود.');
    const url = await validatePublicUrl(result.rows[0].url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: controller.signal });
      const data = { reachable: response.ok, statusCode: response.status, checkedAt: new Date().toISOString() };
      await query('UPDATE book_sources SET last_checked_at=NOW(), status=$2, last_error=$3, updated_at=NOW() WHERE id=$1',
        [id, response.ok ? 'reachable' : 'unreachable', response.ok ? null : `HTTP ${response.status}`]);
      return data;
    } finally { clearTimeout(timer); }
  }

  async importFromDirectUrl(data) {
    const source = data.sourceId ? await query('SELECT id FROM book_sources WHERE id=$1', [data.sourceId]) : { rows: [] };
    if (data.sourceId && !source.rows.length) throw new Error('المصدر المحدد غير موجود.');
    const subject = await query(
      `SELECT s.id FROM subjects s
       INNER JOIN grades g ON g.id = s.grade_id
       WHERE s.id = $1 AND s.grade_id = $2 AND s.is_active = TRUE AND g.is_active = TRUE`,
      [data.subjectId, data.gradeId]
    );
    if (!subject.rows.length) throw new Error('المادة المحددة لا تتبع الصف المختار أو أنها غير مفعّلة.');
    const downloaded = await fetchSafe(data.directUrl);
    const url = new URL(downloaded.finalUrl);
    const rawName = decodeURIComponent(url.pathname.split('/').pop() || 'curriculum-file');
    const ext = (rawName.split('.').pop() || '').toLowerCase();
    const allowed = new Set(['pdf','docx','txt','jpg','jpeg','png','webp']);
    if (!allowed.has(ext)) throw new Error('الرابط لا يشير إلى ملف PDF أو DOCX أو TXT أو صورة مدعومة.');
    const hash = computeSha256(downloaded.buffer);
    const duplicate = await query('SELECT id,title FROM books WHERE file_hash=$1', [hash]);
    if (duplicate.rows.length) throw new Error(`الملف مضاف مسبقاً: ${duplicate.rows[0].title}`);
    const filePath = await storageService.saveFile(downloaded.buffer, { folder: 'books', fileName: rawName, contentType: downloaded.contentType });
    let book;
    try {
      const inserted = await query(
        `INSERT INTO books (grade_id,subject_id,source_id,title,semester,edition_year,file_name,file_path,file_type,file_hash,indexing_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending') RETURNING *`,
        [data.gradeId,data.subjectId,data.sourceId || null,data.title,data.semester || 'الأول والثاني',data.editionYear || '2025',rawName,filePath,ext,hash]
      );
      book = inserted.rows[0];
    } catch (error) {
      await storageService.deleteFile(filePath);
      throw error;
    }
    try {
      const indexing = await indexingService.indexBook(book.id);
      return { bookId: book.id, indexed: true, ...indexing };
    } catch (error) {
      return { bookId: book.id, indexed: false, error: error.message };
    }
  }
}
export const sourceService = new SourceService();
