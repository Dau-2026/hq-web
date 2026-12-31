import { settings } from './config.js';
import { showClassic } from './classic.js?v=20261231';

const byId = id => document.getElementById(id);
const areas = {work:'Работа',business:'Бизнес',study:'Учёба',personal:'Личное'};
const categories = { podcast:'Подкасты', lesson:'Уроки', news:'Новости', result:'Результаты ИИ' };
const demo = [
  { id:'review', kind:'question', title:'Как прошёл урок?', body:'Можно ответить текстом или голосом.', priority:1 },
  { id:'study', kind:'task', title:'Повторить шведские слова', body:'Короткое занятие', priority:2 },
  { id:'walk', kind:'task', title:'Прогулка', priority:3 },
  { id:'notes', kind:'task', title:'Посмотреть заметки', priority:4 },
  { id:'episode', kind:'podcast', title:'Почему мы откладываем решения?', body:'Пример карточки выпуска. Здесь появятся текст беседы, аудио и источники.', priority:0 },
  { id:'lesson', kind:'lesson', title:'Практика шведского', body:'Пример урока.', priority:0 },
  { id:'news', kind:'news', title:'Новости появятся здесь', body:'Пример карточки новости.', priority:0 },
  { id:'summary', kind:'result', title:'Итог работы помощника', body:'Пример результата, который открывается в Штабе.', priority:0 },
];
const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '' && location.protocol === 'file:';
const preview = local && !settings.url;
const authKey = 'hq-owner-session-v1';
const state = { items:[], marks:{}, session:null, selected:null, undo:null, pending:false, speech:null };

