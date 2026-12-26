{
/* Login screen, and the connection to Supabase */
const $=i=>document.getElementById(i),C=window.PIGEON||{};
const ready0=/^https:\/\/[\w.-]+$/.test((C.url||'').replace(/\/$/,''))&&!/YOUR-/.test(C.url+C.key);
const secret=/^sb_secret_/.test(C.key||'')||(()=>{try{return JSON.parse(atob(C.key.split('.')[1])).role==='service_role'}catch{return false}})();
const sb=ready0&&!secret?supabase.createClient(C.url.replace(/\/$/,''),C.key,{auth:{detectSessionInUrl:false}}):null;
const say=e=>{const m=String(e?.message||''),c=e?.code||'';
 if(/error sending/i.test(m))return'Supabase couldn’t send the email. The owner needs to check the SMTP settings.';
 if(/not invited|Database error/i.test(m))return'That email isn’t on the invite list. Ask the owner of this Pigeon to add it.';
 if(c==='over_email_send_rate_limit'||/after (\d+) seconds/.test(m)){const s=/after (\d+)/.exec(m);return s?`Wait ${s[1]} seconds before asking for another code.`:'Too many codes have been sent this hour. Try again later.'}
 if(c==='otp_expired'||/expired|invalid/i.test(m)&&/token|otp/i.test(m))return'That code is wrong or has expired. Check the newest email, or send a new code.';
 if(c==='email_address_not_authorized')return'Supabase can’t email this address until the owner sets up custom SMTP.';
 if(c==='email_address_invalid'||c==='validation_failed')return'Enter a valid email address.';
 if(e?.status===429)return'Too many tries. Wait a few minutes.';
 if(e?.status>=500&&m)return'Supabase reported a problem: '+m;
 return'Can’t reach the server. Check your connection and try again.'};
const login=()=>new Promise(done=>{let email='',tick,busy=false;$('login').hidden=false;$('lmail').focus();
 const count=n=>{clearInterval(tick);const f=()=>{$('lagain').disabled=n>0;$('lagain').textContent=n>0?`Send again in ${n}s`:'Send a new code';if(n--<=0)clearInterval(tick)};f();tick=setInterval(f,1000)};
 const step=two=>{$('s1').hidden=two;$('s2').hidden=$('s3').hidden=!two;$('lgo').textContent=two?'Log in':'Send code';$('lerr').textContent='';$(two?'lcode':'lmail').focus()};
 const act=async f=>{if(busy)return;busy=true;$('lgo').disabled=true;$('lerr').textContent='';try{await f()}catch(e){$('lerr').textContent=say(e)}busy=false;$('lgo').disabled=false};
 const send=()=>act(async()=>{if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw{code:'validation_failed'};const{error}=await sb.auth.signInWithOtp({email});if(error)throw error;$('lto').textContent=email;$('lcode').value='';step(true);count(60)});
 const check=()=>act(async()=>{const token=$('lcode').value.replace(/\D/g,'');if(token.length<6)throw{code:'otp_expired'};const{error}=await sb.auth.verifyOtp({email,token,type:'email'});if(error)throw error;clearInterval(tick);$('login').hidden=true;done()});
 $('login').firstElementChild.onsubmit=e=>{e.preventDefault();if($('s2').hidden){email=$('lmail').value.trim();send()}else check()};
 $('lagain').onclick=send;$('lback').onclick=()=>step(false)});

const fail=e=>{throw{code:/denied|row-level security/i.test(e.message||'')||e.code==='42501'?'invalid_argument':/size|quota/i.test(e.message||'')?'quota_exceeded':e.status===429?'resource_exhausted':'unavailable'}};
const rpc=async(f,a)=>{let r;try{r=await sb.rpc(f,a)}catch{throw{code:'unavailable'}}if(r.error)fail(r.error);return r.data};
const snap=(id,b)=>({id,exists:b!=null,data:()=>b??undefined,metadata:{fromCache:false}});
/* live queries: one copy per query, updated by Supabase Realtime */
const subs=new Set();let uid;
const visible=(s,r)=>r.col===s.c&&(!s.cid||r.body?.cid===s.cid)&&(s.c!=='chats'||r.body?.members?.includes(uid));
const show=s=>{const l=[...s.rows.values()].sort((a,b)=>(b.body.u||0)-(a.body.u||0));s.next({docs:l.map(r=>snap(r.id,r.body)),metadata:{fromCache:false}})};
const apply=r=>{for(const s of subs){if(r.col!==s.c||!s.loaded)continue;const o=s.rows.get(r.id);if(o&&o.ver>=r.ver)continue;if(visible(s,r))s.rows.set(r.id,r);else if(!s.rows.delete(r.id))continue;show(s)}};
const load=async s=>{const run=s.run=(s.run||0)+1;try{const l=await rpc('pigeon_list',{c:s.c,chat:s.cid||null});if(!subs.has(s)||run!==s.run)return;const m=new Map();for(const r of l){const o=s.rows.get(r.id);m.set(r.id,o&&o.ver>r.ver?o:r)}s.rows=m;s.loaded=true;s.wait=0;if(s.c==='chats')for(const[k,r]of m)if(!visible(s,{...r,col:'chats'}))m.delete(k);show(s)}catch(e){if(!subs.has(s)||run!==s.run)return;if(e.code==='invalid_argument')return s.err?.(e);s.wait=Math.min((s.wait||1000)*2,30000);setTimeout(()=>subs.has(s)&&run===s.run&&load(s),s.wait)}};
const reload=()=>{for(const s of subs)load(s)};
const col=(c,cid)=>({where:(f,o,v)=>col(c,f==='cid'?v:cid),orderBy:()=>col(c,cid),limit:()=>col(c,cid),onSnapshot(next,err){const s={c,cid,next,err,rows:new Map()};subs.add(s);load(s);return()=>subs.delete(s)}});
const write=async(p,op,d)=>{apply(await rpc('pigeon_write',{p,op,d}))};
/* photos live in Supabase Storage as encrypted bytes */
const b64=u=>{let s='';for(let i=0;i<u.length;i+=8192)s+=String.fromCharCode(...u.subarray(i,i+8192));return btoa(s)};
const photo=n=>({
 get:async()=>{const{data,error}=await sb.storage.from('photos').download(n);return snap(n,error?null:{c:b64(new Uint8Array(await data.arrayBuffer()))})},
 set:async d=>{const{error}=await sb.storage.from('photos').upload(n,new Blob([Uint8Array.from(atob(d.c),c=>c.charCodeAt(0))],{type:'application/octet-stream'}),{contentType:'application/octet-stream'});if(error&&!/exists/i.test(error.message))fail(error)},
 delete:async()=>{const{error}=await sb.storage.from('photos').remove([n]);if(error)fail(error)}});
const doc=p=>p.startsWith('photos/')?photo(p.slice(7)):{
 get:async()=>{const{data,error}=await sb.from('docs').select('body').eq('path',p).maybeSingle();if(error)fail(error);return snap(p.split('/').pop(),data?.body)},
 set:d=>write(p,'set',d),update:d=>write(p,'update',d),acquire:async o=>({acquired:await rpc('pigeon_claim',{p,who:o.holder})})};
let room,peerFn,typing=null,joined=false;
const track=()=>{if(joined)room.track({typing}).catch(()=>{})};
const live=async()=>{await sb.realtime.setAuth();
 sb.channel('pigeon-docs').on('postgres_changes',{event:'*',schema:'public',table:'docs'},e=>{const r=e.new;if(r?.body&&r.path)apply(r);else reload()}).subscribe(s=>{if(s==='SUBSCRIBED')reload()});
 room=sb.channel('pigeon-online',{config:{private:true,presence:{key:uid}}});
 room.on('presence',{event:'sync'},()=>{const st=room.presenceState();peerFn?.({peers:Object.entries(st).flatMap(([by,l])=>l.map(x=>({by,isMe:by===uid,presence:{typing:x.typing}})))})}).subscribe(s=>{joined=s==='SUBSCRIBED';track()});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)reload()});addEventListener('online',reload)};
