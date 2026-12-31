import fs from 'node:fs/promises';
import path from 'node:path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
} from '@aws-sdk/client-s3';
import { env } from '../config/env.js';

class StorageService {
  constructor() {
    this.mode = env.storage.mode;
    this.localRoot = path.resolve(env.storage.localPath);

    if (this.mode === 's3') {
      this.s3Client = new S3Client({
        region: env.storage.s3Region || 'auto',
        endpoint: env.storage.s3Endpoint || undefined,
        credentials: {
          accessKeyId: env.storage.s3AccessKey,
          secretAccessKey: env.storage.s3SecretKey,
        },
        forcePathStyle: true,
      });
      this.bucket = env.storage.s3Bucket;
    }
  }

  async ensureLocalDir(subDir = '') {
    const fullDir = path.join(this.localRoot, subDir);
    await fs.mkdir(fullDir, { recursive: true });
    return fullDir;
  }

  /**
   * حفظ ملف جديد وإرجاع المسار/المفتاح المخزن
   */
  async saveFile(buffer, { folder = 'books', fileName, contentType = 'application/octet-stream' }) {
    const safeName = `${Date.now()}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const storageKey = `${folder}/${safeName}`;

    if (this.mode === 's3') {
      await this.s3Client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
          Body: buffer,
          ContentType: contentType,
        })
      );
      return storageKey;
    }

    const dir = await this.ensureLocalDir(folder);
    const fullPath = path.join(dir, safeName);
    await fs.writeFile(fullPath, buffer);
    return storageKey;
  }

  /**
   * قراءة الملف كـ Buffer لإعادة الفهرسة أو النسخ الاحتياطي
   */
  async getFileBuffer(storageKey) {
    if (this.mode === 's3') {
      const response = await this.s3Client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
        })
      );
      const chunks = [];
      for await (const chunk of response.Body) {
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    }

    const fullPath = path.join(this.localRoot, storageKey);
    return fs.readFile(fullPath);
  }

  /**
   * حذف الملف من التخزين بأمان
   */
  async deleteFile(storageKey) {
    if (!storageKey) return;

    if (this.mode === 's3') {
      await this.s3Client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
        })
      );
      return;
    }

    const fullPath = path.join(this.localRoot, storageKey);
    try {
      await fs.unlink(fullPath);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  /**
   * فحص حالة التخزين للوحة الإدارة و Health Check
   */
  async checkHealth() {
    try {
      if (this.mode === 's3') {
        if (!this.bucket || !env.storage.s3AccessKey) {
          return { ok: false, mode: 's3', message: 'إعدادات S3 غير مكتملة' };
        }
        await this.s3Client.send(new HeadBucketCommand({ Bucket: this.bucket }));
        return { ok: true, mode: 's3', message: 'متصل بمخزن S3 بنجاح' };
      }

      await this.ensureLocalDir('books');
      const testFile = path.join(this.localRoot, '.healthcheck');
      await fs.writeFile(testFile, 'ok');
      await fs.unlink(testFile);
      return { ok: true, mode: 'local', message: `التخزين المحلي جاهز (${this.localRoot})` };
    } catch (err) {
      return { ok: false, mode: this.mode, message: err.message };
    }
  }
}

export const storageService = new StorageService();
