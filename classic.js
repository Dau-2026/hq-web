function classicFrameBootstrap() {
  let seq=0;
  const waiting=new Map();
  function rpc(op, collection, id, data) {
    return new Promise((resolve,reject)=>{
      const key=++seq;
      const timer=setTimeout(()=>{waiting.delete(key);reject(new Error('Нет ответа от базы'));},15000);
      waiting.set(key,{resolve,reject,timer});
      parent.postMessage({channel:'hq-classic',key,op,collection,id,data},'*');
    });
  }
  const finals=new Set();
  const states=new Set();
  addEventListener('message',event=>{
    if(event.source!==parent||event.data?.channel!=='hq-classic') return;
    const message=event.data;
    if(message.voice==='final') for(const callback of finals) callback({text:message.text});
    if(message.voice==='state') for(const callback of states) callback({state:message.state});
    const pending=waiting.get(message.key);
    if(!pending) return;
    waiting.delete(message.key);
    clearTimeout(pending.timer);
    if(message.ok) pending.resolve(message.value);
    else pending.reject(new Error('Не удалось обратиться к базе'));
  });
  const doc=row=>({id:row?.id,exists:Boolean(row),data:()=>row?.data});
  const snapshots=new Map();
  function refreshAll(){for(const refresh of snapshots.values()) refresh();}
  function collection(name){
    async function get(){
      const rows=await rpc('list',name);
      return {docs:rows.map(doc),metadata:{fromCache:false}};
    }
    function onSnapshot(success,failure){
      let last='',busy=false;
      const refresh=async()=>{
        if(busy) return;
        busy=true;
        try{
          const view=await get();
          const value=JSON.stringify(view.docs.map(x=>[x.id,x.data()]));
          if(value!==last){last=value;success(view);}
        }catch(error){failure?.(error);}
        finally{busy=false;}
      };
      snapshots.set(name,refresh);
      refresh();
      return ()=>snapshots.delete(name);
    }
    return {get,onSnapshot};
  }
  setInterval(()=>{if(!document.hidden)refreshAll();},30000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshAll();});
  const database = {
    collection,
    doc(path){
      const [name,id]=path.split('/');
      const write=async(op,data)=>{await rpc(op,name,id,data);refreshAll();};
      return {
        get:async()=>doc((await rpc('get',name,id))[0]),
        set:data=>write('set',data),
        update:data=>write('update',data),
        delete:()=>write('delete'),
      };
    },
  };
  const voice={
    start:()=>rpc('voice-start'),
    stop:()=>rpc('voice-stop'),
    onFinal:callback=>finals.add(callback),
    onState:callback=>states.add(callback),
  };
  document.addEventListener('DOMContentLoaded',()=>{
    const tools=document.getElementById('tools');
    if(!tools) return;
    const signout=document.createElement('button');
    signout.id='hq-signout';
    signout.type='button';
    signout.textContent='Выйти из Штаба';
    signout.onclick=async()=>{
      signout.disabled=true;
      try{await rpc('logout');}
      catch{signout.disabled=false;}
    };
    tools.append(signout);
  });
  window.claude={use:async name=>name==='db'?database:name==='dictation'?(await rpc('voice-check')?voice:null):null};
}

export async function showClassic(request, logout) {
  const rows=await request('/rest/v1/hq_documents?collection=eq.interface&id=eq.classic&select=data');
  const html=rows[0]?.data?.html;
  if(typeof html!=='string'||!/<head[^>]*>/i.test(html)) return false;

  const frame=document.createElement('iframe');
  frame.title='Штаб';
  frame.setAttribute('sandbox','allow-scripts allow-popups allow-popups-to-escape-sandbox');
  frame.style.cssText='display:block;width:100%;height:100%;min-height:0;border:0;background:#f3f8fb';
  const allow=new Set(['answers','decide','projects','usage','replies','habits','done','news','weeks','wins','profile','status','auto']);
  const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  let recognition=null;
  const send=message=>frame.contentWindow?.postMessage({channel:'hq-classic',...message},'*');

  addEventListener('message',async event=>{
    const m=event.data;
    if(event.source!==frame.contentWindow||m?.channel!=='hq-classic'||!Number.isSafeInteger(m.key)) return;
    try {
      let value;
      if(m.op==='logout') await logout();
      else if(m.op==='voice-check') value=Boolean(Recognition);
      else if(m.op==='voice-start'){
        if(!Recognition) throw new Error('Диктовка недоступна');
        if(!recognition){
          recognition=new Recognition();
          recognition.lang='ru-RU';
          recognition.onstart=()=>send({voice:'state',state:'listening'});
          recognition.onresult=e=>send({voice:'final',text:e.results[0][0].transcript});
          recognition.onend=()=>{recognition=null;send({voice:'state',state:'idle'});};
          recognition.start();
        }
      } else if(m.op==='voice-stop') recognition?.stop();
      else {
        if(!allow.has(m.collection)) throw new Error('Недопустимый раздел');
        const base='/rest/v1/hq_documents';
        const id=typeof m.id==='string'&&m.id.length<=200?m.id:null;
        const filters='?collection=eq.'+encodeURIComponent(m.collection)+(id?'&id=eq.'+encodeURIComponent(id):'');
        const body=(method,data,headers)=>({method,headers,body:JSON.stringify(data)});
        if(m.op==='list') value=await request(base+filters+'&select=id,data&order=id');
        else if(!id) throw new Error('Нет идентификатора');
        else if(m.op==='get') value=await request(base+filters+'&select=id,data');
        else if(m.op==='delete') await request(base+filters,{method:'DELETE'});
        else if(m.op==='set') await request(base+'?on_conflict=collection,id',body('POST',{collection:m.collection,id,data:m.data},{Prefer:'resolution=merge-duplicates,return=minimal'}));
        else if(m.op==='update'){
          const row=await request('/rest/v1/rpc/hq_patch_document',body('POST',{p_collection:m.collection,p_id:id,p_patch:m.data}));
          if(!row?.id&&!row?.[0]?.id) throw new Error('Запись не найдена');
        }else throw new Error('Недопустимая операция');
      }
      send({key:m.key,ok:true,value});
    }catch{send({key:m.key,ok:false});}
  });

  // Prevent a private snapshot from making background requests. Links still
  // open on explicit user action; the parent makes authorized database calls.
  const policy="<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'\">";
  const bootstrap='<script>('+classicFrameBootstrap.toString()+')();</'+'script>';
  frame.srcdoc=html.replace(/<head[^>]*>/i,head=>head+policy+bootstrap);
  frame.style.height='100dvh';
  document.body.replaceChildren(frame);
  document.body.style.margin='0';
  return true;
}
