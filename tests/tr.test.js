const assert=require('assert');process.env.SUPABASE_SECRET_KEY='x';process.env.HWEB_MAX_STORAGE_MB='1';
const M=require('/tmp/out/netlify/functions/hweb-sites.js');const C=require('/tmp/out/netlify/functions/hweb-trial-cron.js');const T=require('/tmp/out/netlify/functions/hweb-trial.js');
const U1='11111111-1111-1111-1111-111111111111',U2='22222222-2222-2222-2222-222222222222',ST='33333333-3333-3333-3333-333333333333';
let NOW=Date.parse('2026-12-01T12:00:00Z');const D=86400000;const users={t1:{id:U1,email:'ab@gmail.com',confirmed:true},t2:{id:U2,email:'b@x',confirmed:true},t3:{id:'55555555-5555-4555-8555-555555555555',email:'a.b+z@googlemail.com',confirmed:true},tu:{id:'44444444-4444-4444-4444-444444444444',email:'u@x',confirmed:false},ts:{id:ST,email:'s@x',confirmed:true}};
const DB={hweb_sites:[],hweb_versions:[],hweb_quotas:[{tier:'gratuit',max_sites:3,max_published:1,max_publishes_month:5,max_versions:5,custom_domain:false,remove_badge:false,collaboration:false}],hweb_plan_map:[{hn_plan:'gratuit',tier:'gratuit'},{hn_plan:'essentiel',tier:'personnel'}],hweb_user_limits:[],hweb_publish_log:[],hweb_trial:[],hweb_settings:[]};
let ids=0,vid=0;const plans={};
const rest=async(method,path,body,hdr)=>{const [t,qs]=path.split('?');const q=new URLSearchParams(qs||'');const tab=DB[t];if(!tab)throw new Error('no table '+t);
 const match=r=>{for(const [k,v] of q){if(['select','order','limit','on_conflict'].includes(k))continue;const m=/^(eq|gte)\.(.*)$/.exec(v);if(!m)throw new Error('filter '+v);if(m[1]==='eq'&&String(r[k])!==m[2])return false;if(m[1]==='gte'&&!(String(r[k])>=m[2]))return false}return true};
 if(method==='GET'){let r=tab.filter(match);const o=q.get('order');if(o){const[f,d]=o.split('.');r=r.slice().sort((a,b)=>(a[f]>b[f]?1:-1)*(d==='desc'?-1:1))}if(q.get('limit'))r=r.slice(0,+q.get('limit'));return JSON.parse(JSON.stringify(r))}
 if(method==='POST'){if(q.get('on_conflict')){const k=q.get('on_conflict');const i=tab.findIndex(r=>r[k]===body[k]);if(i>=0)Object.assign(tab[i],body);else tab.push(Object.assign({},body));return null}
  const row=Object.assign({},body);if(t==='hweb_sites'){row.id='aaaaaaaa-0000-4000-8000-'+String(++ids).padStart(12,'0');row.created_at=new Date().toISOString();row.status=row.status||'draft';row.frozen=false;row.rev=1;if(row.slug&&tab.some(r=>r.slug===row.slug))throw Object.assign(new Error('rest 409'),{})}if(t==='hweb_versions')row.id=++vid;tab.push(row);return[JSON.parse(JSON.stringify(row))]}
 if(method==='PATCH'){const hit=tab.filter(match);hit.forEach(r=>{if(body.slug&&tab.some(o=>o.slug===body.slug&&o!==r))throw new Error('rest 409');Object.assign(r,body)});return hdr&&/representation/.test(hdr.Prefer||'')?JSON.parse(JSON.stringify(hit)):null}
 if(method==='DELETE'){const keep=tab.filter(r=>!match(r));if(t==='hweb_sites'){DB.hweb_versions=DB.hweb_versions.filter(v=>tab.filter(match).every(s=>s.id!==v.site_id))}DB[t]=keep;return null}};
const kvStore={};const kv={put:async(k,v)=>{kvStore[k]=v},del:async k=>{delete kvStore[k]}};
const logs=[],alerts=[];
const deps={now:()=>NOW,rest,kv,userFromToken:async t=>users[t.replace(/aal.*/,'')]||null,logEvent:async r=>{logs.push(r.kind);DB.hweb_publish_log.push(Object.assign({created_at:new Date().toISOString()},r))},notifyOwner:async(u,k)=>alerts.push(u+':'+k),
 planOf:async uid=>plans[uid]||'gratuit',staffRole:async u=>u.id===ST?'admin':null,aalOf:t=>/aal2/.test(t)?'aal2':'aal1',hasVerifiedFactor:async()=>true};
