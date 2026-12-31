const gradeSelect = document.getElementById('gradeSelect');
const subjectSelect = document.getElementById('subjectSelect');
const questionInput = document.getElementById('questionInput');
const detailedCheck = document.getElementById('detailedCheck');
const askBtn = document.getElementById('askBtn');
const pasteBtn = document.getElementById('pasteBtn');
const clearQuestionBtn = document.getElementById('clearQuestionBtn');
const loadingBox = document.getElementById('loadingBox');
const globalAlert = document.getElementById('globalAlert');

const ocrFileInput = document.getElementById('ocrFileInput');
const extractOcrBtn = document.getElementById('extractOcrBtn');
const ocrLoader = document.getElementById('ocrLoader');
const multiQuestionsBox = document.getElementById('multiQuestionsBox');
const multiQuestionsList = document.getElementById('multiQuestionsList');

const answerSection = document.getElementById('answerSection');
const answerText = document.getElementById('answerText');
const answerStatusBadge = document.getElementById('answerStatusBadge');
const citationsWrapper = document.getElementById('citationsWrapper');
const citationsList = document.getElementById('citationsList');
const copyAnswerBtn = document.getElementById('copyAnswerBtn');
const clearChatBtn = document.getElementById('clearChatBtn');

const historySection = document.getElementById('historySection');
const historyList = document.getElementById('historyList');
const clearHistoryBtn = document.getElementById('clearHistoryBtn');

let currentInputMethod = 'text';
const googleUserLabel = document.getElementById('googleUserLabel');
const googleLoginBtn = document.getElementById('googleLoginBtn');
const googleLogoutBtn = document.getElementById('googleLogoutBtn');
const userApiKeyInput = document.getElementById('userApiKey');
const userAiProviderInput = document.getElementById('userAiProvider');
const userAiModelInput = document.getElementById('userAiModel');
const userApiKeyStatus = document.getElementById('userApiKeyStatus');
let googleAuthenticated = false;
let csrfToken = '';

async function loadUserAiKeyStatus() {
  if (!googleAuthenticated) {
    userApiKeyStatus.textContent = 'سجّل الدخول باستخدام Google لحفظ مفتاحك مشفّراً في حسابك.';
    return;
  }
  try {
    const response = await fetch('/api/auth/ai-key', { credentials: 'same-origin' });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'تعذر قراءة إعداد المفتاح.');
    if (result.data.configured) {
      userAiProviderInput.value = result.data.provider || 'gemini';
      userAiModelInput.value = result.data.model || 'gemini-2.5-flash';
      userApiKeyInput.value = '';
      userApiKeyStatus.textContent = 'يوجد مفتاح مشفّر محفوظ في حسابك. أدخل مفتاحاً جديداً فقط إذا أردت استبداله.';
    } else {
      userApiKeyStatus.textContent = 'لم تحفظ مفتاحاً بعد. أدخل مفتاح Gemini ثم اضغط حفظ.';
    }
  } catch (error) { userApiKeyStatus.textContent = error.message; }
}

async function refreshGoogleUser() {
  try {
    const response = await fetch('/api/auth/me', { credentials: 'same-origin' });
    const result = await response.json();
    googleAuthenticated = Boolean(result.success && result.authenticated);
    if (googleAuthenticated) {
      googleUserLabel.textContent = result.data.fullName || result.data.email;
      csrfToken = result.data.csrfToken || '';
      googleLoginBtn.classList.add('hidden');
      googleLogoutBtn.classList.remove('hidden');
    } else {
      googleUserLabel.textContent = 'سجّل الدخول لحفظ إعداداتك';
      googleLoginBtn.classList.remove('hidden');
      googleLogoutBtn.classList.add('hidden');
    }
    await loadUserAiKeyStatus();
  } catch {
    googleUserLabel.textContent = 'تعذر التحقق من تسجيل الدخول';
    googleAuthenticated = false;
  }
}
googleLogoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST', headers: { 'x-csrf-token': csrfToken }, credentials: 'same-origin' });
  } finally { location.reload(); }
});
refreshGoogleUser();

const googleError = new URLSearchParams(location.search).get('google_error');
if (googleError) {
  showAlert(googleError, 'warning');
  history.replaceState({}, document.title, location.pathname);
}