const parts={db:{doc,collection:c=>col(c)},user:{id:async()=>uid,can:async()=>true,me:async()=>({name:''})},room:{presence:async p=>{typing=p.typing??null;track()},onPeers:f=>{peerFn=f}}};
const wipe=()=>{try{for(const k of Object.keys(localStorage))if(k.startsWith('pigeon:'))localStorage.removeItem(k)}catch{}};
const ready=(async()=>{
 if(!sb){$('login').hidden=false;$('s1').replaceChildren(Object.assign(document.createElement('h1'),{textContent:secret?'Wrong key in config.js':'Almost there'}),Object.assign(document.createElement('p'),{textContent:secret?'That is a secret key. Delete it in Supabase now, because it may be public, then use the publishable key instead.':'Add your Supabase project URL and publishable key to config.js, then reload this page.'}));$('lgo').hidden=true;return new Promise(()=>{})}
 for(;;){const{data:{session}}=await sb.auth.getSession();if(session){const{data,error}=await sb.auth.getUser();if(data?.user){uid=data.user.id;let ok=true;try{ok=await rpc('pigeon_ok',{})}catch{}if(ok)break;await sb.auth.signOut();$('lerr').textContent=say({message:'not invited'})}else if(error&&error.status>=400&&error.status<500)await sb.auth.signOut({scope:'local'});else{await new Promise(r=>setTimeout(r,2500));continue}}await login()}
 sb.auth.onAuthStateChange(e=>{if(e==='SIGNED_OUT'){wipe();location.reload()}});
 live()})();
window.claude={ready,use:async x=>{await ready;return parts[x]||null},logout:async()=>{const{error}=await sb.auth.signOut({scope:'local'});if(error)return false;wipe();location.reload()}};
}