function element(tag, text, className) {
  const node=document.createElement(tag);
  if(text) node.textContent=text;
  if(className) node.className=className;
  return node;
}
function button(label, action, secondary=false) {
  const node=element('button',label,secondary?'secondary':null);
  node.type='button';
  node.addEventListener('click',action);
  return node;
}
function safeLink(raw) {
  try { const url=new URL(raw); return url.protocol==='https:' ? url.href : null; }
  catch { return null; }
}
function flash(message, undo=null) {
  state.undo=undo;
  byId('message').textContent=message;
  byId('undo').hidden=!undo;
  byId('notice').hidden=false;
  byId('show-history').hidden=!undo||!message.startsWith('Сохранено');
}
let refreshPending;
async function renewSession() {
  if(!refreshPending) {
    refreshPending=request('/auth/v1/token?grant_type=refresh_token',{
      method:'POST',body:JSON.stringify({refresh_token:state.session.refresh_token}),
    },null).then(session=>{
      state.session=session;
      localStorage.setItem(authKey,JSON.stringify(session));
    }).finally(()=>{refreshPending=null;});
  }
  await refreshPending;
}
async function request(path, options={}, token=state.session?.access_token) {
  if(token&&state.session?.expires_at<=Date.now()/1000+60&&state.session.refresh_token){
    await renewSession();
    token=state.session.access_token;
  }
  const response=await fetch(settings.url+path,{
    ...options,
    headers:{apikey:settings.publishableKey,...(token?{Authorization:'Bearer '+token}:{}),
      'Content-Type':'application/json',...options.headers},
  });
  if(!response.ok) throw new Error('HTTP '+response.status);
  return response.status===204 ? null : response.json();
}
async function load() {
  if(preview) {
    state.items=demo;
    state.marks=JSON.parse(localStorage.getItem('hq-demo-marks')||'{}');
    return;
  }
  if(await request('/rest/v1/rpc/hq_can_open',{method:'POST',body:'{}'})!==true) throw new Error('Нет доступа');
  const [items, marks]=await Promise.all([
    request('/rest/v1/hq_items?select=*&order=priority.asc'),
    request('/rest/v1/hq_marks?select=*'),
  ]);
  state.items=items;
  state.marks=Object.fromEntries(marks.map(mark=>[mark.item_id,mark]));
}
async function persist(item, value) {
  if(preview) {
    const next={...state.marks,[item.id]:value};
    localStorage.setItem('hq-demo-marks',JSON.stringify(next));
    return value;
  }
  const body={item_id:item.id,status:value.status,answer:value.answer,marked_at:value.marked_at};
  const rows=await request('/rest/v1/hq_marks?on_conflict=item_id',{
    method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=representation'},body:JSON.stringify(body),
  });
  if(rows.length!==1) throw new Error('Запись не подтверждена');
  return rows[0];
}
async function mark(item,status,answer=null,previous=null) {
  if(state.pending) return false;
  const old=state.marks[item.id]||{status:'open',answer:null,marked_at:null};
  state.pending=true;
  byId('undo').disabled=true;
  try {
    const value=previous||{status,answer,marked_at:status==='open'?null:new Date().toISOString()};
    state.marks[item.id]=await persist(item,value);
    render();
    const label={open:'Возвращено в новые',done:'Сохранено в журнале',seen:'Сохранено в «Просмотрено»',answered:'Ответ сохранён'}[status];
    flash(label,previous?null:()=>mark(item,old.status,old.answer,old));
    return true;
  } catch {
    flash('Не сохранилось. Повторите попытку.',previous?()=>mark(item,status,answer,previous):null);
    return false;
  } finally { state.pending=false; byId('undo').disabled=false; }
}
function taskCard(item) {
  const card=element('article',null,'card task');
  card.dataset.area=item.area||'personal';
  const text=element('div');
  text.append(element('p',item.kind==='question'?'Нужен ответ':areas[item.area]||'Личное','task-label'),element('h3',item.title));
  if(item.body) text.append(element('p',item.body,'meta'));
  const action=item.kind==='question'
    ?button('Ответить',()=>{state.selected=item;byId('response').reset();byId('voice').textContent='';byId('answer').showModal();})
    :button('Сделано',()=>mark(item,'done'));
  card.append(text,action);
  return card;
}
function openItem(item) {
  const content=byId('content');
  content.replaceChildren(element('h2',item.title),element('p',item.body));
  const source=safeLink(item.source_url);
  if(source) {
    const link=element('a',item.kind==='result'?'Открыть исходный материал ↗':'Источник ↗');
    link.href=source;
    link.target='_blank';
    link.rel='noopener noreferrer';
    content.append(link);
  }
  if(item.audio_path&&!preview) {
    const audio=document.createElement('audio');
    audio.controls=true;
    content.append(audio);
    request('/storage/v1/object/sign/hq-audio/'+item.audio_path.split('/').map(encodeURIComponent).join('/'),{
      method:'POST',body:JSON.stringify({expiresIn:900}),
    }).then(result=>{audio.src=settings.url+'/storage/v1'+result.signedURL;})
      .catch(()=>content.append(element('p','Аудио недоступно.')));
  }
  const controls=element('div',null,'controls');
  if(state.marks[item.id]?.status!=='seen') {
    controls.append(button('Просмотрено',async()=>{if(await mark(item,'seen')) byId('detail').close();}));
  }
  content.append(controls);
  byId('detail').showModal();
}
let weekOffset=0;
function dayKey(date) {
  return new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
}
function weekDates() {
  const today=new Date(dayKey(new Date())+'T12:00:00Z');
  today.setUTCDate(today.getUTCDate()-(today.getUTCDay()+6)%7+weekOffset*7);
  return Array.from({length:7},(_,i)=>new Date(today.getTime()+i*86400000));
}
function addTaskFor(day) {
  byId('task-form').reset();
  byId('task-form').elements.date.value=day;
  byId('task-feedback').textContent='';
  byId('task-dialog').showModal();
}
function renderWeek() {
  const dates=weekDates();
  const dateLabel=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',timeZone:'Europe/Stockholm'});
  byId('week-label').textContent=dateLabel.format(dates[0])+' — '+dateLabel.format(dates[6]);
  byId('week-grid').replaceChildren(...dates.map(date=>{
    const key=dayKey(date);
    const cell=element('article',null,'day-cell');
    if(key===dayKey(new Date())) cell.classList.add('current-day');
    const head=element('div',null,'day-head');
    const label=new Intl.DateTimeFormat('ru-RU',{weekday:'short',day:'numeric',timeZone:'Europe/Stockholm'}).format(date);
    const add=button('+',()=>addTaskFor(key),true);
    add.setAttribute('aria-label','Добавить дело на '+label);
    head.append(element('strong',label),add);
    cell.append(head);
    for(const item of state.items.filter(x=>x.kind==='task'&&x.scheduled_for===key)){
      const done=state.marks[item.id]?.status==='done';
      const action=button(item.title,()=>mark(item,done?'open':'done'),true);
      action.dataset.area=item.area||'personal';
      action.classList.add('calendar-task');
      action.setAttribute('aria-pressed',String(done));
      action.setAttribute('aria-label',item.title+(done?' — снять отметку':' — отметить сделанным'));
      cell.append(action);
    }
    return cell;
  }));
}
function renderOverview() {
  const urgent=state.items.filter(x=>x.kind==='question'&&(!state.marks[x.id]||state.marks[x.id].status==='open'));
  byId('urgent').replaceChildren(...(urgent.length?urgent.slice(0,3).map(taskCard):[element('p','Вопросов, требующих ответа, в новом Штабе пока нет.','meta')]));
  byId('more-urgent').hidden=urgent.length<=3;
  byId('remaining-urgent').replaceChildren(...urgent.slice(3).map(taskCard));
  const unread=state.items.filter(x=>x.kind==='result'&&state.marks[x.id]?.status!=='seen');
  byId('review-count').textContent=unread.length;
  byId('review').replaceChildren(...unread.slice(0,5).map(item=>{
    const row=element('article',null,'review-row');
    const open=button(item.title,()=>openItem(item),true);
    open.classList.add('open-result');
    const controls=element('div',null,'review-actions');
    const source=safeLink(item.source_url);
    if(source){
      const link=element('a','Источник ↗');
      link.href=source;
      link.target='_blank';
      link.rel='noopener noreferrer';
      controls.append(link);
    }
    controls.append(button('Просмотрено',()=>mark(item,'seen'),true));
    row.append(open,controls);
    return row;
  }));
  if(!unread.length) byId('review').append(element('p','Непросмотренных результатов нет.','meta'));
  if(unread.length>5){
    const more=element('a','Все результаты');
    more.href='#media';
    more.onclick=()=>{const panel=byId('materials').querySelector('[data-kind="result"]');if(panel)panel.open=true;};
    byId('review').append(more);
  }
  const learning=state.items.filter(x=>x.kind==='project'&&(x.id==='previous-project-agents3'||x.area==='study'));
  const panel=byId('project-focus');
  panel.replaceChildren();
  if(learning.length){
    panel.append(element('h3','Обучение и YouTube'));
    const cards=element('div',null,'project-highlights');
    for(const item of learning.slice(0,3)){
      const card=element('article',null,'card project-cell');
      card.dataset.area=item.area||'study';
      card.append(element('h3',item.title),element('p',item.body.replace('Следующий шаг на момент сохранения\n',''),'project-text'));
      cards.append(card);
    }
    panel.append(cards);
  }
}
function renderProjects() {
  const panels=state.items.filter(x=>x.kind==='project').map(item=>{
    const panel=element('details',null,'card project-cell');
    panel.dataset.area=item.area||'personal';
    const title=element('summary',item.title);
    panel.append(title,element('p',item.body,'project-text'));
    return panel;
  });
  byId('project-list').replaceChildren(...(panels.length?panels:[element('p','Карточки из прежнего Штаба пока не перенесены.','meta')]));
}
function render() {
  renderWeek();
  renderProjects();
  renderOverview();
  const actions=state.items.filter(item=>item.kind==='task'&&(!item.scheduled_for||item.scheduled_for<=dayKey(new Date()))&&(!state.marks[item.id]||state.marks[item.id].status==='open'));
  byId('task-count').textContent=actions.length ? 'Открыто: '+actions.length : '';
  byId('history-count').textContent=Object.values(state.marks).filter(mark=>mark.status!=='open').length;
  const expanded=new Set([...byId('materials').querySelectorAll('details[open]')].map(panel=>panel.dataset.kind));
  byId('actions').replaceChildren(...(actions.length?actions.slice(0,3).map(taskCard):[element('p','На сегодня открытых дел нет.','empty')]));
  byId('more').hidden=actions.length<=3;
  byId('remaining').replaceChildren(...actions.slice(3).map(taskCard));
  byId('materials').replaceChildren(...Object.entries(categories).map(([kind,label])=>{
    const panel=element('details',null,'card');
    const items=state.items.filter(item=>item.kind===kind&&state.marks[item.id]?.status!=='seen');
    panel.dataset.kind=kind;
    panel.open=expanded.has(kind);
    const heading=element('summary');
    heading.append(element('span',label),element('span',String(items.length),'count'));
    panel.append(heading);
    for(const item of items) {
      const row=element('div',null,'media-entry');
      row.append(button(item.title,()=>openItem(item),true));
      panel.append(row);
    }
    if(!items.length) panel.append(element('p','Новых материалов нет.','meta'));
    return panel;
  }));
  const history=state.items.filter(item=>state.marks[item.id]?.status && state.marks[item.id].status!=='open')
    .sort((a,b)=>Date.parse(state.marks[b.id].marked_at)-Date.parse(state.marks[a.id].marked_at));
  byId('history').replaceChildren(...history.map(item=>{
    const record=state.marks[item.id];
    const card=element('article',null,'card journal-entry');
    card.dataset.area=item.area||'personal';
    const date=record.marked_at?new Date(record.marked_at).toLocaleString('ru-RU'):'';
    const label={done:'Сделано',seen:'Просмотрено',answered:item.processed_at?'Учтён ИИ':'Ответ сохранён'}[record.status];
    card.append(element('h3',item.title),element('p',label+' · '+date,'meta'));
    if(record.answer) card.append(element('p',record.answer));
    const controls=element('div',null,'controls');
    if(categories[item.kind]) controls.append(button('Открыть',()=>openItem(item),true));
    controls.append(button('Вернуть в новые',()=>mark(item,'open'),true));
    card.append(controls);
    return card;
  }));
  if(!history.length) byId('history').append(element('p','Отметок пока нет.','meta'));
}
async function logout() {
  try{await request('/auth/v1/logout?scope=local',{method:'POST'});}catch{}
  localStorage.removeItem(authKey);
  location.reload();
}
async function show() {
  if(!preview) {
    if(await request('/rest/v1/rpc/hq_can_open',{method:'POST',body:'{}'})!==true) throw new Error('Нет доступа');
    if(await showClassic(request,logout)) return;
  }
  await load();
  render();
  const shortcuts=byId('shortcuts');
  shortcuts.replaceChildren(...[
    ['Меню','https://dau-2026.github.io/Matplan/','personal'],
    ['Шведский','https://dau-2026.github.io/Tr-na-Svenska/','study'],
  ].map(([label,url,area])=>{
    const link=element('a',label+' ↗','shortcut');
    link.dataset.area=area;
    link.href=url;
    link.target='_blank';
    link.rel='noopener noreferrer';
    return link;
  }));
  byId('workspace').hidden=false;
  byId('access').hidden=true;
  if(!preview&&!byId('logout')){
    const logout=button('Выйти',async()=>{
      try{await request('/auth/v1/logout?scope=local',{method:'POST'});}catch{}
      localStorage.removeItem(authKey);
      location.reload();
    },true);
    logout.id='logout';
    byId('date').parentElement.append(logout);
  }
}
byId('date').textContent=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone:'Europe/Stockholm'}).format(new Date());
byId('undo').onclick=()=>state.undo?.();
byId('show-history').onclick=()=>{
  byId('journal').open=true;
  byId('journal').scrollIntoView({block:'start'});
  byId('journal').querySelector('summary').focus();
};
byId('add-task').onclick=()=>addTaskFor(dayKey(new Date()));
byId('week-prev').onclick=()=>{weekOffset--;renderWeek();};
byId('week-next').onclick=()=>{weekOffset++;renderWeek();};
document.querySelector('.station-nav a[href="#journal"]').onclick=()=>{byId('journal').open=true;};
byId('task-cancel').onclick=()=>byId('task-dialog').close();
byId('task-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const fields=new FormData(form);
  const title=String(fields.get('title')).trim();
  if(!title||state.pending) return;
  const item={id:crypto.randomUUID(),kind:'task',title,body:'',area:fields.get('area'),scheduled_for:fields.get('date'),priority:100};
  state.pending=true;
  try {
    const rows=preview?[item]:await request('/rest/v1/hq_items',{
      method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify(item),
    });
    if(rows.length!==1) throw new Error('Запись не подтверждена');
    state.items.push(rows[0]);
    render();
    byId('task-dialog').close();
    if(item.scheduled_for!==dayKey(new Date())){
      flash('Дело добавлено в календарь на '+item.scheduled_for.split('-').reverse().join('.')+'.');
    }else if(!byId('more').hidden) {
      byId('more').open=true;
      flash('Дело добавлено в «Все дела».');
    }else{
      flash('Дело добавлено в «Сегодня».');
    }
  } catch {
    byId('task-feedback').textContent='Дело не сохранилось. Текст остался в поле.';
  } finally {state.pending=false;}
});
byId('cancel').onclick=()=>byId('answer').close();
byId('answer').addEventListener('close',()=>{state.speech?.abort();state.speech=null;});
byId('response').addEventListener('submit',async event=>{
  event.preventDefault();
  const field=event.currentTarget.querySelector('textarea');
  if(!field.value.trim()) return;
  if(await mark(state.selected,'answered',field.value.trim())) byId('answer').close();
  else byId('voice').textContent='Не сохранилось. Ваш ответ остался в поле.';
});
byId('mic').onclick=()=>{
  const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!Recognition) {byId('voice').textContent='Диктовка в этом браузере недоступна. Можно ввести текст.';return;}
  if(state.speech) {state.speech.stop();return;}
  const speech=new Recognition();
  state.speech=speech;
  speech.lang='ru-RU';
  speech.onresult=event=>{
    const field=byId('response').querySelector('textarea');
    field.value=(field.value+' '+event.results[0][0].transcript).trim();
  };
  speech.onerror=()=>{byId('voice').textContent='Диктовка недоступна. Можно ввести текст.';};
  speech.onend=()=>{state.speech=null;byId('mic').textContent='Микрофон';};
  byId('voice').textContent='Распознавание выполняет браузер.';
  try {speech.start();byId('mic').textContent='Остановить';}
  catch {speech.onerror();speech.onend();}
};
const loginForm=byId('login');
const resetButton=button('Забыли пароль?',async()=>{
  const email=loginForm.querySelector('input[type=email]');
  if(!email.reportValidity()) return;
  resetButton.disabled=true;
  const redirect=new URL('./',location.href);
  try{
    await request('/auth/v1/recover?redirect_to='+encodeURIComponent(redirect.href),{
      method:'POST',body:JSON.stringify({email:email.value.trim()}),
    },null);
    byId('access-message').textContent='Если адрес зарегистрирован, придёт письмо для Штаба. Проверьте также папку «Спам».';
  }catch{
    byId('access-message').textContent='Письмо отправить не удалось. Попробуйте позже.';
  }finally{resetButton.disabled=false;}
},true);
loginForm.append(resetButton);