userAiProviderInput.value = 'gemini';
userAiModelInput.value = 'gemini-2.5-flash';
userAiProviderInput.addEventListener('change', () => {
  if (userAiProviderInput.value === 'gemini' && !userAiModelInput.value.startsWith('gemini-')) userAiModelInput.value = 'gemini-2.5-flash';
});
document.getElementById('saveUserApiKeyBtn').addEventListener('click', async () => {
  if (!googleAuthenticated) {
    userApiKeyStatus.textContent = 'اضغط «المتابعة باستخدام Google» أولاً.';
    return;
  }
  const apiKey = userApiKeyInput.value.trim();
  if (apiKey.length < 20) {
    userApiKeyStatus.textContent = 'أدخل مفتاح API صالحاً أولاً.';
    return;
  }
  const button = document.getElementById('saveUserApiKeyBtn');
  button.disabled = true;
  try {
    const response = await fetch('/api/auth/ai-key', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ apiKey, provider: userAiProviderInput.value, model: userAiModelInput.value.trim() }),
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'تعذر حفظ المفتاح.');
    userApiKeyInput.value = '';
    userApiKeyStatus.textContent = result.message || 'تم حفظ المفتاح مشفّراً في حسابك.';
  } catch (error) { userApiKeyStatus.textContent = error.message; }
  finally { button.disabled = false; }
});
document.getElementById('removeUserApiKeyBtn').addEventListener('click', async () => {
  if (!googleAuthenticated) {
    userApiKeyStatus.textContent = 'سجّل الدخول أولاً.';
    return;
  }
  try {
    const response = await fetch('/api/auth/ai-key', {
      method: 'DELETE', credentials: 'same-origin',
      headers: { 'x-csrf-token': csrfToken },
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'تعذر حذف المفتاح.');
    userApiKeyInput.value = '';
    userApiKeyStatus.textContent = result.message || 'تم حذف المفتاح.';
  } catch (error) { userApiKeyStatus.textContent = error.message; }
});
const SESSION_HISTORY_KEY = 'nag3mad_session_history';

function showAlert(msg, type = 'danger') {
  globalAlert.textContent = msg;
  globalAlert.className = `alert alert-${type}`;
  globalAlert.classList.remove('hidden');
}

function hideAlert() {
  globalAlert.classList.add('hidden');
}

async function loadGrades() {
  try {
    const res = await fetch('/api/grades');
    const json = await res.json();
    if (!json.success) throw new Error(json.error);

    gradeSelect.innerHTML = '<option value="">-- اختر الصف الدراسي --</option>';
    for (const g of json.data) {
      const opt = document.createElement('option');
      opt.value = g.id;
      opt.textContent = g.name;
      gradeSelect.appendChild(opt);
    }
  } catch (err) {
    showAlert('تعذر تحميل الصفوف الدراسية: ' + err.message);
  }
}

gradeSelect.addEventListener('change', async () => {
  const gradeId = gradeSelect.value;
  subjectSelect.innerHTML = '<option value="">جاري تحميل المواد...</option>';
  subjectSelect.disabled = true;

  if (!gradeId) {
    subjectSelect.innerHTML = '<option value="">اختر الصف الدراسي أولاً</option>';
    return;
  }

  try {
    const res = await fetch(`/api/subjects?gradeId=${encodeURIComponent(gradeId)}`);
    const json = await res.json();
    if (!json.success) throw new Error(json.error);

    subjectSelect.innerHTML = '<option value="">-- اختر المادة الدراسية --</option>';
    for (const s of json.data) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.name;
      subjectSelect.appendChild(opt);
    }
    subjectSelect.disabled = false;
  } catch (err) {
    showAlert('تعذر تحميل المواد الدراسية: ' + err.message);
  }
});

pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      questionInput.value = text;
      currentInputMethod = 'text';
    }
  } catch {
    showAlert('تعذر اللصق التلقائي؛ يمكنك الضغط مطولاً داخل مربع السؤال واختيار "لصق".', 'warning');
  }
});

clearQuestionBtn.addEventListener('click', () => {
  questionInput.value = '';
  ocrFileInput.value = '';
  multiQuestionsBox.classList.add('hidden');
  currentInputMethod = 'text';
  hideAlert();
});

extractOcrBtn.addEventListener('click', async () => {
  hideAlert();
  const file = ocrFileInput.files?.[0];
  if (!file) {
    showAlert('يُرجى اختيار صورة تحتوي على السؤال أولاً.', 'warning');
    return;
  }

  const formData = new FormData();
  formData.append('image', file);

  extractOcrBtn.disabled = true;
  ocrLoader.classList.remove('hidden');
  multiQuestionsBox.classList.add('hidden');

  try {
    const res = await fetch('/api/ocr', {
      method: 'POST',
      body: formData,
    });
    const json = await res.json();
    if (!json.success) {
      throw new Error(json.error || 'فشل استخراج النص من الصورة.');
    }

    questionInput.value = json.data.text;
    currentInputMethod = 'ocr';

    if (json.data.hasMultipleQuestions && Array.isArray(json.data.questions)) {
      multiQuestionsList.innerHTML = '';
      json.data.questions.forEach((qText, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-outline btn-sm';
        btn.textContent = `السؤال ${idx + 1}`;
        btn.onclick = () => {
          questionInput.value = qText;
        };
        multiQuestionsList.appendChild(btn);
      });
      multiQuestionsBox.classList.remove('hidden');
    }

    showAlert('تم استخراج النص بنجاح. يمكنك مراجعته أو تعديله ثم الضغط على "إرسال السؤال".', 'success');
  } catch (err) {
    showAlert(err.message);
  } finally {
    extractOcrBtn.disabled = false;
    ocrLoader.classList.add('hidden');
  }
});

