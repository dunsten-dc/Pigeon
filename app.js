{
/* ---------- helpers ---------- */
const $=i=>document.getElementById(i);
const h=(t,p={},...k)=>{const e=document.createElement(t);for(const[a,v]of Object.entries(p)){if(v==null||v===false)continue;if(a.startsWith('on'))e.addEventListener(a.slice(2),v);else if(a==='cls')e.className=v;else if(a==='style')e.style.cssText=v;else if(a==='value')e.value=v;else e.setAttribute(a,v===true?'':v)}e.append(...k.flat().filter(x=>x!=null&&x!==false));return e};
const svg=(d,c='i',vb='0 0 24 24')=>{const s=document.createElementNS('http://www.w3.org/2000/svg','svg');s.setAttribute('viewBox',vb);s.setAttribute('class',c);s.setAttribute('aria-hidden','true');for(const x of[].concat(d)){const p=document.createElementNS(s.namespaceURI,'path');p.setAttribute('d',x);s.append(p)}return s};
const store={get(k){try{return localStorage.getItem('pigeon:'+k)}catch{return null}},set(k,v){try{v?localStorage.setItem('pigeon:'+k,v):localStorage.removeItem('pigeon:'+k)}catch{}}};
const rid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const limit=(p,ms)=>Promise.race([p,wait(ms).then(()=>{throw{code:'timeout'}})]);
const hm=t=>new Date(t).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
const dayKey=t=>new Date(t).toDateString();
const dayName=t=>{const y=new Date();if(dayKey(t)===y.toDateString())return'Today';y.setDate(y.getDate()-1);if(dayKey(t)===y.toDateString())return'Yesterday';return new Date(t).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'})};
const when=t=>dayName(t)==='Today'?hm(t):dayName(t);
const COL=['#2340c7','#b3261a','#6a45c9','#0f6e7a','#8a4b08','#a3246b'];
/* keyed list: only rows whose signature changed are redrawn */
const sync=(box,items,make)=>{const old=new Map([...box.children].map(e=>[e.dataset.k,e]));let at=box.firstElementChild;for(const it of items){let e=old.get(it.k);old.delete(it.k);if(!e||e.dataset.s!==it.s){const n=make(it);n.dataset.k=it.k;n.dataset.s=it.s;if(e){const f=e.contains(document.activeElement);if(at===e)at=n;e.replaceWith(n);if(f)(n.matches('button')?n:n.querySelector('button'))?.focus()}e=n}if(e===at)at=at.nextElementSibling;else box.insertBefore(e,at)}for(const e of old.values())e.remove()};
/* one write at a time per document */
const lanes={};const lane=(k,f)=>{const p=(lanes[k]||Promise.resolve()).catch(()=>{}).then(f);lanes[k]=p;return p};

/* ---------- encryption (ECDH P-256 + AES-GCM) ---------- */
const S=crypto.subtle,te=new TextEncoder,td=new TextDecoder,EC={name:'ECDH',namedCurve:'P-256'};
const b64=u=>{let s='';for(let i=0;i<u.length;i+=8192)s+=String.fromCharCode(...u.subarray(i,i+8192));return btoa(s)};
const un64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const seal=async(k,bytes,aad)=>{const iv=crypto.getRandomValues(new Uint8Array(12)),c=new Uint8Array(await S.encrypt({name:'AES-GCM',iv,additionalData:te.encode(aad)},k,bytes)),o=new Uint8Array(12+c.length);o.set(iv);o.set(c,12);return b64(o)};
const unseal=async(k,s,aad)=>{const u=un64(s);return new Uint8Array(await S.decrypt({name:'AES-GCM',iv:u.subarray(0,12),additionalData:te.encode(aad)},k,u.subarray(12)))};
const sealJ=(k,o,a)=>seal(k,te.encode(JSON.stringify(o)),a);
const memo=new Map();
const openJ=(k,s,a)=>{const id=a+s;if(!memo.has(id))memo.set(id,unseal(k,s,a).then(u=>JSON.parse(td.decode(u))).catch(()=>null));return memo.get(id)};
let priv,pub;
const pair=async p=>S.deriveKey({name:'ECDH',public:await S.importKey('jwk',{kty:'EC',crv:'P-256',x:p.x,y:p.y,ext:true},EC,false,[])},priv,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
const wrap=async(raw,to,cid)=>({by:me,c:await seal(await pair(to===me?pub:people[to].pub),raw,cid+to)});
const keyMemo={};
const chatKey=c=>{const w=c.keys?.[me];if(!w)return Promise.resolve(null);const id=c.id+w.c;return keyMemo[id]??=(async()=>{try{const raw=await unseal(await pair(w.by===me?pub:people[w.by].pub),w.c,c.id+me);return{raw,k:await S.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])}}catch{delete keyMemo[id];return null}})()};

/* ---------- state ---------- */
let db,user,room,me,people={},chats=[],loaded=false,cur=null,view=null,peers=[],pend=[],reply=null,edit=null,photo=null,joined=false;
const sent={};
const nameOf=id=>id===me?'You':people[id]?.name||'Someone';
const colOf=id=>COL[(people[id]?.col|0)%COL.length];
const online=id=>peers.some(p=>p.by===id&&!p.isMe);
const others=c=>c.members.filter(x=>x!==me);
const chatBy=id=>chats.find(c=>c.id===id);
const titleOf=async c=>{if(c.kind==='group'){const k=await chatKey(c);return(k&&(await openJ(k.k,c.name,c.id+'name'))?.x)||'Group'}const o=others(c)[0];return o?nameOf(o):'Notes to self'};
const face=(label,col,on)=>h('span',{cls:'av'+(on?' on':''),style:'background:'+col,'aria-hidden':'true'},[...(label||'?').trim()].slice(0,1).join('').toUpperCase());
const chatFace=(c,t)=>{const o=others(c)[0];return c.kind==='group'?face(t,COL[parseInt(c.id.slice(-2),36)%COL.length||0]):face(t,colOf(o||me),o&&online(o))};
const unread=c=>{const n=others(c).reduce((s,o)=>s+(c.cnt?.[o]|0),0);return Math.max(0,n-(c.rd?.[me]?.n|0))};
const bar=t=>{$('bar').hidden=!t;$('bar').textContent=t||''};
const why=e=>({quota_exceeded:'Pigeon’s storage is full. Delete some photos, then try again.',resource_exhausted:'Too many messages at once. Wait a moment and try again.',invalid_argument:'That didn’t go through. You may no longer be in this chat.'})[e?.code]||'Couldn’t reach the server. Check your connection and try again.';

/* ---------- chat list ---------- */
let listRun=0;
const drawList=async()=>{if(!joined)return;const run=++listRun,q=$('find').value.trim().toLowerCase(),out=[];
 for(const c of[...chats].sort((a,b)=>(b.last?.t||b.made)-(a.last?.t||a.made))){
  const t=await titleOf(c);if(q&&!t.toLowerCase().includes(q))continue;
  const k=await chatKey(c),l=c.last,ty=peers.find(p=>!p.isMe&&p.presence?.typing===c.id&&c.members.includes(p.by));let s=c.kind==='group'?'Group created':'Say hello';
  if(l&&k){const p=await openJ(k.k,l.c,c.id+'last');s=(l.by===me?'You: ':c.kind==='group'?nameOf(l.by)+': ':'')+(p?p.del?'Message deleted':(p.ph?'Photo'+(p.x?' · ':''):'')+(p.x||''):'New message')}
  if(ty)s='typing…';const n=c.id===cur&&!document.hidden?0:unread(c),o=others(c)[0];
  out.push({k:c.id,s:JSON.stringify([t,s,n,l?.t,c.id===cur,o&&online(o),colOf(o||me),l&&dayName(l.t)]),c,t,sub:s,n})}
 if(run!==listRun)return;
 sync($('list'),out,({c,t,sub,n})=>h('button',{cls:'row','aria-current':String(c.id===cur),onclick:()=>openChat(c.id)},chatFace(c,t),h('div',{},h('div',{cls:'l'},h('b',{cls:'cut'},t),h('span',{cls:'dim'},c.last?when(c.last.t):'')),h('div',{cls:'l'},h('span',{cls:'dim cut'},sub),n?h('span',{cls:'n','aria-label':n+' unread'},n>99?'99+':n):null))));
 const N=$('listNote'),mode=out.length?'':q?'q':loaded?'e':'l';if(N.dataset.m!==mode){N.dataset.m=mode;N.hidden=!mode;
  N.replaceChildren(...(mode==='q'?[h('p',{cls:'dim'},'No chats match that search.')]:mode==='l'?[h('p',{cls:'dim'},'Loading your chats…')]:mode==='e'?[h('p',{},'No chats yet. Send friends the address of this site. Once they log in and set up a profile, you can message them.'),h('button',{cls:'btn',onclick:newChat},'Start a chat'),h('button',{cls:'btn alt',onclick:()=>startDM(me)},'Write a note to self')]:[]))}};

/* ---------- open chat ---------- */
const closeView=()=>{if(!view)return;view.off.forEach(f=>f());view=null};
const openChat=id=>{if(cur===id&&view)return $('app').classList.add('open');const c=chatBy(id);if(!c)return;
 saveDraft();closeView();cur=id;store.set('open',id);clearCtx();photo=null;
 let ok;const v=view={id,off:[],logs:{},subs:new Set(),show:80,q:'',mine:new Promise(r=>ok=r),ok,got:false};
 $('app').classList.add('open');$('none').hidden=true;for(const i of['head','msgs','comp'])$(i).hidden=false;$('find2').hidden=true;$('find2').value='';$('emo').hidden=true;
 $('msgs').replaceChildren(h('div',{cls:'day'},'Loading messages…'));
 $('txt').value=store.get('d:'+id)||'';grow();listen(v,c);drawHead();drawList();
 v.timer=setTimeout(()=>{if(view===v&&!v.got)bar('Can’t reach the server yet. Messages may be out of date.')},10000);
 if(matchMedia('(hover:hover)').matches)$('txt').focus()};
const listen=(v,c)=>{for(const m of new Set([...c.members,...(c.past||[])])){if(v.subs.has(m))continue;v.subs.add(m);
 v.off.push(db.collection('logs/'+m+'/c').where('cid','==',c.id).orderBy('u','desc').limit(30).onSnapshot(s=>{v.logs[m]=s.docs.map(d=>({id:d.id,...d.data()}));
  if(!s.metadata.fromCache){v.got=true;clearTimeout(v.timer);bar('');if(m===me)v.ok()}if(view===v)drawMsgs()},e=>{if(view===v)bar(why(e))}))}};
const mergeMsgs=async(v,c)=>{const k=await chatKey(c);if(!k)return null;const out=[],rx={};
 for(const[u,docs]of Object.entries(v.logs))for(const d of docs){if(d.rx)for(const[m,e]of Object.entries(d.rx))if(e)((rx[m]??={})[u]=e);
  if(d.m)for(const[id,m]of Object.entries(d.m))out.push((async()=>({id,u,t:m.t,e:m.e,d:m.d,b:m.d?{}:await openJ(k.k,m.c,c.id+u+id)}))())}
 const a=await Promise.all(out);for(const p of pend)if(p.cid===c.id){const f=a.find(x=>x.id===p.id);if(f)f.p=p;else a.push({id:p.id,u:me,t:p.t,b:p.b,p})}
 for(const m of a)m.rx=rx[m.id];return a.sort((x,y)=>x.t-y.t||(x.id<y.id?-1:1))};
let msgRun=0;
const drawMsgs=async()=>{const v=view,c=chatBy(cur);if(!v||!c)return;const run=++msgRun,all=await mergeMsgs(v,c);if(run!==msgRun||view!==v)return;
 const box=$('msgs');if(!all){box.replaceChildren(h('div',{cls:'day'},'This chat can’t be unlocked with your account.'));return}
 v.all=all;const low=box.scrollHeight-box.scrollTop-box.clientHeight<90,first=!v.drawn;
 let l=v.q?all.filter(m=>m.b?.x?.toLowerCase().includes(v.q)):all;const more=l.length>v.show;l=l.slice(-v.show);
 const it=[];if(more)it.push({k:'older',s:'1'});if(!l.length)it.push({k:'empty',s:v.q+v.got,txt:v.q?'No messages match':v.got?'No messages yet. Say hello.':'Loading messages…'});
 let pd='',pu='';for(const m of l){const d=dayKey(m.t);if(d!==pd){it.push({k:'d'+d,s:dayName(m.t),txt:dayName(m.t)});pd=d;pu=''}
  const o=others(c),st=m.p?m.p.fail?'f':'w':o.length&&o.every(x=>(c.rd?.[x]?.t||0)>=m.t)?'r':'s',rp=m.b?.r&&all.find(x=>x.id===m.b.r);
  it.push({k:m.id,s:JSON.stringify([m.b,m.e,m.d,m.rx,m.u===me&&st,m.p?.fail,pu!==m.u,nameOf(m.u),colOf(m.u),rp&&[rp.b,rp.d]]),m,st,rp,first:pu!==m.u,c});pu=m.u}
 if(first)box.replaceChildren();v.drawn=true;const newest=all.at(-1)?.id,mineNew=newest!==v.newest&&all.at(-1)?.u===me;v.newest=newest;
 sync(box,it,x=>x.k==='older'?h('button',{id:'older',cls:'btn alt',onclick:()=>{const b=box.scrollHeight-box.scrollTop;v.show+=80;drawMsgs().then(()=>box.scrollTop=box.scrollHeight-b)}},'Show older messages'):x.m?bubble(x):h('div',{cls:'day'},x.txt));
 if(first||low||mineNew)box.scrollTop=box.scrollHeight;markRead()};
const linkify=t=>t.split(/(https:\/\/[^\s<>"]+)/g).map((p,i)=>i%2?h('a',{href:p,target:'_blank',rel:'noopener noreferrer'},p):p);
const brief=m=>m.d?'Message deleted':(m.b?.ph?'Photo ':'')+(m.b?.x||'');
const bubble=({m,st,rp,first,c})=>{const mine=m.u===me,b=h('div',{cls:'b'});
 if(!mine&&first&&c.kind==='group')b.append(h('div',{cls:'nm',style:`color:light-dark(${colOf(m.u)},color-mix(in srgb,${colOf(m.u)} 45%,white))`},nameOf(m.u)));
 if(rp)b.append(h('button',{cls:'q',onclick:()=>[...$('msgs').children].find(e=>e.dataset.k===rp.id)?.scrollIntoView({block:'center'})},h('b',{},nameOf(rp.u)),h('span',{cls:'cut',style:'display:block'},brief(rp))));
 if(m.d)b.append(h('div',{cls:'t gone'},'Message deleted'));else if(!m.b)b.append(h('div',{cls:'t gone'},'This message can’t be read'));
 else{if(m.b.ph){const p=h('button',{cls:'ph',style:`aspect-ratio:${+m.b.w||4}/${+m.b.h||3}`,'aria-label':'Open photo'});loadPhoto(c,m).then(u=>{if(!u)return p.append('Photo unavailable');p.append(h('img',{src:u,alt:m.b.x||'Photo from '+nameOf(m.u)}));p.onclick=()=>modal(h('div',{},h('img',{src:u,alt:'Photo'}),h('div',{cls:'acts'},h('button',{cls:'btn',onclick:shut},'Close'))),'pic')});b.append(p)}
  if(m.b.x)b.append(h('div',{cls:'t'},linkify(m.b.x)))}
 const f=h('div',{cls:'f'},m.e&&!m.d?h('span',{},'edited'):null,h('span',{},hm(m.t)));
 if(mine&&!m.d){const L={w:'Sending',s:'Sent',r:'Read',f:'Not sent'}[st],i=h('span',{cls:st==='r'?'rd':'',role:'img','aria-label':L,title:L},svg(st==='w'?['M12 5v7l4 2','M12 2a10 10 0 100 20 10 10 0 000-20']:st==='r'?['M2 13l5 5L17 6','M13 17l1 1L25 6']:st==='f'?['M12 5v9M12 18v.1']:['M4 13l5 5L20 6'],'',st==='r'?'0 0 27 24':'0 0 24 24'));f.append(i)}
 if(!m.d&&m.b&&!m.p)f.append(h('button',{cls:'mo','aria-label':'Message options',onclick:()=>msgMenu(c,m)},svg('M6 9l6 6 6-6')));
 b.append(f);const e=h('div',{cls:'m'+(mine?' me':'')+(first?' first':'')},b);
 if(m.rx&&!m.d){const g={};for(const[u,x]of Object.entries(m.rx))(g[x]??=[]).push(u);e.append(h('div',{cls:'rx'},Object.entries(g).map(([x,us])=>h('button',{cls:us.includes(me)?'mine':'',title:us.map(nameOf).join(', '),'aria-label':x+' from '+us.map(nameOf).join(', '),onclick:()=>react(c,m,x)},x+(us.length>1?' '+us.length:'')))))}
 if(m.p?.fail)e.append(h('button',{cls:'fail',onclick:()=>deliver(m.p)},m.p.fail+' Tap to retry.'));return e};
const pics={};
const loadPhoto=(c,m)=>pics[m.id]??=(async()=>{if(m.p?.url)return m.p.url;try{const s=await db.doc(`photos/${c.id}/${m.u}/${m.id}`).get(),k=await chatKey(c);if(!s.exists)throw 0;return URL.createObjectURL(new Blob([await unseal(k.k,s.data().c,c.id+m.id+'photo')],{type:'image/jpeg'}))}catch{delete pics[m.id];return null}})();
const drawHead=async()=>{const c=chatBy(cur);if(!c||!view)return;const t=await titleOf(c),o=others(c)[0];if(c.id!==cur)return;
 const ty=[...new Set(peers.filter(p=>!p.isMe&&p.presence?.typing===c.id&&c.members.includes(p.by)).map(p=>p.by))];
 const s=ty.length?(c.kind==='group'?ty.map(nameOf).join(', ')+' ':'')+'typing…':c.kind==='group'?c.members.map(nameOf).join(', '):!o?'Only you can see this':online(o)?'Online':people[o]?.seen?'Last seen '+(dayName(people[o].seen)==='Today'?'today':dayName(people[o].seen))+' at '+hm(people[o].seen):'';
 const sig=JSON.stringify([c.id,t,s,o&&online(o),colOf(o||me)]);if($('who').dataset.s===sig)return;$('who').dataset.s=sig;$('who').replaceChildren(chatFace(c,t),h('div',{},h('b',{cls:'cut'},t),h('div',{cls:'dim cut'},s)))};
const markRead=()=>{const c=chatBy(cur);if(!c||document.hidden||!view?.got||!c.last)return;if(matchMedia('(max-width:640px)').matches&&!$('app').classList.contains('open'))return;
 const n=others(c).reduce((s,o)=>s+(c.cnt?.[o]|0),0),r=c.rd?.[me];if(!others(c).length||(r&&r.n===n&&r.t>=c.last.t)||(view.rn===n&&view.rt===c.last.t))return;const t=c.last.t;view.rn=n;view.rt=t;
 lane('chat'+c.id,()=>db.doc('chats/'+c.id).update({rd:{[me]:{n,t}}})).catch(()=>{})};

/* ---------- sending ---------- */
const chunk={};
const saveLog=async(v,cid,id,entry)=>{await limit(v.mine,15000);return lane('log'+cid,async()=>{
 let k=chunk[cid];const size=JSON.stringify(entry).length;
 if(!k){const d=(v.logs[me]||[]).find(x=>x.m);k=d?{id:d.id,n:Object.keys(d.m).length,z:JSON.stringify(d).length}:null}
 if(k&&k.n<100&&k.z+size<40000){await db.doc(`logs/${me}/c/${k.id}`).update({m:{[id]:entry}});chunk[cid]={id:k.id,n:k.n+1,z:k.z+size}}
 else{const nid=cid+'~'+rid();await db.doc(`logs/${me}/c/${nid}`).set({cid,u:Date.now(),m:{[id]:entry}});chunk[cid]={id:nid,n:1,z:size}}})};
const deliver=async p=>{p.fail='';drawMsgs();try{const c=chatBy(p.cid),{k}=await chatKey(c);
  if(p.bytes&&!p.up){await db.doc(`photos/${c.id}/${me}/${p.id}`).set({cid:c.id,c:await seal(k,p.bytes,c.id+p.id+'photo')});p.up=true}
  if(!p.logged){const enc=await sealJ(k,p.b,c.id+me+p.id);await saveLog(p.v,c.id,p.id,{t:p.t,c:enc});p.logged=true}
  const prev=await sealJ(k,{x:(p.b.x||'').slice(0,90),ph:p.b.ph},c.id+'last');
  await lane('chat'+c.id,async()=>{const now=chatBy(c.id)||c,n=Math.max(now.cnt?.[me]|0,sent[c.id]|0)+1;await db.doc('chats/'+c.id).update({cnt:{[me]:n},...((now.last?.t||0)<=p.t?{last:{t:p.t,by:me,id:p.id,c:prev}}:{})});sent[c.id]=n});
  pend=pend.filter(x=>x!==p)}catch(e){p.fail=why(e)}drawMsgs()};
const submit=async()=>{const x=$('txt').value.trim(),c=chatBy(cur);if(!c||(!x&&!photo))return;
 if(edit){const m=edit;if(!x)return;clearCtx();$('txt').value='';saveDraft();grow();try{await change(c,m,{...m.b,x})}catch(e){bar(why(e))}return}
 const id=rid(),b={x};if(reply)b.r=reply.id;const p={id,cid:c.id,t:Math.max(Date.now(),(c.last?.t||0)+1),b,v:view};
 if(photo){Object.assign(b,{ph:1,w:photo.w,h:photo.h});p.bytes=photo.bytes;p.url=photo.url}
 pend.push(p);photo=null;clearCtx();$('txt').value='';saveDraft();grow();typing(false);deliver(p)};
const holder=(v,id)=>(v.logs[me]||[]).find(d=>d.m?.[id]);
const change=async(c,m,b)=>{const d=holder(view,m.id);if(!d)throw 0;const{k}=await chatKey(c),en=b?{c:await sealJ(k,b,c.id+me+m.id),e:1}:{c:'',d:1};
 await lane('log'+c.id,()=>db.doc(`logs/${me}/c/${d.id}`).update({m:{[m.id]:en}}));
 if(!b&&m.b.ph)await db.doc(`photos/${c.id}/${me}/${m.id}`).delete();
 if(chatBy(c.id)?.last?.id===m.id){const l=await sealJ(k,b?{x:b.x.slice(0,90),ph:b.ph}:{del:1},c.id+'last');await lane('chat'+c.id,()=>db.doc('chats/'+c.id).update({last:{c:l}}))}};
const react=async(c,m,x)=>{const v=view,val=m.rx?.[me]===x?'':x;try{await limit(v.mine,15000);await lane('rx'+c.id,async()=>{const r=db.doc(`logs/${me}/c/${c.id}~rx`);if((v.logs[me]||[]).some(d=>d.rx)||v.rx)await r.update({rx:{[m.id]:val}});else{await r.set({cid:c.id,u:9e15,rx:{[m.id]:val}});v.rx=1}})}catch(e){bar(why(e))}};
const msgMenu=(c,m)=>{const go=f=>()=>{shut();f()};modal(h('div',{},h('div',{cls:'big'},['👍','❤️','😂','😮','😢','🙏'].map(x=>h('button',{cls:m.rx?.[me]===x?'mine':'','aria-label':'React '+x,onclick:go(()=>react(c,m,x))},x))),h('div',{cls:'menu'},
 h('button',{onclick:go(()=>{clearCtx();reply=m;ctx();$('txt').focus()})},'Reply'),m.b.x?h('button',{onclick:()=>{navigator.clipboard.writeText(m.b.x).catch(()=>bar('Copying isn’t allowed in this browser.'));shut()}},'Copy text'):null,
 m.u===me?h('button',{onclick:go(()=>{clearCtx();edit=m;$('txt').value=m.b.x||'';grow();ctx();$('txt').focus()})},'Edit'):null,
 m.u===me?h('button',{cls:'bad',onclick:()=>ask('Delete this message for everyone?','This can’t be undone.','Delete',()=>change(c,m,null))},'Delete for everyone'):null,h('button',{onclick:shut},'Cancel'))))};
const clearCtx=()=>{if(edit)$('txt').value='';reply=edit=null;ctx()};
const ctx=()=>{const m=reply||edit,b=$('ctx');b.hidden=!m&&!photo;if(b.hidden)return;b.replaceChildren(photo?h('img',{src:photo.url,alt:'Photo to send'}):'',h('div',{},m?h('b',{},edit?'Editing message':'Replying to '+nameOf(m.u)):'Add a caption, or just send',m?h('span',{cls:'cut',style:'display:block'},brief(m)):null),h('button',{type:'button',cls:'ib','aria-label':'Cancel',onclick:()=>{photo=null;clearCtx();grow()}},svg('M6 6l12 12M18 6L6 18')))};
const pickPhoto=async f=>{if(!f)return;if(!cur)return;try{const im=await createImageBitmap(f);let s=Math.min(1,1200/Math.max(im.width,im.height)),q=.8,blob,cv;
  do{cv=h('canvas');cv.width=Math.max(1,Math.round(im.width*s));cv.height=Math.max(1,Math.round(im.height*s));const g=cv.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,cv.width,cv.height);g.drawImage(im,0,0,cv.width,cv.height);blob=await new Promise(r=>cv.toBlob(r,'image/jpeg',q));q-=.12;if(q<.45){q=.7;s*=.75}}while(blob.size>110000&&s>.05);
  photo={bytes:new Uint8Array(await blob.arrayBuffer()),url:URL.createObjectURL(blob),w:cv.width,h:cv.height};edit=null;ctx();$('txt').focus()}catch{bar('That file couldn’t be opened as a photo. Try a JPEG or PNG.');setTimeout(()=>bar(''),5000)}};

/* ---------- dialogs ---------- */
const D=$('dlg');let locked=false;
const modal=(n,cls='')=>{D.className=cls;D.replaceChildren(n);if(!D.open)D.showModal()};
const shut=()=>{locked=false;if(D.open)D.close()};
D.addEventListener('cancel',e=>{if(locked)e.preventDefault()});D.addEventListener('click',e=>{if(e.target===D&&!locked)shut()});
const ask=(t,p,yes,f)=>modal(h('div',{},h('h2',{},t),h('p',{},p),h('div',{cls:'acts'},h('button',{cls:'btn alt',onclick:shut},'Cancel'),h('button',{cls:'btn bad',onclick:async e=>{e.target.disabled=true;try{await f();shut()}catch(x){bar(why(x));shut()}}},yes))));
const contacts=()=>Object.keys(people).filter(i=>i!==me&&people[i].pub&&people[i].name).sort((a,b)=>nameOf(a).localeCompare(nameOf(b)));
const person=id=>[face(nameOf(id),colOf(id),online(id)),h('div',{style:'flex:1'},h('b',{cls:'cut',style:'display:block'},nameOf(id)),h('div',{cls:'dim cut'},people[id]?.about||''))];
const newChat=()=>{const cs=contacts();modal(h('div',{},h('h2',{},'New chat'),h('div',{cls:'pick'},h('button',{cls:'row',onclick:()=>startDM(me)},face('✎',COL[3]),h('div',{},h('b',{},'Note to self'),h('div',{cls:'dim'},'A private place for reminders'))),cs.length?h('button',{cls:'row',onclick:newGroup},face('+',COL[1]),h('div',{},h('b',{},'New group'))):null,cs.map(i=>h('button',{cls:'row',onclick:()=>startDM(i)},person(i)))),
 cs.length?null:h('p',{},'Nobody else has joined yet. Send friends the address of this site. They show up here after they log in and set up a profile.'),h('div',{cls:'acts'},h('button',{cls:'btn alt',onclick:shut},'Close'))))};
const makeChat=async(id,kind,members,name)=>{const raw=crypto.getRandomValues(new Uint8Array(32)),k=await S.importKey('raw',raw,'AES-GCM',false,['encrypt']),keys={};for(const m of members)keys[m]=await wrap(raw,m,id);
 await db.doc('chats/'+id).set({kind,members,by:me,made:Date.now(),keys,cnt:{},rd:{},...(name?{name:await sealJ(k,{x:name},id+'name')}:{})})};
const waitOpen=async id=>{for(let i=0;i<60&&!chatBy(id);i++)await wait(150);shut();if(chatBy(id))openChat(id);else bar('The chat was created but hasn’t loaded yet.')};
const startDM=async o=>{try{const ids=[...new Set([me,o])].sort(),x=new Uint8Array(await S.digest('SHA-256',te.encode(ids.join('|')))),id='dm'+[...x.slice(0,16)].map(b=>b.toString(16).padStart(2,'0')).join('');
 if(!chatBy(id)){const r=db.doc('chats/'+id),a=await r.acquire({holder:rid(),ttlMs:8000});if(a.acquired){const s=await r.get();if(!s.data()?.kind)await makeChat(id,'dm',ids)}}await waitOpen(id)}catch(e){shut();bar(why(e))}};
const picker=(ids)=>h('div',{cls:'pick'},ids.map(i=>h('label',{cls:'row'},person(i),h('input',{type:'checkbox',value:i}))));
const newGroup=()=>{const n=h('input',{cls:'fld',id:'gname',maxlength:60,placeholder:'e.g. Weekend football'}),p=picker(contacts()),e=h('p',{role:'alert',style:'color:var(--red)'}),b=h('button',{cls:'btn',onclick:async()=>{const m=[...p.querySelectorAll(':checked')].map(x=>x.value);if(!n.value.trim())return e.textContent='Give the group a name.';if(!m.length)return e.textContent='Choose at least one person.';if(m.length>29)return e.textContent='Groups can have up to 30 people.';b.disabled=true;const id='g'+rid();try{await makeChat(id,'group',[me,...m],n.value.trim());await waitOpen(id)}catch(x){e.textContent=why(x);b.disabled=false}}},'Create group');
 modal(h('div',{},h('h2',{},'New group'),h('label',{for:'gname'},'Group name'),n,h('label',{},'People'),p,e,h('div',{cls:'acts'},h('button',{cls:'btn alt',onclick:shut},'Cancel'),b)))};
const info=async()=>{const c=chatBy(cur);if(!c)return;const t=await titleOf(c);if(c.kind!=='group'){const o=others(c)[0];return modal(h('div',{},h('div',{cls:'row'},o?person(o):[face('✎',COL[3]),h('div',{},h('b',{},t))]),h('p',{cls:'dim'},'Messages and photos here are encrypted. Other people using Pigeon can’t see them.'),h('div',{cls:'acts'},h('button',{cls:'btn',onclick:shut},'Close'))))}
 const n=h('input',{cls:'fld',id:'rname',maxlength:60,value:t}),add=contacts().filter(i=>!c.members.includes(i)),p=picker(add),b=h('button',{cls:'btn',onclick:async()=>{const m=[...p.querySelectorAll(':checked')].map(x=>x.value),up={};if(c.members.length+m.length>30)return bar('Groups can have up to 30 people.');b.disabled=true;try{const k=await chatKey(c);if(n.value.trim()&&n.value.trim()!==t)up.name=await sealJ(k.k,{x:n.value.trim()},c.id+'name');if(m.length){up.keys={};for(const x of m)up.keys[x]=await wrap(k.raw,x,c.id);up.members=[...new Set([...(chatBy(c.id)||c).members,...m])]}if(Object.keys(up).length)await lane('chat'+c.id,()=>db.doc('chats/'+c.id).update(up));shut()}catch(x){shut();bar(why(x))}}},'Save');
 modal(h('div',{},h('h2',{},'Group details'),h('label',{for:'rname'},'Group name'),n,h('label',{},c.members.length+' members'),h('div',{cls:'pick'},c.members.map(i=>h('div',{cls:'row'},person(i)))),add.length?[h('label',{},'Add people (they can read earlier messages)'),p]:null,h('div',{cls:'acts'},h('button',{cls:'btn bad',style:'margin-right:auto',onclick:()=>ask('Leave this group?','You’ll stop receiving its messages. Someone in the group can add you back.','Leave',async()=>{const x=chatBy(c.id);await lane('chat'+c.id,()=>db.doc('chats/'+c.id).update({members:x.members.filter(i=>i!==me),past:[...new Set([...(x.past||[]),me])]}));leaveView()})},'Leave'),h('button',{cls:'btn alt',onclick:shut},'Cancel'),b)))};
const leaveView=()=>{saveDraft();closeView();cur=null;store.set('open','');$('app').classList.remove('open');$('none').hidden=false;for(const i of['head','msgs','comp','find2'])$(i).hidden=true;drawList()};
const profile=(isNew,guess='')=>new Promise(done=>{const p=people[me]||{};let col=p.col??Math.floor(Math.random()*COL.length);locked=isNew;
 const n=h('input',{cls:'fld',id:'pname',maxlength:40,value:p.name||guess,autocomplete:'name'}),a=h('input',{cls:'fld',id:'pabout',maxlength:90,value:p.about||'',placeholder:'Optional, e.g. At work until 6'}),e=h('p',{role:'alert',style:'color:var(--red)'}),cs=h('div',{cls:'cols'},COL.map((x,i)=>h('button',{type:'button',style:'background:'+x,'aria-label':'Colour '+(i+1),'aria-pressed':String(i===col),onclick:()=>{col=i;[...cs.children].forEach((b,j)=>b.setAttribute('aria-pressed',String(j===i)))}})));
 const b=h('button',{cls:'btn'},isNew?'Start messaging':'Save');
 modal(h('form',{onsubmit:async ev=>{ev.preventDefault();if(!n.value.trim())return e.textContent='Enter your name.';b.disabled=true;try{await lane('me',()=>db.doc('people/'+me).set({name:n.value.trim(),about:a.value.trim(),col,pub:{x:pub.x,y:pub.y},seen:Date.now()}));shut();done()}catch(x){e.textContent=why(x);b.disabled=false}}},h('h2',{},isNew?'Welcome to Pigeon':'Your profile'),h('label',{for:'pname'},'Your name'),n,h('label',{for:'pabout'},'About'),a,h('label',{},'Your colour'),cs,isNew?h('p',{cls:'dim'},'Everyone using this Pigeon can see your profile, but not your email.'):null,e,h('div',{cls:'acts'},h('button',{type:'button',cls:'btn alt',style:'margin-right:auto',onclick:async()=>{if(await window.claude.logout()===false)e.textContent='Couldn’t log out. Check your connection.'}},'Log out'),isNew?null:h('button',{type:'button',cls:'btn alt',onclick:shut},'Cancel'),b)))});

/* ---------- composer ---------- */
const grow=()=>{const t=$('txt');t.style.height='auto';t.style.height=Math.min(140,t.scrollHeight+3)+'px'};
const saveDraft=()=>{if(cur&&!edit)store.set('d:'+cur,$('txt').value)};
let tyT,tyOn=null;const typing=on=>{clearTimeout(tyT);const v=on?cur:null;if(room&&v!==tyOn){tyOn=v;room.presence({typing:v}).catch(()=>{})}if(on)tyT=setTimeout(()=>typing(false),3000)};
$('txt').addEventListener('input',()=>{grow();saveDraft();typing(!!$('txt').value)});
$('txt').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&matchMedia('(hover:hover)').matches){e.preventDefault();submit()}if(e.key==='Escape'){photo=null;clearCtx();grow()}});
$('txt').addEventListener('paste',e=>{const f=[...e.clipboardData.files].find(x=>x.type.startsWith('image/'));if(f){e.preventDefault();pickPhoto(f)}});
$('form').addEventListener('submit',e=>{e.preventDefault();submit()});
$('pBtn').onclick=()=>$('file').click();$('file').onchange=()=>{pickPhoto($('file').files[0]);$('file').value=''};
$('chat').addEventListener('dragover',e=>e.preventDefault());$('chat').addEventListener('drop',e=>{e.preventDefault();pickPhoto(e.dataTransfer.files[0])});
$('emo').append(...'😀 😂 🤣 😊 😍 😘 😎 🤔 😅 😭 😡 😴 🥳 🤗 😱 🙄 👍 👎 👏 🙌 🙏 💪 👋 👌 ❤️ 💛 💙 💔 🔥 ✨ 🎉 🎂 ☕ 🍜 🍕 🍺 ⚽ 🎵 🚗 ✈️ 🏠 💼 📷 ✅ ❌ ⏰ 🌧️ ☀️'.split(' ').map(x=>h('button',{type:'button','aria-label':x,onclick:()=>{const t=$('txt');t.setRangeText(x,t.selectionStart,t.selectionEnd,'end');saveDraft();grow()}},x)));
$('eBtn').onclick=()=>$('emo').hidden=!$('emo').hidden;
$('sBtn').onclick=()=>{const f=$('find2');f.hidden=!f.hidden;f.value='';if(view){view.q='';drawMsgs()}if(!f.hidden)f.focus()};
$('find2').oninput=()=>{if(view){view.q=$('find2').value.trim().toLowerCase();drawMsgs()}};
$('find').oninput=()=>drawList();$('who').onclick=info;$('back').onclick=leaveView;
$('newBtn').onclick=()=>joined&&newChat();$('meBtn').onclick=()=>joined&&profile(false);
document.addEventListener('visibilitychange',()=>{if(!joined)return;if(document.hidden)lane('me',()=>db.doc('people/'+me).update({seen:Date.now()})).catch(()=>{});else{markRead();drawList();drawMsgs()}});

