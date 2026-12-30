import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { query } from '../db/pool.js';
import { storageService } from './storageService.js';

const gzip = promisify(zlib.gzip);

class BackupService {
  async createBackup(triggeredByUserId = null) {
    try {
      const [grades, subjects, sources, books, settings, questionsCount] = await Promise.all([
        query(`SELECT * FROM grades ORDER BY sort_order ASC`),
        query(`SELECT * FROM subjects ORDER BY name ASC`),
        query(`SELECT * FROM book_sources ORDER BY created_at ASC`),
        query(`SELECT id, grade_id, subject_id, source_id, title, semester, edition_year, curriculum_origin, page_count, file_name, file_path, file_type, file_hash, indexing_status, created_at FROM books`),
        query(`SELECT key, value, is_secret, updated_at FROM settings WHERE is_secret = FALSE`),
        query(`SELECT COUNT(*)::int AS total FROM questions`),
      ]);

      const backupPayload = {
        exportedAt: new Date().toISOString(),
        project: 'المجيب المدرسي الذكي - تصميم nag3mad',
        stats: {
          totalQuestions: questionsCount.rows[0].total,
          totalBooks: books.rows.length,
        },
        data: {
          grades: grades.rows,
          subjects: subjects.rows,
          book_sources: sources.rows,
          books: books.rows,
          settings: settings.rows,
        },
      };

      const jsonBuffer = Buffer.from(JSON.stringify(backupPayload, null, 2), 'utf-8');
      const compressed = await gzip(jsonBuffer);
      const fileName = `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json.gz`;

      const storageKey = await storageService.saveFile(compressed, {
        folder: 'backups',
        fileName,
        contentType: 'application/gzip',
      });

      const logRes = await query(
        `INSERT INTO backup_logs (triggered_by, status, file_path, file_size_bytes)
         VALUES ($1, 'success', $2, $3)
         RETURNING *`,
        [triggeredByUserId, storageKey, compressed.length]
      );

      return logRes.rows[0];
    } catch (err) {
      await query(
        `INSERT INTO backup_logs (triggered_by, status, error_message)
         VALUES ($1, 'failed', $2)`,
        [triggeredByUserId, err.message]
      );
      throw err;
    }
  }
}

export const backupService = new BackupService();

