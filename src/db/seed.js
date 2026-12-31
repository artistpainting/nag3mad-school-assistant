import bcrypt from 'bcryptjs';
import { pool, withTransaction } from './pool.js';
import { env } from '../config/env.js';

export async function runSeed() {
  await withTransaction(async (client) => {
    await client.query(`INSERT INTO roles (name, description) VALUES ('student', 'مستخدم المجيب المدرسي') ON CONFLICT (name) DO NOTHING`);

    // 1. إنشاء دور المشرف
    const roleRes = await client.query(
      `INSERT INTO roles (name, description)
       VALUES ('admin', 'مدير النظام الكامل')
       ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description
       RETURNING id`
    );
    const adminRoleId = roleRes.rows[0].id;

    // 2. إنشاء حساب المشرف الأول من متغيرات البيئة فقط
    if (env.adminEmail && env.adminPassword) {
      const hash = await bcrypt.hash(env.adminPassword, 12);
      await client.query(
        `INSERT INTO users (email, password_hash, full_name, role_id)
         VALUES ($1, $2, 'المشرف العام', $3)
         ON CONFLICT (email) DO NOTHING`,
        [env.adminEmail.toLowerCase(), hash, adminRoleId]
      );
    }

    // 3. إضافة الصفوف الدراسية الثلاثة
    const gradesData = [
      { name: 'الصف الأول الثانوي', order: 1 },
      { name: 'الصف الثاني الثانوي', order: 2 },
      { name: 'الصف الثالث الثانوي', order: 3 },
    ];

    const gradeIds = {};
    for (const g of gradesData) {
      const res = await client.query(
        `INSERT INTO grades (name, sort_order)
         VALUES ($1, $2)
         ON CONFLICT (name) DO UPDATE SET sort_order = EXCLUDED.sort_order
         RETURNING id`,
        [g.name, g.order]
      );
      gradeIds[g.name] = res.rows[0].id;
    }

    // 4. إضافة المواد الدراسية الافتراضية القابلة للإدارة
    const subjectsByGrade = {
      'الصف الأول الثانوي': ['القرآن الكريم وعلومه', 'التربية الإسلامية', 'اللغة العربية', 'اللغة الإنجليزية', 'الرياضيات', 'الفيزياء', 'الكيمياء', 'الأحياء', 'التاريخ', 'الجغرافيا', 'المجتمع'],
      'الصف الثاني الثانوي': ['القرآن الكريم وعلومه', 'التربية الإسلامية', 'اللغة العربية', 'اللغة الإنجليزية', 'الرياضيات', 'الفيزياء', 'الكيمياء', 'الأحياء'],
      'الصف الثالث الثانوي': ['القرآن الكريم وعلومه', 'التربية الإسلامية', 'اللغة العربية', 'اللغة الإنجليزية', 'الرياضيات (التفاضل والتكامل)', 'الرياضيات (الجبر والهندسة)', 'الفيزياء', 'الكيمياء', 'الأحياء'],
    };

    for (const [gradeName, subjects] of Object.entries(subjectsByGrade)) {
      const gId = gradeIds[gradeName];
      // Keep the visible curriculum exact and in the official order.
      // Existing extra subjects are deactivated, never deleted, so linked books remain safe.
      await client.query(
        `UPDATE subjects
         SET is_active = FALSE, updated_at = NOW()
         WHERE grade_id = $1 AND NOT (name = ANY($2::text[]))`,
        [gId, subjects]
      );

      for (const [index, sub] of subjects.entries()) {
        await client.query(
          `INSERT INTO subjects (grade_id, name, sort_order, is_active)
           VALUES ($1, $2, $3, TRUE)
           ON CONFLICT (grade_id, name)
           DO UPDATE SET sort_order = EXCLUDED.sort_order,
                         is_active = TRUE,
                         updated_at = NOW()`,
          [gId, sub, index + 1]
        );
      }
    }

    // 5. إضافة مصادر المناهج المطلوبة
    const sources = [
      { name: 'قناة نيورون المنهج الدراسي اليمني (تليجرام)', url: 'https://t.me', type: 'telegram_channel' },
      { name: 'بوابة التعليم الإلكتروني - وزارة التربية والتعليم', url: 'https://e-learning-moe.edu.ye', type: 'official_portal' },
      { name: 'قناة الكتب المدرسية اليمنية الجديدة (تليجرام)', url: 'https://t.me', type: 'telegram_post' },
    ];

    for (const src of sources) {
      await client.query(
        `INSERT INTO book_sources (name, url, source_type, status)
         VALUES ($1, $2, $3, 'configured')
         ON CONFLICT (url) DO NOTHING`,
        [src.name, src.url, src.type]
      );
    }

    // 6. الإعدادات الافتراضية للنظام والذكاء الاصطناعي
    const defaultSettings = [
      {
        key: 'site_config',
        value: {
          siteName: 'المجيب المدرسي الذكي',
          signature: 'تصميم nag3mad',
          internalCurriculumTag: 'منهج وزارة التربية والتعليم - عدن، إصدار 2025',
          maxUploadMb: 50,
          dailyRateLimitPerIp: 60
        }
      },
      {
        key: 'ai_config',
        value: {
          enabled: true,
          baseUrl: env.ai.baseUrl,
          model: env.ai.model,
          maxTokens: 700,
          temperature: 0.1
        }
      }
    ];

    for (const s of defaultSettings) {
      await client.query(
        `INSERT INTO settings (key, value)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (key) DO NOTHING`,
        [s.key, JSON.stringify(s.value)]
      );
    }
  });
  console.log('Seed completed successfully.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runSeed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
