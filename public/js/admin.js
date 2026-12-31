const $ = (id) => document.getElementById(id);
let csrfToken = '';
let grades = [];
let subjects = [];
let books = [];
let sources = [];

function alertBox(el, message, type='info') {
  el.textContent = message;
  el.className = `alert alert-${type}`;
  el.classList.remove('hidden');
}
function hide(el){el.classList.add('hidden');}
async function api(url, options={}) {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) headers.set('Content-Type','application/json');
  if (options.method && !['GET','HEAD'].includes(options.method.toUpperCase()) && csrfToken) headers.set('x-csrf-token',csrfToken);
  const response = await fetch(url,{...options,headers,credentials:'same-origin'});
  const data = await response.json().catch(()=>({success:false,error:'استجابة غير صالحة من الخادم.'}));
  if (!response.ok || data.success===false) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
function cell(value){const td=document.createElement('td');td.textContent=value??'—';return td;}
function button(label,cls,handler){const b=document.createElement('button');b.type='button';b.className=`btn btn-sm ${cls}`;b.textContent=label;b.addEventListener('click',handler);return b;}
function renderRows(target, rows, builder){const body=$(target);body.replaceChildren();if(!rows.length){const tr=document.createElement('tr');const td=cell('لا توجد بيانات');td.colSpan=6;tr.append(td);body.append(tr);return;}for(const row of rows){const tr=document.createElement('tr');builder(tr,row);body.append(tr);}}
async function loadSession(){
  try{const r=await api('/api/admin/session');csrfToken=r.data.csrfToken||'';showDashboard(r.data.user);}
  catch{$('loginSection').classList.remove('hidden');$('dashboardContent').classList.add('hidden');}
}
function showDashboard(user){$('loginSection').classList.add('hidden');$('dashboardContent').classList.remove('hidden');$('logoutBtn').classList.remove('hidden');loadAll();}
async function loadAll(){await Promise.allSettled([loadDashboard(),loadGrades(),loadSubjects(),loadBooks(),loadSources(),loadLogs()]);}
async function loadDashboard(){
 const r=await api('/api/admin/dashboard');const d=r.data;
 $('statTotalBooks').textContent=d.books.total_books;$('statIndexedBooks').textContent=d.books.indexed_books;$('statFailedBooks').textContent=d.books.failed_books;
 $('statTodayQuestions').textContent=d.questions.today_questions;$('statTotalQuestions').textContent=d.questions.total_questions;
 const grid=$('servicesHealthGrid');grid.replaceChildren();
 for(const [name,s] of Object.entries(d.services)){const box=document.createElement('div');box.className='stat-box';const title=document.createElement('strong');title.textContent=({database:'قاعدة البيانات',ai:'الذكاء الاصطناعي',ocr:'قراءة الصور',storage:'التخزين'})[name]||name;const state=document.createElement('div');state.className='badge '+(s.ok?'badge-success':'badge-warning');state.textContent=s.ok?'يعمل':'بحاجة إلى إعداد';box.append(title,state);if(s.model){const small=document.createElement('small');small.textContent=s.model;box.append(small);}grid.append(box);}
 $('aiBaseUrl').value=d.services.ai.baseUrl||'https://api.openai.com/v1';$('aiModel').value=d.services.ai.model||'gpt-4o-mini';$('aiMaxTokens').value=d.services.ai.maxTokens||700;$('aiTemperature').value=d.services.ai.temperature??0.1;$('aiEnabled').checked=!!d.services.ai.enabled;
}
async function loadGrades(){
 const r=await api('/api/admin/grades');grades=r.data;
 renderRows('gradesTableBody',grades,(tr,g)=>{tr.append(cell(g.name),cell(g.is_active?'مفعّل':'معطّل'));const td=document.createElement('td');td.append(button(g.is_active?'تعطيل':'تفعيل','btn-outline',async()=>{await api('/api/admin/grades/'+g.id,{method:'PUT',body:JSON.stringify({isActive:!g.is_active})});await loadAll();}));tr.append(td);});
 const selects=[$('bookGradeSelect'),$('newSubjectGradeId'),$('importBookGrade')];for(const select of selects){select.replaceChildren(new Option('اختر الصف',''));for(const g of grades){const o=new Option(g.name,g.id);select.add(o);}}
}
async function loadSubjects(){
 const r=await api('/api/admin/subjects');subjects=r.data;
 renderRows('subjectsTableBody',subjects,(tr,s)=>{tr.append(cell(s.name),cell(s.grade_name),cell(s.is_active?'مفعّلة':'معطّلة'));const td=document.createElement('td');td.append(button(s.is_active?'تعطيل':'تفعيل','btn-outline',async()=>{await api('/api/admin/subjects/'+s.id,{method:'PUT',body:JSON.stringify({isActive:!s.is_active})});await loadAll();}));tr.append(td);});
}
async function loadBooks(){
 const r=await api('/api/admin/books');books=r.data;
 renderRows('booksTableBody',books,(tr,b)=>{tr.append(cell(b.title),cell((b.grade_name||'')+' — '+(b.subject_name||'')),cell((b.page_count||0)+' / '+(b.chunks_count||0)),cell(b.indexing_status));const td=document.createElement('td');td.append(button('إعادة الفهرسة','btn-outline',async()=>{await api('/api/admin/books/'+b.id+'/reindex',{method:'POST'});await loadBooks();await loadDashboard();}),button('حذف','btn-danger',async()=>{if(confirm('هل تريد حذف الكتاب ومقاطع البحث التابعة له؟')){await api('/api/admin/books/'+b.id,{method:'DELETE'});await loadAll();}}));tr.append(td);});
}
async function loadSources(){
 const r=await api('/api/admin/sources');sources=r.data;
 renderRows('sourcesTableBody',sources,(tr,s)=>{tr.append(cell(s.name),cell(s.url),cell(s.status),cell(s.last_checked_at?new Date(s.last_checked_at).toLocaleString('ar-YE'):'لم يُفحص'));const td=document.createElement('td');td.append(button('اختبار','btn-outline',async()=>{const x=await api('/api/admin/sources/'+s.id+'/test',{method:'POST'});alertBox($('adminAlert'),x.data.reachable?'المصدر متاح.':'تعذر الوصول إلى المصدر.','info');await loadSources();}),button('حذف','btn-danger',async()=>{if(confirm('حذف هذا المصدر؟')){await api('/api/admin/sources/'+s.id,{method:'DELETE'});await loadSources();}}));tr.append(td);});
 $('bookSourceSelect').replaceChildren(new Option('رفع مباشر',''));$('importBookSource').replaceChildren(new Option('بدون مصدر',''));for(const source of sources){$('bookSourceSelect').add(new Option(source.name,source.id));$('importBookSource').add(new Option(source.name,source.id));}
}
async function loadLogs(){
 try{const r=await api('/api/admin/logs');const rows=Array.isArray(r.data)?r.data:(r.data.auditLogs||[]);renderRows('logsTableBody',rows,(tr,x)=>tr.append(cell(x.action),cell(x.entity_type),cell(x.entity_id),cell(x.created_at?new Date(x.created_at).toLocaleString('ar-YE'):'')));}
 catch(e){alertBox($('adminAlert'),'تعذر تحميل السجلات: '+e.message,'warning');}
}
$('loginForm').addEventListener('submit',async(e)=>{e.preventDefault();try{const r=await api('/api/admin/login',{method:'POST',body:JSON.stringify({email:$('adminEmail').value,password:$('adminPassword').value})});csrfToken=r.data.csrfToken||'';showDashboard(r.data.user);hide($('adminAlert'));}catch(err){alertBox($('adminAlert'),err.message,'danger');}});
$('logoutBtn').addEventListener('click',async()=>{try{await api('/api/admin/logout',{method:'POST'});}finally{csrfToken='';location.reload();}});
document.querySelectorAll('.tab-btn').forEach(btn=>btn.addEventListener('click',()=>{document.querySelectorAll('.tab-btn').forEach(x=>x.classList.toggle('active',x===btn));document.querySelectorAll('.tab-panel').forEach(x=>x.classList.toggle('hidden',x.id!==btn.dataset.tab));}));
$('addGradeForm').addEventListener('submit',async(e)=>{e.preventDefault();try{await api('/api/admin/grades',{method:'POST',body:JSON.stringify({name:$('newGradeName').value.trim()})});$('newGradeName').value='';await loadAll();}catch(err){alertBox($('adminAlert'),err.message,'danger');}});
$('addSubjectForm').addEventListener('submit',async(e)=>{e.preventDefault();try{await api('/api/admin/subjects',{method:'POST',body:JSON.stringify({gradeId:$('newSubjectGradeId').value,name:$('newSubjectName').value.trim()})});$('newSubjectName').value='';await loadAll();}catch(err){alertBox($('adminAlert'),err.message,'danger');}});
$('bookGradeSelect').addEventListener('change',()=>{const g=$('bookGradeSelect').value;$('bookSubjectSelect').replaceChildren(new Option('اختر المادة',''));for(const s of subjects.filter(x=>x.grade_id===g))$('bookSubjectSelect').add(new Option(s.name,s.id));});
$('importBookGrade').addEventListener('change',()=>{const gradeId=$('importBookGrade').value;$('importBookSubject').replaceChildren(new Option('اختر المادة',''));for(const subject of subjects.filter(x=>x.grade_id===gradeId&&x.is_active))$('importBookSubject').add(new Option(subject.name,subject.id));$('importBookSubject').disabled=!gradeId;});
$('importBookUrlForm').addEventListener('submit',async(e)=>{e.preventDefault();const btn=$('importBookUrlBtn');btn.disabled=true;hide($('importBookUrlResult'));try{const payload={directUrl:$('importBookUrl').value.trim(),title:$('importBookTitle').value.trim(),gradeId:$('importBookGrade').value,subjectId:$('importBookSubject').value,sourceId:$('importBookSource').value||undefined,semester:$('importBookSemester').value.trim(),editionYear:$('importBookYear').value.trim()};const r=await api('/api/admin/sources/import-url',{method:'POST',body:JSON.stringify(payload)});alertBox($('importBookUrlResult'),r.message|| (r.data?.indexed?'تم استيراد الكتاب وفهرسته.':'تم حفظ الكتاب، لكن الفهرسة لم تكتمل.'),r.data?.indexed===false?'warning':'success');await loadBooks();await loadDashboard();}catch(err){alertBox($('importBookUrlResult'),err.message,'danger');}finally{btn.disabled=false;}});

