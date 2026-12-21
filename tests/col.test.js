const assert=require('assert');process.env.SUPABASE_SECRET_KEY='x';process.env.HWEB_MAX_STORAGE_MB='1';
const M=require('/tmp/out/netlify/functions/hweb-sites.js');const C=require('/tmp/out/netlify/functions/hweb-trial-cron.js');const T=require('/tmp/out/netlify/functions/hweb-trial.js');
const U1='11111111-1111-1111-1111-111111111111',U2='22222222-2222-2222-2222-222222222222',ST='33333333-3333-3333-3333-333333333333';
let NOW=Date.parse('2026-12-01T12:00:00Z');const D=86400000;const users={t1:{id:U1,email:'ab@gmail.com',confirmed:true},t2:{id:U2,email:'b@x',confirmed:true},t3:{id:'55555555-5555-4555-8555-555555555555',email:'a.b+z@googlemail.com',confirmed:true},tu:{id:'44444444-4444-4444-4444-444444444444',email:'u@x',confirmed:false},ts:{id:ST,email:'s@x',confirmed:true}};
const DB={hweb_sites:[],hweb_versions:[],hweb_quotas:[{tier:'gratuit',max_sites:3,max_published:1,max_publishes_month:5,max_versions:5,custom_domain:false,remove_badge:false,collaboration:false}],hweb_plan_map:[{hn_plan:'gratuit',tier:'gratuit'},{hn_plan:'essentiel',tier:'personnel'}],hweb_user_limits:[],hweb_publish_log:[],hweb_trial:[],hweb_settings:[],hweb_site_members:[],hweb_site_invites:[],hweb_domains:[]};
let ids=0,vid=0;const plans={};
const rest=async(method,path,body,hdr)=>{const [t,qs]=path.split('?');const q=new URLSearchParams(qs||'');const tab=DB[t];if(!tab)throw new Error('no table '+t);
 const match=r=>{for(const [k,v] of q){if(['select','order','limit','on_conflict'].includes(k))continue;if(v==='is.null'){if(r[k]!==null&&r[k]!==undefined)return false;continue}const m=/^(eq|gte|lt)\.(.*)$/.exec(v);if(!m)throw new Error('filter '+v);if(m[1]==='eq'&&String(r[k])!==m[2])return false;if(m[1]==='gte'&&!(String(r[k])>=m[2]))return false;if(m[1]==='lt'&&!(String(r[k])<m[2]))return false}return true};
 if(method==='GET'){let r=tab.filter(match);const o=q.get('order');if(o){const[f,d]=o.split('.');r=r.slice().sort((a,b)=>(a[f]>b[f]?1:-1)*(d==='desc'?-1:1))}if(q.get('limit'))r=r.slice(0,+q.get('limit'));return JSON.parse(JSON.stringify(r))}
 if(method==='POST'){if(q.get('on_conflict')){const k=q.get('on_conflict');const i=tab.findIndex(r=>r[k]===body[k]);if(i>=0)Object.assign(tab[i],body);else tab.push(Object.assign({},body));return null}
  const row=Object.assign({},body);if(t==='hweb_sites'){row.id='aaaaaaaa-0000-4000-8000-'+String(++ids).padStart(12,'0');row.created_at=new Date().toISOString();row.status=row.status||'draft';row.frozen=false;row.rev=1;if(row.slug&&tab.some(r=>r.slug===row.slug))throw Object.assign(new Error('rest 409'),{})}if(t==='hweb_versions')row.id=++vid;if(t==='hweb_domains'||t==='hweb_site_invites'){row.id='bbbbbbbb-0000-4000-8000-'+String(++ids).padStart(12,'0');row.created_at=new Date().toISOString();if(t==='hweb_domains'&&tab.some(x=>x.hostname===row.hostname))throw new Error('rest 409')}tab.push(row);return[JSON.parse(JSON.stringify(row))]}
 if(method==='PATCH'){const hit=tab.filter(match);hit.forEach(r=>{if(body.slug&&tab.some(o=>o.slug===body.slug&&o!==r))throw new Error('rest 409');Object.assign(r,body)});return hdr&&/representation/.test(hdr.Prefer||'')?JSON.parse(JSON.stringify(hit)):null}
 if(method==='DELETE'){const keep=tab.filter(r=>!match(r));if(t==='hweb_sites'){DB.hweb_versions=DB.hweb_versions.filter(v=>tab.filter(match).every(s=>s.id!==v.site_id))}DB[t]=keep;return null}};
