const assert=require('assert');global.__HSEC_DEV=true;
process.env.SUPABASE_SECRET_KEY='x';process.env.HSEC_LOGIN_PROXY='1';process.env.RESEND_API_KEY='re_test';
const C=require('/tmp/out/netlify/functions/hsec-center.js'),G=require('/tmp/out/netlify/functions/hsec-guard.js');
const T={tables:{},n:0,fx:{},ban:[],logout:0,mails:[],factorDel:[]};
const tb=n=>T.tables[n]||(T.tables[n]=[]);
function filt(rows,qs){return rows.filter(r=>{for(const [k,v] of qs){if(['select','order','limit','on_conflict'].includes(k))continue;
 if(v.startsWith('eq.')){if(String(r[k])!==v.slice(3))return false}else if(v.startsWith('gte.')){if(!(String(r[k]||'')>=v.slice(4)))return false}else if(v==='is.null'){if(r[k]!=null)return false}else if(v==='eq.false'){if(r[k]!==false)return false}}return true})}
async function rest(meth,path,body,extra){const [t,q]=path.split('?');const qs=[...new URLSearchParams(q||'')];const rows=tb(t);
 if(meth==='GET'){let r=filt(rows,qs);const o=qs.find(x=>x[0]==='order');if(o&&/desc/.test(o[1])){const f=o[1].split('.')[0];r=r.slice().sort((a,b)=>String(b[f]).localeCompare(String(a[f]))||(b.id-a.id))}const l=qs.find(x=>x[0]==='limit');return l?r.slice(0,+l[1]):r}
 if(meth==='POST'){const arr=Array.isArray(body)?body:[body];const out=[];for(const b of arr){const oc=qs.find(x=>x[0]==='on_conflict');if(oc){const ex=rows.find(r=>r[oc[1]]===b[oc[1]]);if(ex){Object.assign(ex,b);out.push(ex);continue}}const row=Object.assign({id:++T.n,created_at:new Date().toISOString()},b);if(!row.created_at)row.created_at=new Date().toISOString();rows.push(row);out.push(row)}return out}
 if(meth==='PATCH'){filt(rows,qs).forEach(r=>Object.assign(r,body));return null}
 if(meth==='DELETE'){const del=new Set(filt(rows,qs));T.tables[t]=rows.filter(r=>!del.has(r));return null}}
const jwt=(sub,email,aal)=>'h.'+Buffer.from(JSON.stringify({sub,email,aal})).toString('base64url')+'.s';
const userFromToken=async t=>{try{const p=JSON.parse(Buffer.from(t.split('.')[1],'base64url').toString());return {id:p.sub,email:p.email}}catch(_){return null}};
const fetchM=async(url,o)=>{o=o||{};const R=(s,j)=>({ok:s>=200&&s<300,status:s,json:async()=>j||{}});
 let m;
 if(m=/\/auth\/v1\/admin\/users\/([^/]+)\/factors\/(.+)$/.exec(url)){T.factorDel.push(m[2]);T.fx[m[1]]=(T.fx[m[1]]||[]).filter(f=>f.id!==m[2]);return R(200)}
 if(m=/\/auth\/v1\/admin\/users\/([^/]+)$/.exec(url)){if(o.method==='PUT'){T.ban.push(JSON.parse(o.body).ban_duration);return R(200)}return R(200,{factors:T.fx[m[1]]||[]})}
 if(/logout/.test(url)){T.logout++;return R(204)}
 if(/resend/.test(url)){T.mails.push(JSON.parse(o.body));return R(200)}
 if(/grant_type=password/.test(url)){const b=JSON.parse(o.body);return b.password==='good'?R(200,{user:{id:'u1'},access_token:'a',refresh_token:'r'}):R(400,{error_code:'invalid_credentials',msg:'Invalid login credentials'})}
 return R(404)};
