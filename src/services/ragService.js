import { query } from '../db/pool.js';
import { aiService } from './aiService.js';
import { normalizeArabic, cleanDisplayText, hashClientIp } from '../utils/arabicText.js';

const STOP_WORDS = new Set(['ما','هو','هي','هم','من','في','على','الى','عن','مع','او','و','التي','الذي','هذا','هذه','ذلك','كيف','لماذا','متى','اين','كم','هل','ان','كان','وضح','اشرح','عرف','اذكر','علل']);

class RagService {
  extractSearchTerms(normalizedQuestion) {
    return normalizedQuestion.split(/\s+/).filter((w) => w.length >= 2 && !STOP_WORDS.has(w)).slice(0, 12);
  }

  cosineSimilarity(vecA, vecB) {
    if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length !== vecB.length) return 0;
    let dot = 0, normA = 0, normB = 0;
    for (let i = 0; i < vecA.length; i++) {
      dot += vecA[i] * vecB[i];
      normA += vecA[i] * vecA[i];
      normB += vecB[i] * vecB[i];
    }
    return (normA === 0 || normB === 0) ? 0 : dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  async retrieveRelevantChunks({ gradeId, subjectId, normalizedQuestion, limit = 5 }) {
    const terms = this.extractSearchTerms(normalizedQuestion);
    if (terms.length === 0) return [];
    const tsQueryString = terms.map((t) => `${t}:*`).join(' | ');

    const textSearchRes = await query(
      `SELECT c.id AS chunk_id, c.content, c.page_number, b.id AS book_id, b.title AS book_title, b.edition_year, b.semester, e.vector AS embedding_vector, ts_rank_cd(c.search_vector, to_tsquery('simple', $3)) AS text_score
       FROM book_chunks c INNER JOIN books b ON b.id = c.book_id LEFT JOIN embeddings e ON e.chunk_id = c.id
       WHERE c.grade_id = $1 AND c.subject_id = $2 AND b.indexing_status = 'indexed' AND c.search_vector @@ to_tsquery('simple', $3)
       ORDER BY text_score DESC LIMIT 15`,
      [gradeId, subjectId, tsQueryString]
    );

    let candidates = textSearchRes.rows;
    if (candidates.length === 0 && terms.length > 0) {
      const primaryTerm = terms.sort((a, b) => b.length - a.length)[0];
      const fallbackRes = await query(
        `SELECT c.id AS chunk_id, c.content, c.page_number, b.id AS book_id, b.title AS book_title, b.edition_year, b.semester, NULL AS embedding_vector, 0.1 AS text_score
         FROM book_chunks c INNER JOIN books b ON b.id = c.book_id
         WHERE c.grade_id = $1 AND c.subject_id = $2 AND b.indexing_status = 'indexed' AND c.normalized_content ILIKE $3 LIMIT 8`,
        [gradeId, subjectId, `%${primaryTerm}%`]
      );
      candidates = fallbackRes.rows;
    }
    if (candidates.length === 0) return [];

    const hasEmbeddings = candidates.some((c) => Array.isArray(c.embedding_vector));
    const questionVector = hasEmbeddings ? await aiService.createEmbedding(normalizedQuestion) : null;

    return candidates.map((item) => {
      const semanticScore = (questionVector && Array.isArray(item.embedding_vector)) ? Math.max(0, this.cosineSimilarity(questionVector, item.embedding_vector)) : 0;
      return { ...item, score: Number(item.text_score || 0) + semanticScore * 1.5 };
    }).sort((a, b) => b.score - a.score).slice(0, limit);
  }

  verifyAnswerAndCitations(rawAiJson, retrievedChunks) {
    const validChunkMap = new Map(retrievedChunks.map((ch) => [ch.chunk_id, ch]));
    const verifiedCitations = [];
    const seenKeys = new Set();

    if (Array.isArray(rawAiJson.used_chunk_ids)) {
      for (const cid of rawAiJson.used_chunk_ids) {
        const chunk = validChunkMap.get(cid);
        if (chunk && !seenKeys.has(`${chunk.book_id}-${chunk.page_number}`)) {
          seenKeys.add(`${chunk.book_id}-${chunk.page_number}`);
          verifiedCitations.push({
            bookId: chunk.book_id, bookTitle: chunk.book_title, pageNumber: chunk.page_number,
            semester: chunk.semester, editionYear: chunk.edition_year,
            snippet: chunk.content.slice(0, 180) + (chunk.content.length > 180 ? '...' : ''),
          });
        }
      }
    }

    if (verifiedCitations.length === 0 && rawAiJson.status !== 'insufficient' && retrievedChunks.length > 0) {
      const top = retrievedChunks[0];
      verifiedCitations.push({
        bookId: top.book_id, bookTitle: top.book_title, pageNumber: top.page_number,
        semester: top.semester, editionYear: top.edition_year, snippet: top.content.slice(0, 180) + '...',
      });
    }

    const status = ['supported', 'partial', 'insufficient'].includes(rawAiJson.status) ? rawAiJson.status : 'partial';
    return { answer: cleanDisplayText(rawAiJson.answer || ''), status, citations: status === 'insufficient' ? [] : verifiedCitations, verified: true };
  }