/* ---------- start ---------- */
const stop=(t,p)=>{$('list').replaceChildren();$('listNote').hidden=false;$('listNote').replaceChildren(h('p',{},h('b',{},t)),h('p',{cls:'dim'},p))};
const myKeys=async()=>{const r=db.doc('data/users/'+me+'/keys');for(let i=0;i<8;i++){const s=await r.get();let j=s.data()?.jwk;if(!j){const a=await r.acquire({holder:rid(),ttlMs:8000});if(!a.acquired){await wait(1500);continue}j=(await r.get()).data()?.jwk;if(!j){const p=await S.generateKey(EC,true,['deriveKey']);const x=await S.exportKey('jwk',p.privateKey);j={kty:x.kty,crv:x.crv,x:x.x,y:x.y,d:x.d};await r.set({jwk:j})}}
  pub={x:j.x,y:j.y};priv=await S.importKey('jwk',{...j,ext:true},EC,false,['deriveKey']);return}throw{code:'unavailable'}};
const redraw=()=>{drawList();drawHead();drawMsgs()};
(async()=>{await window.claude.ready;const slow=setTimeout(()=>stop('Still connecting…','Check your internet connection.'),12000);
 try{if(!window.claude?.use)throw{code:'none'};[db,user]=await Promise.all([claude.use('db'),claude.use('user')]);me=user&&await user.id();clearTimeout(slow);
  if(!db||!me)return stop('Sign in to use Pigeon','Reload the page and log in again.');
  if(await user.can('data.write')===false)return stop('You have view-only access','Ask the owner to share Pigeon with you as an Editor or Contributor, then reload.');
  await myKeys();const mine=await db.doc('people/'+me).get();if(mine.exists)people={[me]:mine.data()};
  $('listNote').replaceChildren(h('p',{cls:'dim'},'Setting up your profile…'));
  const pr=people[me];if(!pr?.name)await profile(true,(await user.me()).name);else lane('me',()=>db.doc('people/'+me).update({pub:{x:pub.x,y:pub.y},seen:Date.now()})).catch(()=>{});
  joined=true;
  db.collection('people').limit(500).onSnapshot(s=>{people=Object.fromEntries(s.docs.map(d=>[d.id,d.data()]));$('meBtn').replaceChildren(face(people[me]?.name,colOf(me)));redraw()},e=>bar(why(e)));
  db.collection('chats').where('members','array-contains',me).onSnapshot(s=>{chats=s.docs.map(d=>({...d.data(),id:d.id})).filter(c=>c.kind);if(!s.metadata.fromCache)loaded=true;
   if(view){const c=chatBy(cur);if(c)listen(view,c);else if(loaded)leaveView()}else if(!cur){const o=store.get('open');if(o&&chatBy(o)&&!matchMedia('(max-width:640px)').matches)openChat(o)}redraw()},e=>bar(why(e)));
  drawList();
  room=await claude.use('room');if(room){room.onPeers(({peers:p})=>{peers=p;drawList();drawHead()},()=>{peers=[];drawList();drawHead()});room.presence({typing:null}).catch(()=>{})}
 }catch(e){clearTimeout(slow);stop('Pigeon couldn’t start',e?.code==='none'?'Reload the page and try again.':why(e))}})();
}