let ipn=0;const ev=(b,tok,ip)=>({httpMethod:'POST',headers:{authorization:tok?'Bearer '+tok:'','x-nf-client-connection-ip':ip||('1.1.1.'+(++ipn)),'x-country':'Togo'},body:JSON.stringify(b)});
const deps={rest,userFromToken,fetch:fetchM,forceProxy:true};
const call=async(b,tok,ip)=>{try{const r=await C.handle(ev(b,tok,ip),deps);return {s:r.statusCode,j:JSON.parse(r.body)}}catch(e){return {s:e.status||500,j:Object.assign({error:e.message},e.extra||{})}}};
const gcall=async(b,ip)=>{try{const r=await G.handle(ev(b,null,ip),deps);return {s:r.statusCode,j:JSON.parse(r.body)}}catch(e){return {s:e.status||500,j:Object.assign({error:e.message},e.extra||{})}}};
(async()=>{
 const A='11111111-1111-1111-1111-111111111111',B='22222222-2222-2222-2222-222222222222';
 const a1=jwt(A,'alice@ex.com','aal1'),a2=jwt(A,'alice@ex.com','aal2'),b1=jwt(B,'bob@ex.com','aal1');
 assert.equal((await call({action:'dashboard'})).s,401);
 // seed settings pour guard (comme après un 1er login)
 await rest('POST','hsec_settings',{user_id:A,email_hash:G.h256('alice@ex.com')});await rest('POST','hsec_settings',{user_id:B,email_hash:G.h256('bob@ex.com')});
 // tableau de bord : sans MFA ni codes
 let d=await call({action:'dashboard'},a1);assert.equal(d.s,200);assert.equal(d.j.score,60);assert.equal(d.j.level,'moyen');assert(d.j.recommendations.some(r=>r.id==='mfa')&&d.j.recommendations.some(r=>r.id==='recovery'));
 // appareils
 const dev='abcdefghijklmnop1234';let r=await call({action:'deviceReport',deviceId:dev,label:'Chrome · Windows'},a1);assert(r.j.isNew);
 r=await call({action:'deviceReport',deviceId:'zzzzzzzzzzzzzzzz9999',label:'iPhone'},a1);assert(r.j.isNew);assert(tb('hsec_alerts').some(x=>x.kind==='new_device'));
 let L2=await call({action:'devices',deviceId:dev},a1);assert.equal(L2.j.devices.length,2);assert(L2.j.devices.find(x=>x.current).label==='Chrome · Windows');
 const ph=L2.j.devices.find(x=>x.label==='iPhone');assert.equal((await call({action:'deviceRevoke',id:ph.id},a1)).s,200);
 assert.equal((await call({action:'deviceReport',deviceId:'zzzzzzzzzzzzzzzz9999',label:'iPhone'},a1)).j.revoked,true);
 assert.equal((await call({action:'deviceRevoke',id:ph.id},b1)).s,404);
 // audit
 assert.equal((await call({action:'audit',kind:'drop_table'},a1)).s,400);
 T.mails.length=0;tb('hsec_settings').find(s=>s.user_id===A).last_mail_at=null;
 assert.equal((await call({action:'audit',kind:'password_change'},a1)).s,200);assert(T.mails.length>=1);assert(!JSON.stringify(T.mails).includes('1.1.1.'));
 assert((await call({action:'audit',kind:'password_change'},a1)).j.deduped);
 // rôles : non propriétaire refusé
 assert.equal((await call({action:'roleSet',email:'bob@ex.com',role:'admin'},a1)).s,403);
 // propriétaire (env) : exige MFA
 process.env.HSEC_OWNER_EMAIL='alice@ex.com';
 let rs=await call({action:'roleSet',email:'bob@ex.com',role:'admin'},a1);assert.equal(rs.s,403);assert(rs.j.mfaEnrollRequired);
 T.fx[A]=[{id:'f1',status:'verified',factor_type:'totp'}];
 rs=await call({action:'roleSet',email:'bob@ex.com',role:'admin'},a1);assert.equal(rs.s,403);assert(rs.j.mfaRequired,'aal1 avec facteur vérifié doit exiger le code');
 {const n0=tb('hsec_devices').length;const dr=await call({action:'deviceReport',deviceId:'nouveauuuuuuuuuu12345',label:'InPrivate'},a1);assert.equal(dr.s,403);assert(dr.j.mfaRequired);assert.equal(tb('hsec_devices').length,n0,'aucun appareil enregistré avant aal2');assert.equal((await call({action:'deviceReport',deviceId:'nouveauuuuuuuuuu12345',label:'InPrivate'},a2)).s,200);}
 rs=await call({action:'roleSet',email:'bob@ex.com',role:'admin'},a2);assert.equal(rs.s,409);assert(rs.j.needTargetMfa,'un admin sans double authentification est refusé');T.fx[B]=[{id:'fb',status:'verified',factor_type:'totp'}];
 rs=await call({action:'roleSet',email:'bob@ex.com',role:'admin'},a2);assert.equal(rs.s,200);
 assert.equal((await call({action:'roleSet',email:'ghost@ex.com',role:'admin'},a2)).s,404);
 assert.equal((await call({action:'roleSet',email:'bob@ex.com',role:'root'},a2)).s,400);
 assert.equal((await call({action:'roles'},b1)).j.role,'admin');
 // admin sans MFA ne peut pas voir le journal global
 assert.equal((await call({action:'auditList',scope:'all'},b1)).s,403);
 assert.equal((await call({action:'auditList',scope:'all'},a2)).s,200);
 assert.equal((await call({action:'auditList',scope:'all'},jwt('33333333-3333-3333-3333-333333333333','eve@ex.com','aal1'))).s,403);
 // incidents
 assert.equal((await call({action:'incidentCreate',title:'Courriel suspect',severity:'high',measure:'Mot de passe changé'},a2)).s,200);
 let inc=(await call({action:'incidents'},a2)).j.incidents;assert(inc.length>=1);const iid=inc.find(i=>i.title==='Courriel suspect').id;
 assert.equal((await call({action:'incidentUpdate',id:iid,status:'resolved',measure:'Sessions fermées'},a2)).s,200);
 const i2=tb('hsec_incidents').find(i=>i.id===iid);assert.equal(i2.status,'resolved');assert(i2.resolved_at);assert.equal(i2.measures.length,2);
 assert.equal((await call({action:'incidentUpdate',id:iid,status:'open'},jwt('33333333-3333-3333-3333-333333333333','eve@ex.com','aal1'))).s,403);
 // récupération : génération (MFA exigée), gel sans codes refusé
 assert.equal((await call({action:'recoveryGenerate'},a1)).s,403);
 assert.equal((await call({action:'freeze'},a2)).s,409);
 const gen=await call({action:'recoveryGenerate'},a2);assert.equal(gen.j.codes.length,10);assert(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(gen.j.codes[0]));
 assert(!JSON.stringify(tb('hsec_recovery')).includes(gen.j.codes[0].replace(/-/g,'')),'codes jamais en clair');
 // gel réel
 let fz=await call({action:'freeze',reason:'Test'},a2);assert.equal(fz.s,200);assert.equal(T.ban.pop(),'876000h');assert(T.logout>=1);
 assert(tb('hsec_settings').find(s=>s.user_id===A).frozen);
 let lg=await gcall({action:'login',email:'alice@ex.com',password:'good'});assert.equal(lg.s,423);assert(lg.j.frozen);
 // récupération publique
 assert.equal((await call({action:'recover',email:'alice@ex.com',code:'AAAA-BBBB-CCCC'})).s,400);
 assert(tb('hsec_events').some(e=>e.kind==='recovery_fail'));
 assert.equal((await call({action:'recover',email:'inconnu@ex.com',code:'AAAA-BBBB-CCCC'})).s,400,'pas d’énumération');
 let rc=await call({action:'recover',email:'alice@ex.com',code:gen.j.codes[0].toLowerCase(),resetMfa:true});assert.equal(rc.s,200);assert.equal(rc.j.remaining,9);assert(rc.j.mfaReset);assert.equal(T.ban.pop(),'none');assert.deepEqual(T.factorDel,['f1']);
 assert.equal((await call({action:'recover',email:'alice@ex.com',code:gen.j.codes[0]})).s,400,'usage unique');
 lg=await gcall({action:'login',email:'alice@ex.com',password:'good'});assert.equal(lg.s,200);
 // verrouillage puis déblocage par code
 for(let i=0;i<5;i++)await gcall({action:'login',email:'alice@ex.com',password:'bad'},'9.9.9.9');
 lg=await gcall({action:'login',email:'alice@ex.com',password:'good'},'9.9.9.9');assert.equal(lg.s,429);assert(lg.j.locked);
 assert(tb('hsec_incidents').some(i=>/Verrouillage/.test(i.title)),'incident auto');
 await new Promise(r=>setTimeout(r,15));
 rc=await call({action:'recover',email:'alice@ex.com',code:gen.j.codes[1]},'8.8.8.8');assert.equal(rc.s,200);
 lg=await gcall({action:'login',email:'alice@ex.com',password:'good'},'9.9.9.9');assert.equal(lg.s,200,'le code de récupération lève le verrou');
 // 5 échecs de récupération => blocage 1 h
 for(let i=0;i<5;i++){G._hits.clear();await call({action:'recover',email:'alice@ex.com',code:'ZZZZ-ZZZZ-ZZ2'+i},'7.7.7.7')}
 G._hits.clear();assert.equal((await call({action:'recover',email:'alice@ex.com',code:gen.j.codes[2]},'7.7.7.7')).s,429);
 // rapport
 T.fx[A]=[{id:'f2',status:'verified'}];
 assert.equal((await call({action:'reportData'},a1)).s,403);
 const rp=await call({action:'reportData'},a2);assert.equal(rp.s,200);assert(rp.j.dashboard&&Array.isArray(rp.j.events)&&Array.isArray(rp.j.incidents));
 assert(!JSON.stringify(rp.j).includes('alice@ex.com'),'courriel masqué dans le rapport');
 // dégel
 assert.equal((await call({action:'unfreeze'},a2)).s,200);assert.equal(T.ban.pop(),'none');
 // --- comportements inhabituels ---
 {const nowI=Date.now(),ev=(ms,c)=>({user_id:B,email_hash:'x',kind:'login_ok',country:c,created_at:new Date(ms).toISOString()});
  tb('hsec_events').push(ev(nowI-3*3600000,'Canada'),ev(nowI-3600000,'Chine'));
  tb('hsec_settings').push&&0;
  const al0=tb('hsec_alerts').filter(x=>x.kind==='anomaly').length, mails0=T.mails.length;
  const d1=await call({action:'dashboard'},b1);assert.equal(d1.s,200);assert(d1.j.anomalies.some(x=>x.rule==='travel'),'déplacement impossible détecté');
  assert(d1.j.recommendations.some(x=>x.id==='anomaly'));
  assert.equal(tb('hsec_alerts').filter(x=>x.kind==='anomaly').length,al0+1,'une alerte créée');
  const d2=await call({action:'dashboard'},b1);assert.equal(tb('hsec_alerts').filter(x=>x.kind==='anomaly').length,al0+1,'pas de doublon sous 24 h');
  assert(tb('hsec_events').some(x=>x.kind==='anomaly'&&x.detail==='travel'));}
 console.log('Centre de sécurité OK');
})().catch(e=>{console.error(e);process.exit(1)});