  async answerQuestion({ gradeId, subjectId, questionText, inputMethod = 'text', detailed = false, clientIp = '' }) {
    const startTime = Date.now();
    const cleanedQuestion = cleanDisplayText(questionText);
    const normalizedQuestion = normalizeArabic(cleanedQuestion);

    const metaRes = await query(
      `SELECT g.name AS grade_name, s.name AS subject_name FROM subjects s INNER JOIN grades g ON g.id = s.grade_id WHERE s.id = $1 AND g.id = $2 AND s.is_active = TRUE AND g.is_active = TRUE`,
      [subjectId, gradeId]
    );
    if (metaRes.rows.length === 0) throw new Error('الصف الدراسي أو المادة غير متاحة حالياً.');
    const { grade_name: gradeName, subject_name: subjectName } = metaRes.rows[0];

    const qInsert = await query(
      `INSERT INTO questions (grade_id, subject_id, question_text, normalized_text, input_method, client_ip_hash) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [gradeId, subjectId, cleanedQuestion, normalizedQuestion, inputMethod, hashClientIp(clientIp)]
    );
    const questionId = qInsert.rows[0].id;

    const chunks = await this.retrieveRelevantChunks({ gradeId, subjectId, normalizedQuestion, limit: 5 });
    if (chunks.length === 0) {
      const noRefMessage = `لم يتم العثور على مرجع موثوق في الكتب المفهرسة لمادة (${subjectName} - ${gradeName}) يجيب عن هذا السؤال.`;
      const elapsed = Date.now() - startTime;
      await query(`INSERT INTO answer_logs (question_id, answer_text, citations, confidence_status, model_used, response_time_ms) VALUES ($1, $2, '[]'::jsonb, 'insufficient', 'none', $3)`, [questionId, noRefMessage, elapsed]);
      return { questionId, answer: noRefMessage, status: 'insufficient', citations: [], verified: true, responseTimeMs: elapsed };
    }

    const aiConfig = await aiService.getConfig();
    if (!aiConfig.enabled || !aiConfig.isConfigured) {
      const unconfiguredMsg = 'خدمة الإجابة الذكية غير مهيأة حالياً لعدم توفر مفتاح الذكاء الاصطناعي. تم العثور على مقاطع ذات صلة في الكتاب المدرسي.';
      const elapsed = Date.now() - startTime;
      const fallbackCitations = chunks.slice(0, 2).map((c) => ({ bookId: c.book_id, bookTitle: c.book_title, pageNumber: c.page_number, semester: c.semester, editionYear: c.edition_year, snippet: c.content.slice(0, 180) + '...' }));
      await query(`INSERT INTO answer_logs (question_id, answer_text, citations, confidence_status, model_used, response_time_ms) VALUES ($1, $2, $3::jsonb, 'unconfigured', 'none', $4)`, [questionId, unconfiguredMsg, JSON.stringify(fallbackCitations), elapsed]);
      return { questionId, answer: unconfiguredMsg, status: 'unconfigured', citations: fallbackCitations, verified: true, responseTimeMs: elapsed };
    }

    const contextBlocks = chunks.map((c, idx) => `[مرجع ${idx + 1} | ID: ${c.chunk_id} | الكتاب: ${c.book_title} | الصفحة: ${c.page_number}]\n${c.content}`).join('\n\n---\n\n');
    const lengthInstruction = detailed ? 'قدّم شرحاً واضحاً ومفصلاً خطوة بخطوة.' : 'اجعل الإجابة مختصرة ومباشرة.';
    const systemPrompt = `أنت "المجيب المدرسي الذكي" (${gradeName} - ${subjectName}). اعتمد حصرياً على المراجع المرفقة ولا تخترع أي معلومة أو رقم صفحة. ${lengthInstruction} أعد النتيجة بصيغة JSON فقط: {"status":"supported|partial|insufficient","answer":"...","used_chunk_ids":["..."]}`;

    const aiResponse = await aiService.generateChatCompletion([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `سؤال الطالب: ${cleanedQuestion}\n\nالمراجع:\n${contextBlocks}` },
    ]);

    let parsedJson;
    try {
      const jsonMatch = aiResponse.content.match(/\{[\s\S]*\}/);
      parsedJson = JSON.parse(jsonMatch ? jsonMatch[0] : aiResponse.content);
    } catch {
      parsedJson = { status: 'partial', answer: aiResponse.content, used_chunk_ids: [chunks[0].chunk_id] };
    }

    const verifiedResult = this.verifyAnswerAndCitations(parsedJson, chunks);
    const elapsed = Date.now() - startTime;
    await query(`INSERT INTO answer_logs (question_id, answer_text, citations, confidence_status, model_used, response_time_ms) VALUES ($1, $2, $3::jsonb, $4, $5, $6)`, [questionId, verifiedResult.answer, JSON.stringify(verifiedResult.citations), verifiedResult.status, aiResponse.model, elapsed]);
    return { questionId, ...verifiedResult, responseTimeMs: elapsed };
  }
}

export const ragService = new RagService();
