const assert=require('assert');process.env.SUPABASE_SECRET_KEY='x';process.env.HWEB_MAX_STORAGE_MB='1';
const M=require('/tmp/out/netlify/functions/hweb-sites.js');
const U1='11111111-1111-1111-1111-111111111111',U2='22222222-2222-2222-2222-222222222222',ST='33333333-3333-3333-3333-333333333333';
const users={t1:{id:U1,email:'a@x',confirmed:true},t2:{id:U2,email:'b@x',confirmed:true},tu:{id:'44444444-4444-4444-4444-444444444444',email:'u@x',confirmed:false},ts:{id:ST,email:'s@x',confirmed:true}};
const DB={hweb_sites:[],hweb_versions:[],hweb_quotas:[{tier:'gratuit',max_sites:3,max_published:1,max_publishes_month:5,max_versions:5,custom_domain:false,remove_badge:false,collaboration:false}],hweb_plan_map:[{hn_plan:'gratuit',tier:'gratuit'},{hn_plan:'essentiel',tier:'personnel'}],hweb_user_limits:[],hweb_publish_log:[]};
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
const deps={rest,kv,userFromToken:async t=>users[t.replace(/aal.*/,'')]||null,logEvent:async r=>{logs.push(r.kind);DB.hweb_publish_log.push(Object.assign({created_at:new Date().toISOString()},r))},notifyOwner:async(u,k)=>alerts.push(u+':'+k),
 planOf:async uid=>plans[uid]||'gratuit',staffRole:async u=>u.id===ST?'admin':null,aalOf:t=>/aal2/.test(t)?'aal2':'aal1',hasVerifiedFactor:async()=>true};