const call=async(tok,body)=>{try{const r=await M.handle({httpMethod:'POST',headers:{authorization:'Bearer '+tok},body:JSON.stringify(body)},deps);return{s:r.statusCode,j:JSON.parse(r.body)}}catch(e){if(e.status)return{s:e.status,j:Object.assign({error:e.message},e.extra)};throw e}};
const rv=id=>DB.hweb_sites.find(s=>s.id===id).rev;

const mails=[];const sweep=()=>C.sweep({rest,kv,now:()=>NOW,logEvent:deps.logEvent,planOf:deps.planOf,emailOf:async u=>u+'@x',send:async(to,m)=>{mails.push(m.subject);return true}});
const HTML=t=>'<!doctype html><html><body><h1>'+t+'</h1></body></html>';
const kvj=k=>kvStore[k]?JSON.parse(kvStore[k]):null;
(async()=>{
 let r=await call('t1',{action:'overview'});assert.equal(r.j.trial.phase,'not_started');assert.equal(DB.hweb_trial.length,0,'pas de démarrage avant la 1re création');
 r=await call('t1',{action:'create',label:'S1',html:HTML('un')});assert.equal(r.s,200);const A=r.j.site.id;assert.equal(DB.hweb_trial.length,1,'essai démarré à la 1re création');
 r=await call('t1',{action:'overview'});assert.equal(r.j.trial.phase,'active');assert.equal(r.j.trial.daysLeft,30);
 r=await call('t1',{action:'publish',id:A,slug:'essai-un',confirmed:true,rev:r.j.sites[0].rev});assert.equal(r.s,200);
 const graceEnd=NOW+37*D;assert.equal(kvj('site:essai-un').x,graceEnd,'coupure inscrite dans la copie en ligne');
 // rappels J-14 (jour 16), J-7 (jour 23), J-1 (jour 29), une seule fois chacun
 NOW+=15*D;await sweep();assert.equal(mails.length,0);
 NOW+=1*D;let w=await sweep();assert.equal(w.reminders,1);assert(/14 jours/.test(mails[0]));w=await sweep();assert.equal(w.reminders,0,'pas de doublon');
 NOW+=7*D;await sweep();assert(/7 jours/.test(mails[1]));
 NOW+=6*D;await sweep();assert(/1 jour/.test(mails[2]));assert.equal(mails.length,3);
 // jour 30 : expiration, grâce
 NOW+=1*D+1000;r=await call('t1',{action:'overview'});assert.equal(r.j.trial.phase,'grace');
 r=await call('t1',{action:'create',label:'S2'});assert.equal(r.s,403);assert.equal(r.j.trial,'grace');
 const rev1=r.j&&DB.hweb_sites.find(s=>s.id===A).rev;
 r=await call('t1',{action:'save',id:A,html:HTML('modif en grâce'),rev:rev1});assert.equal(r.s,200,'modification autorisée');
 r=await call('t1',{action:'publish',id:A,confirmed:true,rev:rv(A)});assert.equal(r.s,403,'nouvelle publication refusée');
 assert(kvj('site:essai-un'),'le site reste en ligne pendant la grâce');
 w=await sweep();assert.equal(w.expiredMails,1);assert(/est terminée/.test(mails[3]));w=await sweep();assert.equal(w.expiredMails,0);
 // jour 37 : dépublication, contenu conservé
 NOW+=7*D;w=await sweep();assert.equal(w.suspended,1);assert(!kvStore['site:essai-un'],'copie en ligne retirée');
 const row=DB.hweb_sites.find(s=>s.id===A);assert.equal(row.status,'unpublished');assert.equal(row.suspended_reason,'trial');assert(DB.hweb_versions.some(v=>v.site_id===A),'versions conservées');assert(/hors ligne/.test(mails[mails.length-1]));
 r=await call('t1',{action:'get',id:A});assert.equal(r.s,200,'téléchargement / consultation possibles');
 r=await call('t1',{action:'overview'});assert.equal(r.j.trial.phase,'expired');
 // abonnement : remise en ligne automatique, sans coupure
 plans[U1]='essentiel';r=await call('t1',{action:'overview'});assert.equal(r.j.quota.tier,'personnel');
 assert.equal(DB.hweb_sites.find(s=>s.id===A).status,'published');assert(kvj('site:essai-un')&&!kvj('site:essai-un').x,'plus de date de coupure');assert.equal(kvj('site:essai-un').b,0,'sans mention (formule payante)');
 r=await call('t1',{action:'create',label:'S2'});assert.equal(r.s,200,'création possible avec abonnement');
 // retour à la formule gratuite : à nouveau coupé
 plans[U1]='gratuit';NOW+=1*D;w=await sweep();assert(w.suspended>=1);assert(!kvStore['site:essai-un']);
 // prolongation exceptionnelle par l'administration
 r=await call('t1',{action:'trialExtend',userId:U1,days:10});assert.equal(r.s,403);r=await call('ts',{action:'trialExtend',userId:U1,days:10});assert.equal(r.s,403,'sans aal2');
 r=await call('tsaal2',{action:'trialExtend',userId:U1,days:0});assert.equal(r.s,400);
 r=await call('tsaal2',{action:'trialExtend',userId:U1,days:10});assert.equal(r.s,200);assert(r.j.reactivated>=1);assert(kvj('site:essai-un').x>NOW,'remis en ligne avec nouvelle coupure');
 r=await call('t1',{action:'overview'});assert.equal(r.j.trial.phase,'active');
 // propriétaire et formules payantes : jamais concernés
 const U2n='66666666-6666-4666-8666-666666666666';users.t4={id:U2n,email:'owner@x',confirmed:true};plans[U2n]='proprietaire';
 r=await call('t4',{action:'create',label:'P'});assert.equal(r.s,200);const P=r.j.site.id;assert(!DB.hweb_trial.some(t=>t.user_id===U2n),'aucun essai pour le propriétaire');
 r=await call('t4',{action:'publish',id:P,slug:'proprio-site',confirmed:true,rev:rv(P)});assert.equal(r.s,200);assert(!kvj('site:proprio-site').x);
 NOW+=400*D;await sweep();assert(kvj('site:proprio-site'),'propriétaire jamais dépublié');r=await call('t4',{action:'create',label:'P2'});assert.equal(r.s,200);
 // anti-renouvellement : même courriel normalisé (ab@gmail.com ≈ a.b+z@googlemail.com)
 r=await call('t3',{action:'create',label:'Neuf'});assert.equal(r.s,403,'l\'essai ne repart pas à zéro avec un second compte');assert.equal(r.j.trial,'expired'===r.j.trial?'expired':r.j.trial);
 // réglages et tableau de bord (administration seulement)
 r=await call('t1',{action:'trialSettingsSet',key:'trial_days',value:14});assert.equal(r.s,403);
 r=await call('tsaal2',{action:'trialSettingsSet',key:'trial_days',value:0});assert.equal(r.s,400);r=await call('tsaal2',{action:'trialSettingsSet',key:'bidon',value:1});assert.equal(r.s,400);
 r=await call('tsaal2',{action:'trialSettingsSet',key:'trial_days',value:14});assert.equal(r.s,200);assert.equal(r.j.settings.trial_days,14);
 r=await call('tsaal2',{action:'trialSettingsSet',key:'trial_enabled',value:false});assert.equal(r.s,200);
 r=await call('t3',{action:'create',label:'Sans essai'});assert.equal(r.s,200,'essai désactivé : plus de limite de durée');
 await call('tsaal2',{action:'trialSettingsSet',key:'trial_enabled',value:true});await call('tsaal2',{action:'trialSettingsSet',key:'trial_days',value:30});
 r=await call('tsaal2',{action:'trialList'});assert.equal(r.s,200);assert(r.j.total>=1);assert(r.j.rows.every(x=>x.userId));
 assert(DB.hweb_publish_log.some(l=>l.kind==='settings'));assert(DB.hweb_publish_log.some(l=>l.kind==='trial_extend'));assert(DB.hweb_publish_log.some(l=>l.kind==='trial_suspend'));
 // règles pures
 const s0=T.readSettings([{key:'trial_days',value:999999},{key:'reminder_days',value:[30,7,1]}]);assert.equal(s0.trial_days,365);assert.deepEqual(s0.reminder_days,[30,7,1]);
 console.log('Essai gratuit OK');
})().catch(e=>{console.error(e);process.exit(1)});