async function showRecovery() {
  const values=new URLSearchParams(location.hash.slice(1));
  if(values.get('type')!=='recovery'||!values.get('access_token')) return false;
  const token=values.get('access_token');
  history.replaceState(null,'',location.pathname+location.search);
  const form=document.createElement('form');
  const label=element('label','Новый пароль для Штаба');
  const password=document.createElement('input');
  password.type='password';
  password.autocomplete='new-password';
  password.required=true;
  password.minLength=8;
  const submit=element('button','Сохранить новый пароль');
  const status=element('p');
  status.setAttribute('role','status');
  label.append(password);
  form.append(label,submit,status);
  byId('access-message').textContent='Задайте новый пароль для Штаба';
  byId('access').append(form);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    submit.disabled=true;
    try{
      await request('/auth/v1/user',{method:'PUT',body:JSON.stringify({password:password.value})},token);
      try{await request('/auth/v1/logout?scope=global',{method:'POST'},token);}catch{}
      localStorage.removeItem(authKey);
      password.value='';
      form.remove();
      loginForm.hidden=false;
      byId('access-message').textContent='Пароль Штаба обновлён. Войдите с новым паролем.';
    }catch{status.textContent='Пароль не изменён. Проверьте требования или запросите новую ссылку.';}
    finally{submit.disabled=false;}
  });
  return true;
}
byId('login').addEventListener('submit',async event=>{
  event.preventDefault();
  const [email,password]=event.currentTarget.querySelectorAll('input');
  try {
    state.session=await request('/auth/v1/token?grant_type=password',{method:'POST',body:JSON.stringify({email:email.value,password:password.value})},null);
    password.value='';
    await show();
    localStorage.setItem(authKey,JSON.stringify(state.session));
  } catch {state.session=null;byId('access-message').textContent='Не удалось войти или загрузить Штаб.';}
});
(async()=>{
  if(preview){await show();return;}
  if(!settings.url||!settings.publishableKey){byId('access-message').textContent='Подключение к закрытой базе ещё не настроено.';return;}
  if(await showRecovery()) return;
  try {
    state.session=JSON.parse(localStorage.getItem(authKey)||'null');
    if(state.session&&state.session.expires_at<=Date.now()/1000+60&&state.session.refresh_token){
      await renewSession();
    }
    if(state.session&&state.session.expires_at>Date.now()/1000){await show();return;}
  } catch {localStorage.removeItem(authKey);state.session=null;}
  byId('access-message').textContent='Вход в личный Штаб';
  byId('login').hidden=false;
})();



