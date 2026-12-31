import { Router } from 'express';
import multer from 'multer';
import {
  getGrades,
  getSubjects,
  askQuestion,
  extractOcrFromImage,
  getHealth,
} from '../controllers/publicController.js';
import {
  adminLogin,
  adminLogout,
  getAdminSession,
  getDashboardStats,
  listGrades,
  createGrade,
  updateGrade,
  deleteGrade,
  listSubjects,
  createSubject,
  updateSubject,
  deleteSubject,
  listBooks,
  uploadBook,
  reindexBook,
  deleteBook,
  listSources,
  createSource,
  testSource,
  importFromSourceUrl,
  deleteSource,
  updateAiSettings,
  testAiConnection,
  getSystemLogs,
  triggerBackup,
  listBackups,
  downloadBackup,
} from '../controllers/adminController.js';
import { requireAdmin, verifyCsrf } from '../middlewares/auth.js';
import { askLimiter, ocrLimiter, loginLimiter } from '../middlewares/rateLimiter.js';
import { startGoogleLogin, finishGoogleLogin, getCurrentUser, logoutUser } from '../controllers/googleAuthController.js';
import { getUserAiKeyStatus, saveUserAiKey, deleteUserAiKey } from '../controllers/userAiKeyController.js';

const router = Router();

const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const uploadBookFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 60 * 1024 * 1024 },
});

router.get('/health', getHealth);
router.get('/auth/google', startGoogleLogin);
router.get('/auth/google/callback', finishGoogleLogin);
router.get('/auth/me', getCurrentUser);
router.get('/auth/ai-key', getUserAiKeyStatus);
router.put('/auth/ai-key', verifyCsrf, saveUserAiKey);
router.delete('/auth/ai-key', verifyCsrf, deleteUserAiKey);
router.post('/auth/logout', verifyCsrf, logoutUser);
router.get('/grades', getGrades);
router.get('/subjects', getSubjects);
router.post('/ask', askLimiter, askQuestion);
router.post('/ocr', ocrLimiter, uploadImage.single('image'), extractOcrFromImage);

router.post('/admin/login', loginLimiter, adminLogin);
router.post('/admin/logout', requireAdmin, verifyCsrf, adminLogout);
router.get('/admin/session', getAdminSession);

router.get('/admin/dashboard', requireAdmin, getDashboardStats);

router.get('/admin/grades', requireAdmin, listGrades);
router.post('/admin/grades', requireAdmin, verifyCsrf, createGrade);
router.put('/admin/grades/:id', requireAdmin, verifyCsrf, updateGrade);
router.delete('/admin/grades/:id', requireAdmin, verifyCsrf, deleteGrade);

router.get('/admin/subjects', requireAdmin, listSubjects);
router.post('/admin/subjects', requireAdmin, verifyCsrf, createSubject);
router.put('/admin/subjects/:id', requireAdmin, verifyCsrf, updateSubject);
router.delete('/admin/subjects/:id', requireAdmin, verifyCsrf, deleteSubject);

router.get('/admin/books', requireAdmin, listBooks);
router.post('/admin/books', requireAdmin, verifyCsrf, uploadBookFile.single('file'), uploadBook);
router.post('/admin/books/:id/reindex', requireAdmin, verifyCsrf, reindexBook);
router.delete('/admin/books/:id', requireAdmin, verifyCsrf, deleteBook);

router.get('/admin/sources', requireAdmin, listSources);
router.post('/admin/sources', requireAdmin, verifyCsrf, createSource);
router.post('/admin/sources/:id/test', requireAdmin, verifyCsrf, testSource);
router.post('/admin/sources/import-url', requireAdmin, verifyCsrf, importFromSourceUrl);
router.delete('/admin/sources/:id', requireAdmin, verifyCsrf, deleteSource);

router.put('/admin/settings/ai', requireAdmin, verifyCsrf, updateAiSettings);
router.post('/admin/settings/ai/test', requireAdmin, verifyCsrf, testAiConnection);

router.get('/admin/logs', requireAdmin, getSystemLogs);
router.get('/admin/backups', requireAdmin, listBackups);
router.get('/admin/backups/:id/download', requireAdmin, downloadBackup);
router.post('/admin/backup', requireAdmin, verifyCsrf, triggerBackup);

export default router;