function renderAnswer(data, questionAsked) {
  answerSection.classList.remove('hidden');
  answerText.textContent = data.answer;

  const statusMap = {
    supported: { text: 'موثقة من الكتاب', cls: 'badge-success' },
    partial: { text: 'إجابة جزئية', cls: 'badge-warning' },
    insufficient: { text: 'لا يتوفر مرجع كافٍ', cls: 'badge-danger' },
    unconfigured: { text: 'الخدمة قيد التهيئة', cls: 'badge-warning' },
  };
  const st = statusMap[data.status] || { text: 'تمت المعالجة', cls: 'badge-info' };
  answerStatusBadge.textContent = st.text;
  answerStatusBadge.className = `badge ${st.cls}`;

  citationsList.innerHTML = '';
  if (Array.isArray(data.citations) && data.citations.length > 0) {
    citationsWrapper.classList.remove('hidden');
    for (const c of data.citations) {
      const div = document.createElement('div');
      div.className = 'citation-card';
      div.innerHTML = `
        <div class="citation-header">الكتاب: ${escapeHtml(c.bookTitle)} — صفحة (${c.pageNumber})</div>
        <div style="color: var(--text-muted); font-size: 0.85rem;">"${escapeHtml(c.snippet)}"</div>
      `;
      citationsList.appendChild(div);
    }
  } else {
    citationsWrapper.classList.add('hidden');
  }

  saveToSessionHistory({
    question: questionAsked,
    answer: data.answer,
    citations: data.citations || [],
    time: new Date().toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit' }),
  });
}

askBtn.addEventListener('click', async () => {
  hideAlert();
  const gradeId = gradeSelect.value;
  const subjectId = subjectSelect.value;
  const question = questionInput.value.trim();

  if (!gradeId) return showAlert('يُرجى اختيار الصف الدراسي أولاً.', 'warning');
  if (!subjectId) return showAlert('يُرجى اختيار المادة الدراسية أولاً.', 'warning');
  if (question.length < 3) return showAlert('يُرجى كتابة السؤال بوضوح.', 'warning');

  if (!googleAuthenticated) {
    document.getElementById('aiKeyDetails').open = true;
    return showAlert('سجّل الدخول باستخدام Google أولاً لحفظ مفتاحك الشخصي وتشغيل الإجابات الذكية.', 'warning');
  }

  askBtn.disabled = true;
  loadingBox.classList.remove('hidden');

  try {
    const res = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gradeId,
        subjectId,
        question,
        inputMethod: currentInputMethod,
        detailed: detailedCheck.checked,
      }),
    });

    const json = await res.json();
    if (!json.success) {
      throw new Error(json.error || 'حدث خطأ أثناء معالجة السؤال.');
    }

    renderAnswer(json.data, question);
  } catch (err) {
    showAlert(err.message);
  } finally {
    askBtn.disabled = false;
    loadingBox.classList.add('hidden');
  }
});

copyAnswerBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(answerText.textContent);
    const oldText = copyAnswerBtn.textContent;
    copyAnswerBtn.textContent = 'تم النسخ ✓';
    setTimeout(() => (copyAnswerBtn.textContent = oldText), 2000);
  } catch {
    showAlert('تعذر النسخ التلقائي.', 'warning');
  }
});

clearChatBtn.addEventListener('click', () => {
  answerSection.classList.add('hidden');
  answerText.textContent = '';
  citationsList.innerHTML = '';
  questionInput.value = '';
  hideAlert();
});

function saveToSessionHistory(entry) {
  const list = JSON.parse(sessionStorage.getItem(SESSION_HISTORY_KEY) || '[]');
  list.unshift(entry);
  sessionStorage.setItem(SESSION_HISTORY_KEY, JSON.stringify(list.slice(0, 10)));
  renderSessionHistory();
}

function renderSessionHistory() {
  const list = JSON.parse(sessionStorage.getItem(SESSION_HISTORY_KEY) || '[]');
  if (list.length === 0) {
    historySection.classList.add('hidden');
    return;
  }

  historySection.classList.remove('hidden');
  historyList.innerHTML = '';
  for (const item of list) {
    const div = document.createElement('div');
    div.className = 'citation-card';
    div.innerHTML = `
      <div class="citation-header">س: ${escapeHtml(item.question)} <small style="float:left; color:#64748b;">${item.time}</small></div>
      <div>${escapeHtml(item.answer)}</div>
    `;
    historyList.appendChild(div);
  }
}

clearHistoryBtn.addEventListener('click', () => {
  sessionStorage.removeItem(SESSION_HISTORY_KEY);
  renderSessionHistory();
});

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

loadGrades();
renderSessionHistory();