const kvStore={};const kv={put:async(k,v)=>{kvStore[k]=v},del:async k=>{delete kvStore[k]}};
const logs=[],alerts=[];
const deps={now:()=>NOW,rest,kv,userFromToken:async t=>users[t.replace(/aal.*/,'')]||null,logEvent:async r=>{logs.push(r.kind);DB.hweb_publish_log.push(Object.assign({created_at:new Date().toISOString()},r))},notifyOwner:async(u,k)=>alerts.push(u+':'+k),
 planOf:async uid=>plans[uid]||'gratuit',staffRole:async u=>u.id===ST?'admin':null,aalOf:t=>/aal2/.test(t)?'aal2':'aal1',hasVerifiedFactor:async()=>true};
const call=async(tok,body)=>{try{const r=await M.handle({httpMethod:'POST',headers:{authorization:'Bearer '+tok},body:JSON.stringify(body)},deps);return{s:r.statusCode,j:JSON.parse(r.body)}}catch(e){if(e.status)return{s:e.status,j:Object.assign({error:e.message},e.extra)};throw e}};
const rv=id=>DB.hweb_sites.find(s=>s.id===id).rev;


const U3='77777777-7777-4777-8777-777777777777',U5='88888888-8888-4888-8888-888888888888';
users.t5={id:U3,email:'collab@x.ca',confirmed:true};users.t6={id:U5,email:'autre@x.ca',confirmed:true};
const mailsOut=[];deps.sendMail=async(to,m)=>{mailsOut.push({to,text:m.text});return true};
const cfCalls=[];let cfState='pending';const cfSites={};
deps.domains={create:async h=>{cfCalls.push('create:'+h);const id='cf-'+h.replace(/\W/g,'')+'-0000';cfSites[id]=h;return{cf_id:id,status:'pending',ssl_status:'pending_validation',records:[{type:'CNAME',name:h,value:'domains.helpnaud.ai'},{type:'TXT',name:'_cf-custom-hostname.'+h,value:'abc'}],error:null}},get:async(id,h)=>{cfCalls.push('get:'+h);return{cf_id:id,status:cfState,ssl_status:cfState==='active'?'active':'pending_validation',records:[{type:'CNAME',name:h,value:'domains.helpnaud.ai'}],error:null}},del:async id=>{cfCalls.push('del:'+id);delete cfSites[id]}};
const HTML=t=>'<!doctype html><html><body><h1>'+t+'</h1></body></html>';
const kvj=k=>kvStore[k]?JSON.parse(kvStore[k]):null;
(async()=>{
 // propriétaire en formule professionnelle (collaboration + domaines)
 plans[U1]='professionnel';DB.hweb_quotas=DB.hweb_quotas.filter(q=>q.tier!=='professionnel');DB.hweb_quotas.push({tier:'professionnel',max_sites:10,max_published:10,max_publishes_month:100,max_versions:50,custom_domain:true,remove_badge:true,collaboration:true,max_domains:2,max_collaborators:2});
 let r=await call('t1',{action:'create',label:'Boutique',html:HTML('v1')});assert.equal(r.s,200);const A=r.j.site.id;
 r=await call('t1',{action:'publish',id:A,slug:'boutique-pro',confirmed:true,rev:rv(A)});assert.equal(r.s,200);
 // --- collaboration ---
 r=await call('t2',{action:'memberInvite',id:A,email:'collab@x.ca',role:'editor'});assert.equal(r.s,404,'un étranger ne peut pas inviter');
 r=await call('t1',{action:'memberInvite',id:A,email:'collab@x.ca',role:'admin'});assert.equal(r.s,400);
 r=await call('t1',{action:'memberInvite',id:A,email:'pas-un-courriel',role:'editor'});assert.equal(r.s,400);
 r=await call('t1',{action:'memberInvite',id:A,email:'ab@gmail.com',role:'editor'});assert.equal(r.s,400,'pas soi-même');
 r=await call('t1',{action:'memberInvite',id:A,email:'collab@x.ca',role:'editor'});assert.equal(r.s,200);assert.equal(r.j.emailed,true);assert(!r.j.link,'pas de lien exposé si le courriel est parti');
 const token=/#hweb-join=([A-Za-z0-9_-]+)/.exec(mailsOut[0].text)[1];assert.equal(mailsOut[0].to,'collab@x.ca');
 assert(!JSON.stringify(DB.hweb_site_invites).includes(token),'le jeton n\'est jamais stocké en clair');
 // avant l'acceptation : aucun accès
 r=await call('t5',{action:'get',id:A});assert.equal(r.s,404);r=await call('t5',{action:'overview'});assert.equal(r.j.shared.length,0);
 // mauvais compte / mauvais jeton
 r=await call('t6',{action:'joinInvite',token});assert.equal(r.s,403,'invitation liée au courriel');assert(!/collab@/.test(JSON.stringify(r.j)),'ne révèle pas le courriel invité');
 r=await call('t5',{action:'joinInvite',token:'x'.repeat(30)});assert.equal(r.s,400);
 users.t5.confirmed=false;r=await call('t5',{action:'joinInvite',token});assert.equal(r.s,403,'courriel non confirmé');users.t5.confirmed=true;
 r=await call('t5',{action:'joinInvite',token});assert.equal(r.s,200);assert.equal(r.j.role,'editor');
 r=await call('t5',{action:'joinInvite',token});assert.equal(r.s,400,'jeton à usage unique');
 // rôle éditeur : lire, modifier, restaurer ; pas publier / renommer / supprimer / inviter / domaines / geler
 r=await call('t5',{action:'overview'});assert.equal(r.j.shared.length,1);assert.equal(r.j.shared[0].role,'editor');assert.equal(r.j.sites.length,0);
 r=await call('t5',{action:'get',id:A});assert.equal(r.s,200);assert.equal(r.j.role,'editor');
 r=await call('t5',{action:'save',id:A,html:HTML('par éditeur'),rev:rv(A)});assert.equal(r.s,200);
 assert(DB.hweb_versions.some(v=>/par éditeur/.test(v.html)&&v.user_id===U1&&v.author_id===U3),'version au nom du propriétaire, auteur conservé');
 for(const a of [{action:'publish',confirmed:true,rev:rv(A)},{action:'unpublish',confirmed:true},{action:'rename',label:'x'},{action:'delete',confirmed:true},{action:'freeze',confirmed:true},{action:'memberList'},{action:'memberInvite',email:'z@x.ca',role:'viewer'},{action:'domainList'},{action:'domainAdd',hostname:'www.exemple.ca',confirmed:true},{action:'deleteVersion',versionId:1},{action:'memberRemove',userId:U3},{action:'restore',versionId:DB.hweb_versions.find(v=>v.site_id===A).id,rev:rv(A),publish:true}]){r=await call('t5',Object.assign({id:A},a));assert.equal(r.s,a.action==='restore'?403:404,'éditeur refusé : '+a.action)}
 r=await call('t5',{action:'restore',id:A,versionId:DB.hweb_versions.find(v=>v.site_id===A).id,rev:rv(A)});assert.equal(r.s,200,'restauration permise à l\'éditeur');
 // isolation : un 3e compte ne voit rien
 for(const a of ['get','save','memberList']){r=await call('t6',{action:a,id:A,html:HTML('x'),rev:1});assert.equal(r.s,404)}
 // promotion, publication par un « publicateur »
 r=await call('t1',{action:'memberRole',id:A,userId:U3,role:'publisher'});assert.equal(r.s,200);
 r=await call('t5',{action:'publish',id:A,confirmed:true,rev:rv(A)});assert.equal(r.s,200,'publicateur publie');assert(/par éditeur|v1/.test(kvj('site:boutique-pro').h));
 r=await call('t5',{action:'unpublish',id:A,confirmed:true});assert.equal(r.s,200);r=await call('t5',{action:'publish',id:A,confirmed:true,rev:rv(A)});assert.equal(r.s,200);
 // lecteur : lecture seule
 r=await call('t1',{action:'memberRole',id:A,userId:U3,role:'viewer'});r=await call('t5',{action:'get',id:A});assert.equal(r.s,200);r=await call('t5',{action:'save',id:A,html:HTML('x'),rev:rv(A)});assert.equal(r.s,404);
 // quota de collaborateurs (2 max) et liste
 r=await call('t1',{action:'memberInvite',id:A,email:'b@x.ca',role:'viewer'});assert.equal(r.s,200);r=await call('t1',{action:'memberInvite',id:A,email:'c@x.ca',role:'viewer'});assert.equal(r.s,403,'quota collaborateurs');assert.equal(r.j.quota,'collab');
 r=await call('t1',{action:'memberList',id:A});assert.equal(r.j.members.length,1);assert.equal(r.j.invites.length,1);assert(!/memberList[\s\S]{0,900}token_hash/.test(require('fs').readFileSync('/tmp/out/netlify/functions/hweb-sites.js','utf8').split("action === 'memberInvite'")[0].split("action === 'memberList'")[1]),'select sans token_hash');
 const invId=r.j.invites[0].id;r=await call('t1',{action:'inviteRevoke',id:A,inviteId:invId});assert.equal(r.s,200);
 // révocation : accès immédiatement coupé
 r=await call('t1',{action:'memberRemove',id:A,userId:U3});assert.equal(r.s,200);r=await call('t5',{action:'get',id:A});assert.equal(r.s,404);r=await call('t5',{action:'overview'});assert.equal(r.j.shared.length,0);
 // invitation expirée
 await call('t1',{action:'memberInvite',id:A,email:'collab@x.ca',role:'editor'});const tk2=/#hweb-join=([A-Za-z0-9_-]+)/.exec(mailsOut[mailsOut.length-1].text)[1];NOW+=8*D;r=await call('t5',{action:'joinInvite',token:tk2});assert.equal(r.s,400,'invitation expirée');NOW-=8*D;
 // sans collaboration dans la formule
 plans[U1]='gratuit';r=await call('t1',{action:'memberInvite',id:A,email:'z@x.ca',role:'viewer'});assert.equal(r.s,403);plans[U1]='professionnel';
 // --- domaines ---
 r=await call('t2',{action:'domainAdd',id:A,hostname:'www.boutiquemarie.com',confirmed:true});assert.equal(r.s,404);
 r=await call('t1',{action:'domainAdd',id:A,hostname:'www.boutiquemarie.com'});assert.equal(r.s,400,'confirmation');
 for(const bad of ['https://x.com/a','helpnaud-shop.com','a.helpnaud.ai','x.pages.dev','1.2.3.4','*.x.com']){r=await call('t1',{action:'domainAdd',id:A,hostname:bad,confirmed:true});assert.equal(r.s,400,'domaine refusé : '+bad)}
 assert.equal(cfCalls.length,0,'rien envoyé à Cloudflare pour un nom invalide');
 r=await call('t1',{action:'domainAdd',id:A,hostname:'WWW.BoutiqueMarie.com',confirmed:true});assert.equal(r.s,200);assert.equal(r.j.domain.hostname,'www.boutiquemarie.com');assert.equal(r.j.domain.status,'pending');assert(r.j.domain.records.some(x=>x.type==='CNAME'&&x.value==='domains.helpnaud.ai'));const DID=r.j.domain.id;
 assert(!kvStore['host:www.boutiquemarie.com'],'pas de branchement avant validation');
 // même domaine par un autre compte
 r=await call('t2',{action:'create',label:'B'});const B=r.j.site.id;plans[U2]='professionnel';
 r=await call('t2',{action:'publish',id:B,slug:'autre-site-pro',confirmed:true,rev:rv(B)});assert.equal(r.s,200);
 r=await call('t2',{action:'domainAdd',id:B,hostname:'www.boutiquemarie.com',confirmed:true});assert.equal(r.s,409,'un domaine = un seul compte');
 // vérification : toujours en attente, puis active
 r=await call('t1',{action:'domainCheck',id:A,domainId:DID});assert.equal(r.j.domain.status,'pending');assert(!kvStore['host:www.boutiquemarie.com']);
 cfState='active';r=await call('t1',{action:'domainCheck',id:A,domainId:DID});assert.equal(r.j.domain.status,'active');assert.equal(kvStore['host:www.boutiquemarie.com'],'boutique-pro','domaine branché sur le bon site');
 r=await call('t2',{action:'domainCheck',id:B,domainId:DID});assert.equal(r.s,404,'domaine d\'un autre compte inaccessible');
 r=await call('t2',{action:'domainRemove',id:A,domainId:DID,confirmed:true});assert.equal(r.s,404);
 // quota de domaines (2)
 r=await call('t1',{action:'domainAdd',id:A,hostname:'boutiquemarie.ca',confirmed:true});assert.equal(r.s,200);r=await call('t1',{action:'domainAdd',id:A,hostname:'boutique-marie.net',confirmed:true});assert.equal(r.s,403);assert.equal(r.j.quota,'domains');
 // tâche planifiée : active automatiquement les domaines en attente
 const {sweep}=require('/tmp/out/netlify/functions/hweb-domains-cron.js');cfState='active';
 let w=await sweep({rest,kv,now:()=>NOW,domains:deps.domains,logEvent:deps.logEvent});assert(w.activated>=1,'tâche planifiée : activation');assert.equal(kvStore['host:boutiquemarie.ca'],'boutique-pro');
 // formule sans domaine
 plans[U1]='gratuit';r=await call('t1',{action:'domainAdd',id:A,hostname:'x-autre.ca',confirmed:true});assert.equal(r.s,403);plans[U1]='professionnel';
 // retrait : Cloudflare + KV
 r=await call('t1',{action:'domainRemove',id:A,domainId:DID,confirmed:true});assert.equal(r.s,200);assert(!kvStore['host:www.boutiquemarie.com']);assert(cfCalls.some(c=>c.startsWith('del:')));
 // suppression du site : retire aussi les domaines restants
 r=await call('t1',{action:'delete',id:A,confirmed:true});assert.equal(r.s,200);assert(!kvStore['host:boutiquemarie.ca']&&!kvStore['site:boutique-pro']);/* suppression en cascade des lignes : assurée par les clés étrangères SQL (on delete cascade), non simulée ici */
 // administration : nouveaux plafonds modifiables
 r=await call('tsaal2',{action:'quotasSet',tier:'professionnel',limits:{max_sites:10,max_published:10,max_publishes_month:100,max_versions:50,max_domains:7,max_collaborators:9,custom_domain:true,remove_badge:true,collaboration:true}});assert.equal(r.s,200);assert.equal(DB.hweb_quotas.find(q=>q.tier==='professionnel').max_domains,7);
 r=await call('tsaal2',{action:'quotasSet',tier:'professionnel',limits:{max_sites:10,max_published:10,max_publishes_month:100,max_versions:50}});assert.equal(r.s,200,'ancien écran compatible');
 console.log('Collaboration et domaines OK');
})().catch(e=>{console.error(e);process.exit(1)});