$('uploadBookForm').addEventListener('submit',async(e)=>{e.preventDefault();const file=$('bookFileInput').files[0];if(!file)return;const data=new FormData();data.append('file',file);data.append('gradeId',$('bookGradeSelect').value);data.append('subjectId',$('bookSubjectSelect').value);data.append('sourceId',$('bookSourceSelect').value);data.append('title',$('bookTitleInput').value);data.append('semester',$('bookSemesterInput').value);data.append('editionYear',$('bookYearInput').value);$('uploadBookBtn').disabled=true;try{const r=await api('/api/admin/books',{method:'POST',body:data});alertBox($('adminAlert'),r.message||'تم رفع الكتاب.','success');$('uploadBookForm').reset();await loadAll();}catch(err){alertBox($('adminAlert'),err.message,'danger');}finally{$('uploadBookBtn').disabled=false;}});
$('addSourceForm').addEventListener('submit',async(e)=>{e.preventDefault();try{await api('/api/admin/sources',{method:'POST',body:JSON.stringify({name:$('sourceNameInput').value,url:$('sourceUrlInput').value})});$('addSourceForm').reset();await loadSources();}catch(err){alertBox($('adminAlert'),err.message,'danger');}});
$('aiSettingsForm').addEventListener('submit',async(e)=>{e.preventDefault();try{await api('/api/admin/settings/ai',{method:'PUT',body:JSON.stringify({enabled:$('aiEnabled').checked,baseUrl:$('aiBaseUrl').value,model:$('aiModel').value,maxTokens:Number($('aiMaxTokens').value),temperature:Number($('aiTemperature').value)})});alertBox($('adminAlert'),'تم حفظ إعدادات الذكاء الاصطناعي.','success');await loadDashboard();}catch(err){alertBox($('adminAlert'),err.message,'danger');}});
$('testAiBtn').addEventListener('click',async()=>{try{const r=await api('/api/admin/settings/ai/test',{method:'POST'});alertBox($('aiTestResult'),r.data?.message||'الاتصال ناجح.','success');}catch(err){alertBox($('aiTestResult'),err.message,'danger');}});
$('refreshLogsBtn').addEventListener('click',loadLogs);
$('createBackupBtn').addEventListener('click',async()=>{$('createBackupBtn').disabled=true;try{const r=await api('/api/admin/backup',{method:'POST'});alertBox($('backupResult'),r.message+' الحجم: '+r.data.fileSizeBytes+' بايت.','success');}catch(err){alertBox($('backupResult'),err.message,'danger');}finally{$('createBackupBtn').disabled=false;}});
loadSession();
