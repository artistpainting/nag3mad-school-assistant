import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { query } from '../db/pool.js';
import { env } from '../config/env.js';

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore','ignore','pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr.trim() || `${command} exited with code ${code}`)));
  });
}

class BackupService {
  async createBackup(userId) {
    const id = randomUUID();
    const backupDir = path.join(env.storage.localPath, 'backups');
    await fs.mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const workDir = path.join(backupDir, `.work-${id}`);
    const dumpFile = path.join(workDir, 'database.dump');
    const archiveFile = path.join(backupDir, `nag3mad-backup-${stamp}.tar.gz`);
    await fs.mkdir(workDir, { recursive: true });
    let logId;
    try {
      const log = await query(
        "INSERT INTO backup_logs (triggered_by,status) VALUES ($1,'running') RETURNING id",
        [userId]
      );
      logId = log.rows[0].id;
      if (!env.databaseUrl) throw new Error('DATABASE_URL غير مضبوط.');
      await run('pg_dump', ['--no-owner','--no-acl','--format=custom','--file',dumpFile,env.databaseUrl]);
      const storagePath = path.resolve(env.storage.localPath);
      await run('tar', ['-czf',archiveFile,'-C',workDir,'database.dump','--exclude=backups','-C',path.dirname(storagePath),path.basename(storagePath)]);
      const stat = await fs.stat(archiveFile);
      const relative = path.relative(path.resolve(env.storage.localPath), archiveFile);
      const updated = await query(
        "UPDATE backup_logs SET status='success',file_path=$2,file_size_bytes=$3,error_message=NULL WHERE id=$1 RETURNING *",
        [logId, relative, stat.size]
      );
      return { id: updated.rows[0].id, filePath: relative, fileSizeBytes: stat.size, createdAt: updated.rows[0].created_at };
    } catch (error) {
      if (logId) await query("UPDATE backup_logs SET status='failed',error_message=$2 WHERE id=$1",[logId,String(error.message || error).slice(0,1500)]).catch(()=>{});
      throw new Error(`فشل إنشاء النسخة الاحتياطية: ${error.message}`);
    } finally {
      await fs.rm(workDir,{recursive:true,force:true}).catch(()=>{});
    }
  }
}
export const backupService = new BackupService();
