import { env } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { runSeed } from './db/seed.js';
import { createApp } from './app.js';

async function bootstrap() {
  try {
    await runMigrations();
    await runSeed();

    const app = createApp();
    app.listen(env.port, () => {
      console.log(`المجيب المدرسي الذكي يعمل الآن على المنفذ ${env.port}`);
    });
  } catch (err) {
    console.error('فشل تشغيل الخادم:', err);
    process.exit(1);
  }
}

bootstrap();