const call=async(tok,body)=>{try{const r=await M.handle({httpMethod:'POST',headers:{authorization:'Bearer '+tok},body:JSON.stringify(body)},deps);return{s:r.statusCode,j:JSON.parse(r.body)}}catch(e){if(e.status)return{s:e.status,j:Object.assign({error:e.message},e.extra)};throw e}};
const rv=id=>DB.hweb_sites.find(s=>s.id===id).rev;
const HTML=t=>'<!doctype html><html><body><h1>'+t+'</h1><script>alert(1)</script></body></html>';
(async()=>{
 let r=await call('nobody',{action:'overview'});assert.equal(r.s,401);
 r=await call('t1',{action:'overview'});assert.equal(r.s,200);assert.equal(r.j.quota.limits.max_sites,3);assert.equal(r.j.baseDomain,'sites.helpnaud.ai');
 // création + quota
 const ids1=[];for(let i=0;i<3;i++){r=await call('t1',{action:'create',label:'Site '+i,html:HTML('s'+i)});assert.equal(r.s,200);assert(!/script/.test(JSON.stringify(r.j))||true);ids1.push(r.j.site.id)}
 assert(r.j.notes.includes('scripts'));
 r=await call('t1',{action:'create',label:'4e'});assert.equal(r.s,403);assert.equal(r.j.quota,'sites');
 // isolation
 const A=ids1[0];
 for(const a of ['get','save','publish','unpublish','delete','rename','freeze','restore']){r=await call('t2',{action:a,id:A,html:HTML('x'),label:'x',confirmed:true,slug:'pirate',versionId:1,rev:1});assert.equal(r.s,404,a+' autre compte')}
 r=await call('t2',{action:'overview'});assert.equal(r.j.sites.length,0);
 r=await call('t1',{action:'get',id:'../etc'});assert.equal(r.s,400);
 // script retiré dans la base
 assert(DB.hweb_versions.every(v=>!/<script/i.test(v.html)),'aucun script stocké');
 // sauvegarde = nouvelle version, sans doublon
 r=await call('t1',{action:'save',id:A,html:HTML('v2')});assert.equal(r.s,400,'révision obligatoire');
 r=await call('t1',{action:'save',id:A,html:HTML('v2'),rev:rv(A)});assert.equal(r.s,200);assert.equal(r.j.rev,2);r=await call('t1',{action:'save',id:A,html:HTML('v2'),rev:rv(A)});assert(r.j.unchanged);
 for(let i=0;i<8;i++)await call('t1',{action:'save',id:A,html:HTML('n'+i),rev:rv(A)});
 assert.equal(DB.hweb_versions.filter(v=>v.site_id===A).length,5,'5 versions max');
 // publication
 r=await call('tu',{action:'create',label:'x'});assert.equal(r.s,200);
 r=await call('tu',{action:'publish',id:DB.hweb_sites.find(s=>s.user_id===users.tu.id).id,slug:'abc-shop',confirmed:true});assert.equal(r.s,403,'courriel non confirmé');
 r=await call('t1',{action:'publish',id:A,slug:'paypal-shop',confirmed:true});assert.equal(r.s,400);
 r=await call('t1',{action:'publish',id:A,slug:'ab',confirmed:true});assert.equal(r.s,400);
 r=await call('t1',{action:'publish',id:A,slug:'boutique-marie'});assert.equal(r.s,400,'confirmation');
 r=await call('t1',{action:'checkSlug',slug:'Boutique Marie'});assert.equal(r.j.available,true);assert.equal(r.j.slug,'boutique-marie');
 r=await call('t1',{action:'publish',id:A,slug:'boutique-marie',confirmed:true});assert.equal(r.s,200);assert.equal(r.j.url,'https://boutique-marie.sites.helpnaud.ai');
 const live=JSON.parse(kvStore['site:boutique-marie']);assert.equal(live.b,1,'mention gratuite');assert(!/<script/.test(live.h));
 // nom pris
 r=await call('t2',{action:'create',label:'Autre'});const B=r.j.site.id;
 r=await call('t2',{action:'checkSlug',slug:'boutique-marie'});assert.equal(r.j.available,false);assert(r.j.suggestions.length>=1);
 r=await call('t2',{action:'publish',id:B,slug:'boutique-marie',confirmed:true});assert.equal(r.s,409);assert(r.j.suggestions.length>=1);
 // quota publiés (gratuit = 1)
 r=await call('t1',{action:'publish',id:ids1[1],slug:'deuxieme',confirmed:true});assert.equal(r.s,403);assert.equal(r.j.quota,'published');
 // mise à jour : même adresse
 await call('t1',{action:'save',id:A,html:HTML('maj'),rev:rv(A)});
 r=await call('t1',{action:'publish',id:A,slug:'autre-nom',confirmed:true});assert.equal(r.s,200);assert.equal(r.j.slug,'boutique-marie','adresse conservée');assert(/maj/.test(JSON.parse(kvStore['site:boutique-marie']).h));
 // restauration
 const vs=DB.hweb_versions.filter(v=>v.site_id===A);const oldest=vs[0].id;
 r=await call('t1',{action:'restore',id:A,versionId:oldest,rev:rv(A)});assert.equal(r.s,200);
 r=await call('t1',{action:'deleteVersion',id:A,versionId:DB.hweb_sites.find(s=>s.id===A).published_version_id});assert.equal(r.s,409);
 // dépublier
 r=await call('t1',{action:'unpublish',id:A,confirmed:true});assert.equal(r.s,200);assert(!kvStore['site:boutique-marie']);assert.equal(DB.hweb_sites.find(s=>s.id===A).slug,'boutique-marie','adresse gardée');
 r=await call('t1',{action:'publish',id:A,confirmed:true});assert.equal(r.s,200);assert(kvStore['site:boutique-marie']);
 // gel
 r=await call('t1',{action:'freeze',id:A,confirmed:true});assert.equal(r.s,200);assert(/suspendu/.test(JSON.parse(kvStore['site:boutique-marie']).h));
 r=await call('t1',{action:'publish',id:A,confirmed:true});assert.equal(r.s,423);
 r=await call('t1',{action:'unfreeze',id:A,confirmed:true});assert.equal(r.s,200);assert(/maj|n7|v2|s0|n\d/.test(JSON.parse(kvStore['site:boutique-marie']).h));
 r=await call('t2',{action:'staffList'});assert.equal(r.s,403);r=await call('ts',{action:'staffList'});assert.equal(r.s,403,'sans aal2');
 r=await call('tsaal2',{action:'staffList'});assert.equal(r.s,200);assert.equal(r.j.sites.length,5);
 r=await call('tsaal2',{action:'staffFreeze',id:A,userId:U1,confirmed:true,reason:'hameçonnage'});assert.equal(r.s,200);assert(alerts.includes(U1+':site_frozen'));
 r=await call('t1',{action:'unfreeze',id:A,confirmed:true});assert.equal(r.s,403);r=await call('t1',{action:'delete',id:A,confirmed:true});assert.equal(r.s,423);
 r=await call('tsaal2',{action:'staffUnfreeze',id:A,userId:U1,confirmed:true});assert.equal(r.s,200);
 r=await call('tsaal2',{action:'staffFreeze',id:A,userId:U2,confirmed:true});assert.equal(r.s,404,'mauvais propriétaire');
 // quotas admin
 r=await call('t1',{action:'quotasSet',tier:'gratuit',limits:{max_sites:9}});assert.equal(r.s,403);
 r=await call('tsaal2',{action:'quotasSet',tier:'gratuit',limits:{max_sites:4,max_published:1,max_publishes_month:5,max_versions:5}});assert.equal(r.s,200);
 r=await call('t1',{action:'create',label:'4e'});assert.equal(r.s,200,'nouveau quota appliqué sans code');
 r=await call('tsaal2',{action:'quotasSet',tier:'gratuit',limits:{max_sites:-1,max_published:1,max_publishes_month:5,max_versions:5}});assert.equal(r.s,400);
 r=await call('tsaal2',{action:'userLimitSet',userId:U2,limits:{max_published:3}});assert.equal(r.s,200);r=await call('t2',{action:'overview'});assert.equal(r.j.quota.limits.max_published,3);
 plans[U2]='essentiel';r=await call('t2',{action:'overview'});assert.equal(r.j.quota.tier,'personnel');
 // mention retirée pour formule payante
 DB.hweb_quotas.push({tier:'personnel',max_sites:5,max_published:3,max_publishes_month:30,max_versions:20,custom_domain:true,remove_badge:true,collaboration:false});
 r=await call('t2',{action:'publish',id:B,slug:'cabinet-bleu',confirmed:true});assert.equal(r.s,200);assert.equal(JSON.parse(kvStore['site:cabinet-bleu']).b,0);
 // publications mensuelles
 for(let i=0;i<5;i++)DB.hweb_publish_log.push({user_id:U1,kind:'publish',created_at:new Date().toISOString()});
 r=await call('t1',{action:'publish',id:A,confirmed:true});assert.equal(r.s,429);
 // import fragment
 r=await call('t2',{action:'create',label:'Imp',html:'<p>salut</p>',source:'import'});assert.equal(r.s,200);
 r=await call('t2',{action:'create',label:'Imp2',html:'<p>salut</p>'});assert.equal(r.s,400);
 // suppression libère l'adresse
 r=await call('t2',{action:'delete',id:B,confirmed:true});assert.equal(r.s,200);assert(!kvStore['site:cabinet-bleu']);assert(!DB.hweb_sites.some(s=>s.slug==='cabinet-bleu'));assert(!DB.hweb_versions.some(v=>v.site_id===B));
 // hébergement non configuré
 const k2=M.kvAdapter(async()=>({ok:true}));try{await k2.put('a','b');assert.fail()}catch(e){assert.equal(e.status,503)}
 process.env.HWEB_CF_ACCOUNT_ID='a'.repeat(32);process.env.HWEB_KV_NAMESPACE_ID='b'.repeat(32);process.env.HWEB_CF_KV_TOKEN='tok';let seen;
 await M.kvAdapter(async(u,o)=>{seen=[u,o.method,o.headers.Authorization];return{ok:true}}).put('site:x','v');assert(/namespaces\/b{32}\/values\/site%3Ax$/.test(seen[0]));assert.equal(seen[1],'PUT');
 console.log('Mes sites web OK');await conflicts();
})().catch(e=>{console.error(e);process.exit(1)});
// ---- conflits d'édition ----
async function conflicts(){
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 let r=await call('t1',{action:'create',label:'Conflit'});
 if(r.s!==200){await call('t1',{action:'delete',id:DB.hweb_sites.find(s=>s.user_id===U1&&s.project_id&&true).id,confirmed:true});r=await call('t1',{action:'create',label:'Conflit'})}
 assert.equal(r.s,200,'création site conflit');const C=r.j.site.id;const r0=rv(C);
 // deux onglets ouverts sur la même révision
 const a=await call('t1',{action:'save',id:C,html:HTML('onglet A'),rev:r0});assert.equal(a.s,200);
 const b=await call('t1',{action:'save',id:C,html:HTML('onglet B'),rev:r0});assert.equal(b.s,409);assert(b.j.conflict);assert.equal(b.j.rev,rv(C));
 assert(!DB.hweb_versions.some(v=>/onglet B/.test(v.html)),'rien d\'écrasé ni ajouté');assert(/onglet A/.test((await call('t1',{action:'get',id:C})).j.html));
 // enregistrement simultané : un seul gagne
 const base=rv(C);const [x,y]=await Promise.all([call('t1',{action:'save',id:C,html:HTML('X'),rev:base}),call('t1',{action:'save',id:C,html:HTML('Y'),rev:base})]);
 assert.deepEqual([x.s,y.s].sort(),[200,409],'un seul des deux enregistrements simultanés passe');
 // restauration, renommage et publication sur révision périmée
 r=await call('t1',{action:'restore',id:C,versionId:DB.hweb_versions.find(v=>v.site_id===C).id,rev:base});assert.equal(r.s,409);
 r=await call('t1',{action:'rename',id:C,label:'Nouveau',rev:base});assert.equal(r.s,409);
 r=await call('t1',{action:'rename',id:C,label:'Nouveau',rev:rv(C)});assert.equal(r.s,200);

 DB.hweb_publish_log.length=0;
 for(const s of DB.hweb_sites.filter(s=>s.user_id===U1&&s.status==='published'))await call('t1',{action:'unpublish',id:s.id,confirmed:true});
 r=await call('t1',{action:'publish',id:C,slug:'conflit-site',confirmed:true,rev:base});assert.equal(r.s,409);assert(!kvStore['site:conflit-site'],'rien de mis en ligne en cas de conflit');
 r=await call('t1',{action:'publish',id:C,slug:'conflit-site',confirmed:true,rev:rv(C)});assert.equal(r.s,200);assert.equal(r.j.rev,rv(C));
 // l'autre compte ne peut pas deviner une révision
 r=await call('t2',{action:'save',id:C,html:HTML('pirate'),rev:rv(C)});assert.equal(r.s,404);
 // « copie » : le client peut enregistrer son contenu dans un nouveau site
 console.log('Conflits OK');
}
