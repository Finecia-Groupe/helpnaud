const assert=require('assert');process.env.SUPABASE_SECRET_KEY='x';process.env.HWEB_MAX_STORAGE_MB='1';
const M=require('/tmp/out/netlify/functions/hweb-sites.js');const C=require('/tmp/out/netlify/functions/hweb-trial-cron.js');const T=require('/tmp/out/netlify/functions/hweb-trial.js');
const U1='11111111-1111-1111-1111-111111111111',U2='22222222-2222-2222-2222-222222222222',ST='33333333-3333-3333-3333-333333333333';
let NOW=Date.parse('2026-12-01T12:00:00Z');const D=86400000;const users={t1:{id:U1,email:'ab@gmail.com',confirmed:true},t2:{id:U2,email:'b@x',confirmed:true},t3:{id:'55555555-5555-4555-8555-555555555555',email:'a.b+z@googlemail.com',confirmed:true},tu:{id:'44444444-4444-4444-4444-444444444444',email:'u@x',confirmed:false},ts:{id:ST,email:'s@x',confirmed:true}};
const DB={hweb_sites:[],hweb_versions:[],hweb_quotas:[{tier:'gratuit',max_sites:3,max_published:1,max_publishes_month:5,max_versions:5,custom_domain:false,remove_badge:false,collaboration:false}],hweb_plan_map:[{hn_plan:'gratuit',tier:'gratuit'},{hn_plan:'essentiel',tier:'personnel'}],hweb_user_limits:[],hweb_publish_log:[],hweb_trial:[],hweb_settings:[],hweb_site_members:[],hweb_site_invites:[],hweb_domains:[],stripe_customers:[],hweb_billing_cfg:[],hweb_domain_billing:[],hweb_billing_locks:[]};
let ids=0,vid=0;const plans={};
const rest=async(method,path,body,hdr)=>{const [t,qs]=path.split('?');const q=new URLSearchParams(qs||'');const tab=DB[t];if(!tab)throw new Error('no table '+t);
 const match=r=>{for(const [k,v] of q){if(['select','order','limit','on_conflict'].includes(k))continue;if(v==='is.null'){if(r[k]!==null&&r[k]!==undefined)return false;continue}const mi=/^in\.\((.*)\)$/.exec(v);if(mi){if(!mi[1].split(',').includes(String(r[k])))return false;continue}const m=/^(eq|gte|lt|gt)\.(.*)$/.exec(v);if(!m)throw new Error('filter '+v);if(m[1]==='gt'&&!(Number(r[k])>Number(m[2])))return false;if(m[1]==='eq'&&String(r[k])!==m[2])return false;if(m[1]==='gte'&&!(String(r[k])>=m[2]))return false;if(m[1]==='lt'&&!(String(r[k])<m[2]))return false}return true};
 if(method==='GET'){let r=tab.filter(match);const o=q.get('order');if(o){const[f,d]=o.split('.');r=r.slice().sort((a,b)=>(a[f]>b[f]?1:-1)*(d==='desc'?-1:1))}if(q.get('limit'))r=r.slice(0,+q.get('limit'));return JSON.parse(JSON.stringify(r))}
 if(method==='POST'){if(q.get('on_conflict')){const ks=q.get('on_conflict').split(',');const i=tab.findIndex(r=>ks.every(k=>r[k]===body[k]));if(i>=0)Object.assign(tab[i],body);else tab.push(Object.assign({},body));return null}
  const row=Object.assign({},body);if(t==='hweb_sites'){row.id='aaaaaaaa-0000-4000-8000-'+String(++ids).padStart(12,'0');row.created_at=new Date().toISOString();row.status=row.status||'draft';row.frozen=false;row.rev=1;if(row.slug&&tab.some(r=>r.slug===row.slug))throw Object.assign(new Error('rest 409'),{})}if(t==='hweb_versions')row.id=++vid;if(t==='hweb_billing_locks'&&tab.some(x=>x.user_id===row.user_id))throw new Error('rest 409');if(t==='hweb_domains'||t==='hweb_site_invites'){row.id='bbbbbbbb-0000-4000-8000-'+String(++ids).padStart(12,'0');row.created_at=new Date().toISOString();if(t==='hweb_domains'&&tab.some(x=>x.hostname===row.hostname))throw new Error('rest 409')}tab.push(row);return[JSON.parse(JSON.stringify(row))]}
 if(method==='PATCH'){const hit=tab.filter(match);hit.forEach(r=>{if(body.slug&&tab.some(o=>o.slug===body.slug&&o!==r))throw new Error('rest 409');Object.assign(r,body)});return hdr&&/representation/.test(hdr.Prefer||'')?JSON.parse(JSON.stringify(hit)):null}
 if(method==='DELETE'){const keep=tab.filter(r=>!match(r));if(t==='hweb_sites'){DB.hweb_versions=DB.hweb_versions.filter(v=>tab.filter(match).every(s=>s.id!==v.site_id))}DB[t]=keep;return null}};
const kvStore={};const kv={put:async(k,v)=>{kvStore[k]=v},del:async k=>{delete kvStore[k]}};
const logs=[],alerts=[];
const deps={now:()=>NOW,rest,kv,userFromToken:async t=>users[t.replace(/aal.*/,'')]||null,logEvent:async r=>{logs.push(r.kind);DB.hweb_publish_log.push(Object.assign({created_at:new Date().toISOString()},r))},notifyOwner:async(u,k)=>alerts.push(u+':'+k),
 planOf:async uid=>plans[uid]||'gratuit',staffRole:async u=>u.id===ST?'admin':null,aalOf:t=>/aal2/.test(t)?'aal2':'aal1',hasVerifiedFactor:async()=>true};
const call=async(tok,body)=>{try{const r=await M.handle({httpMethod:'POST',headers:{authorization:'Bearer '+tok},body:JSON.stringify(body)},deps);return{s:r.statusCode,j:JSON.parse(r.body)}}catch(e){if(e.status)return{s:e.status,j:Object.assign({error:e.message},e.extra)};throw e}};
const rv=id=>DB.hweb_sites.find(s=>s.id===id).rev;



const B=require('/tmp/out/netlify/functions/hweb-domain-billing.js');
const stripeCalls=[];let SUB={id:'sub_1',status:'active',items:{data:[{id:'si_base',quantity:1,price:{currency:'usd',recurring:{interval:'month'}},metadata:{}}]}};let failStripe=false;
const ENV={};deps.env=ENV;
deps.stripe=async(m,p,params,hdr)=>{stripeCalls.push([m,p,params,hdr]);if(failStripe&&m!=='GET')throw new Error('stripe refuse');
 if(m==='GET'&&p.startsWith('subscriptions/'))return JSON.parse(JSON.stringify(SUB));
 if(m==='POST'&&p==='subscription_items'){const it={id:'si_'+(SUB.items.data.length+1),quantity:params.quantity,metadata:params.metadata,price:{currency:'usd',recurring:params.price_data.recurring,unit_amount:params.price_data.unit_amount}};SUB.items.data.push(it);return it}
 if(m==='POST'&&p.startsWith('subscription_items/')){const it=SUB.items.data.find(x=>x.id===p.split('/')[1]);it.quantity=params.quantity;return it}
 if(m==='DELETE'){SUB.items.data=SUB.items.data.filter(x=>x.id!==p.split('/')[1]);return{}}
 throw new Error('inattendu '+m+p)};
let CH=40;const kvj=k=>kvStore[k]?JSON.parse(kvStore[k]):null;
const HTML=t=>'<!doctype html><html><body><h1>'+t+'</h1></body></html>';
const cfCalls=[];deps.domains={create:async h=>{cfCalls.push('create:'+h);return{cf_id:'cf-'+h.replace(/\W/g,''),status:'pending',ssl_status:'pending_validation',records:[],error:null}},get:async(id,h)=>({cf_id:id,status:'active',ssl_status:'active',records:[],error:null}),del:async id=>{cfCalls.push('del:'+id)}};
deps.sendMail=async()=>true;
(async()=>{
 // formule « pro » : 1 domaine inclus, prix 0,40 $ ; propriétaire de test U1
 plans[U1]='pro';DB.hweb_plan_map.push({hn_plan:'pro',tier:'professionnel'});DB.hweb_quotas.push({tier:'professionnel',max_sites:10,max_published:10,max_publishes_month:100,max_versions:50,custom_domain:true,remove_badge:true,collaboration:true,max_domains:1,max_collaborators:2});
 DB.stripe_customers.push({user_id:U1,subscription_id:'sub_1',status:'active',plan:'pro'});
 let r=await call('t1',{action:'create',label:'Boutique',html:HTML('v1')});const A=r.j.site.id;
 r=await call('t1',{action:'publish',id:A,slug:'boutique-pro',confirmed:true,rev:rv(A)});assert.equal(r.s,200);
 r=await call('t1',{action:'domainAdd',id:A,hostname:'www.un.com',confirmed:true});assert.equal(r.s,200);assert.equal(r.j.billed,false,'1er domaine inclus : gratuit');
 // 1) facturation DÉSACTIVÉE par défaut : refus comme avant, rien envoyé à Stripe
 r=await call('t1',{action:'domainAdd',id:A,hostname:'www.deux.com',confirmed:true});assert.equal(r.s,403);assert.equal(r.j.quota,'domains');assert.equal(stripeCalls.length,0,'aucun appel Stripe tant que désactivé');
 // 2) interrupteur activé mais variables Netlify absentes : toujours refusé, aucun appel Stripe
 const staff=await call('tsaal2',{action:'billingGet'});assert.equal(staff.s,200);assert.equal(staff.j.cfg.domain_billing_enabled,false);assert.equal(staff.j.cfg.domain_prices.pro,40);assert.equal(staff.j.cfg.domain_prices.gratuit,null);assert(staff.j.live.missing.length>=2);
 r=await call('t1',{action:'billingSet',domain_billing_enabled:true});assert.equal(r.s,403,'réservé à l’administration');
 r=await call('tsaal2',{action:'billingSet',domain_billing_enabled:true});assert.equal(r.s,200);
 r=await call('t1',{action:'domainAdd',id:A,hostname:'www.deux.com',confirmed:true});assert.equal(r.s,403);assert.equal(stripeCalls.length,0,'pas de variables Netlify : aucun appel Stripe');
 // 3) tout activé
 Object.assign(ENV,{HWEB_DOMAIN_BILLING_LIVE:'1',HWEB_STRIPE_DOMAIN_PRODUCT:'prod_X',STRIPE_SECRET_KEY:'sk_test_x'});
 r=await call('t1',{action:'domainList',id:A});assert.equal(r.j.billing.canBuy,true);assert.equal(r.j.billing.unitCents,40);assert.equal(r.j.billing.included,1);
 r=await call('t1',{action:'domainAdd',id:A,hostname:'www.deux.com',confirmed:true});assert.equal(r.s,200);assert.equal(r.j.needsPaidConfirm,true);assert.equal(r.j.unitCents,40);assert(!stripeCalls.some(c=>c[0]!=='GET'),'rien de facturé sans confirmation');assert(!cfCalls.includes('create:www.deux.com'),'rien créé sans confirmation');
 r=await call('t1',{action:'domainAdd',id:A,hostname:'www.deux.com',confirmed:true,confirmPaid:true,confirmChargeCents:CH});assert.equal(r.s,200);assert.equal(r.j.billed,true);const D2=r.j.domain.id;
 assert(!SUB.items.data.some(i=>i.metadata&&i.metadata.hweb_domain),'domaine en attente de validation : rien n’est facturé');assert(!stripeCalls.some(c=>c[0]!=='GET'));
 r=await call('t1',{action:'domainCheck',id:A,domainId:D2});assert.equal(r.j.domain.status,'active');
 let item=SUB.items.data.find(i=>i.metadata&&i.metadata.hweb_domain);assert(item,'article ajouté à l’abonnement existant dès l’activation');assert(/^hweb-dom-/.test(stripeCalls.find(c=>c[1]==='subscription_items'&&c[0]==='POST')[3]['Idempotency-Key']),'clé d’idempotence');assert.equal(item.quantity,1);assert.equal(item.price.unit_amount,40);assert.equal(item.price.recurring.interval,'month');
 assert.equal(stripeCalls.filter(c=>c[0]==='POST'&&c[1]==='subscription_items').length,1);
 assert(DB.hweb_domains.find(d=>d.hostname==='www.deux.com').billable);assert.equal(DB.hweb_domains.find(d=>d.hostname==='www.deux.com').price_cents,40);
 // webhook : la formule se lit sur l'article de base, jamais sur l'article « domaine »
 const L=require('/tmp/out/netlify/functions/stripe-lib.js');SUB.items.data.reverse();assert.notEqual(L.planFromSubscription({items:{data:[SUB.items.data[0]]}}).plan,'x');
 const mixed={metadata:{plan:'pro'},items:{data:[{metadata:{hweb_domain:'1'},price:{recurring:{interval:'month'}}},{price:{lookup_key:'helpnaud_pro_mensuel',recurring:{interval:'month'}}}]}};assert.equal(L.planFromSubscription(mixed).plan,'pro');SUB.items.data.reverse();
 // 3e domaine : même article, quantité 2
r=await call('t1',{action:'domainAdd',id:A,hostname:'www.trois.com',confirmed:true,confirmPaid:true,confirmChargeCents:CH});assert.equal(r.s,200);await call('t1',{action:'domainCheck',id:A,domainId:r.j.domain.id});item=SUB.items.data.find(i=>i.metadata&&i.metadata.hweb_domain);assert.equal(item.quantity,2);assert.equal(SUB.items.data.length,2,'un seul article regroupé par prix');
 // retrait d'un domaine : la facturation future diminue, puis s'arrête
 r=await call('t1',{action:'domainRemove',id:A,domainId:D2,confirmed:true});assert.equal(r.s,200);assert.equal(r.j.billingStopped,true);assert.equal(SUB.items.data.find(i=>i.metadata&&i.metadata.hweb_domain).quantity,1);
 const D3=DB.hweb_domains.find(d=>d.hostname==='www.trois.com').id;r=await call('t1',{action:'domainRemove',id:A,domainId:D3,confirmed:true});assert(!SUB.items.data.some(i=>i.metadata&&i.metadata.hweb_domain),'article supprimé à zéro domaine payant');
 // domaines gratuits accordés par dérogation
 r=await call('tsaal2',{action:'userLimitSet',userId:U1,limits:{free_domains:1}});assert.equal(r.s,200);stripeCalls.length=0;
 r=await call('t1',{action:'domainAdd',id:A,hostname:'www.gratuit.com',confirmed:true});assert.equal(r.s,200);assert.equal(r.j.billed,false,'domaine gratuit accordé');assert(!stripeCalls.some(c=>c[0]!=='GET'));
 // échec Stripe à l'activation : le domaine reste actif, le registre note l'erreur, la tâche planifiée réessaie ensuite
 failStripe=true;r=await call('t1',{action:'domainAdd',id:A,hostname:'www.echec.com',confirmed:true,confirmPaid:true,confirmChargeCents:CH});assert.equal(r.s,200);const DE=r.j.domain.id;r=await call('t1',{action:'domainCheck',id:A,domainId:DE});assert.equal(r.s,200);assert.equal(r.j.domain.status,'active');assert(DB.hweb_domain_billing.some(l=>l.status==='error'),'erreur notée dans le registre');
 failStripe=false;{const k=B.make({rest,now:()=>NOW,stripe:deps.stripe,env:ENV,logEvt:async()=>{}});const sw0=await k.sweep({del:async()=>{}});assert(sw0.retried>=1);assert(SUB.items.data.some(i=>i.metadata&&i.metadata.hweb_domain),'facturation rattrapée');}
 r=await call('t1',{action:'domainRemove',id:A,domainId:DE,confirmed:true});assert(!SUB.items.data.some(i=>i.metadata&&i.metadata.hweb_domain));
 // formule sans prix (gratuit = « Découverte ») ou sans abonnement : refus
 plans[U1]='gratuit';r=await call('t1',{action:'domainAdd',id:A,hostname:'www.x.com',confirmed:true});assert.equal(r.s,403);plans[U1]='pro';
 // tarifs modifiables depuis l'administration, sans toucher au code
 r=await call('tsaal2',{action:'billingSet',domain_prices:{gratuit:null,essentiel:50,avancee:50,pro:35,affaires:30,institution:20}});assert.equal(r.s,200);
 r=await call('t1',{action:'domainList',id:A});assert.equal(r.j.billing.unitCents,35);CH=35;
 r=await call('tsaal2',{action:'billingSet',domain_prices:{pro:'abc'}});assert.equal(r.s,400);r=await call('tsaal2',{action:'billingSet',domain_prices:{pro:-5}});assert.equal(r.s,400);
 // propriétaire : exemption permanente (jamais de domaine payant)
 plans[U1]='proprietaire';DB.hweb_plan_map.push({hn_plan:'proprietaire',tier:'proprietaire'});DB.hweb_quotas.push({tier:'proprietaire',max_sites:1000,max_published:1000,max_publishes_month:100000,max_versions:500,custom_domain:true,remove_badge:true,collaboration:true,max_domains:1,max_collaborators:50});
 stripeCalls.length=0;r=await call('t1',{action:'domainAdd',id:A,hostname:'www.proprio.com',confirmed:true,confirmPaid:true,confirmChargeCents:CH});assert.equal(r.s,403,'le propriétaire n’a jamais de domaine payant');assert(!stripeCalls.some(c=>c[0]!=='GET'));plans[U1]='pro';
 // retour interrupteur désactivé : refus à nouveau
 r=await call('tsaal2',{action:'billingSet',domain_billing_enabled:false});r=await call('t1',{action:'domainAdd',id:A,hostname:'www.off.com',confirmed:true,confirmPaid:true,confirmChargeCents:CH});assert.equal(r.s,403);
 // abonnement résilié : tâche planifiée → impayé, 7 jours de grâce, suspension, puis rétablissement
 await call('tsaal2',{action:'billingSet',domain_billing_enabled:true});
 r=await call('tsaal2',{action:'userLimitSet',userId:U1,limits:{}});r=await call('t1',{action:'domainAdd',id:A,hostname:'www.quatre.com',confirmed:true,confirmPaid:true,confirmChargeCents:CH});assert.equal(r.s,200);await call('t1',{action:'domainCheck',id:A,domainId:r.j.domain.id});
 const H='www.quatre.com';kvStore['host:'+H]='boutique-pro';
 DB.stripe_customers[0].status='canceled';
 const rest2=rest,mk=()=>B.make({rest,now:()=>NOW,stripe:deps.stripe,env:ENV,logEvt:async()=>{}});
 const kvA={del:async k=>{delete kvStore[k]}};
 await mk().sync(U1).catch(()=>{});assert(DB.hweb_domain_billing.some(l=>l.status==='unpaid'),'impayé détecté');
 let sw=await mk().sweep(kvA);assert.equal(sw.suspended,0,'dans le délai de grâce');
 NOW+=8*D;sw=await mk().sweep(kvA);assert.equal(sw.suspended,1);assert.equal(DB.hweb_domains.find(d=>d.hostname===H).status,'suspended');assert(!kvStore['host:'+H]);
 DB.stripe_customers[0].status='active';SUB.items.data=SUB.items.data.filter(i=>!(i.metadata&&i.metadata.hweb_domain));sw=await mk().sweep(kvA);assert.equal(sw.restored,1);assert.equal(DB.hweb_domains.find(d=>d.hostname===H).status,'pending','rétabli au retour de l’abonnement');
 // mode « à blanc » (variables absentes) : registre seulement, aucun appel Stripe en écriture
 stripeCalls.length=0;const dry=B.make({rest,now:()=>NOW,stripe:deps.stripe,env:{},logEvt:async()=>{}});await dry.sync(U1);assert(!stripeCalls.length);assert(DB.hweb_domain_billing.some(l=>l.status==='dry'));
 // protection contre la double facturation : deux synchronisations simultanées ne créent qu'un article
 {DB.stripe_customers[0].status='active';SUB.items.data=SUB.items.data.filter(i=>!(i.metadata&&i.metadata.hweb_domain));DB.hweb_domains.forEach(d=>{if(d.billable){d.status='active'}});const b2=B.make({rest,now:()=>NOW,stripe:deps.stripe,env:ENV,logEvt:async()=>{}});stripeCalls.length=0;
  // l'adaptateur retarde la création pour provoquer la course
  const slow=deps.stripe;const dly=async(m,p,pr,h)=>{if(m==='POST'&&p==='subscription_items')await new Promise(r=>setTimeout(r,30));return slow(m,p,pr,h)};const b3=B.make({rest,now:()=>NOW,stripe:dly,env:ENV,logEvt:async()=>{}});
  await Promise.all([b3.sync(U1),b3.sync(U1),b3.sync(U1)]);assert.equal(SUB.items.data.filter(i=>i.metadata&&i.metadata.hweb_domain).length,1,'un seul article malgré 3 synchronisations simultanées');
  // doublon déjà présent : la synchronisation le supprime
  SUB.items.data.push({id:'si_dup',quantity:1,metadata:{hweb_domain:'1',hweb_unit:String(SUB.items.data.find(i=>i.metadata&&i.metadata.hweb_domain).metadata.hweb_unit)},price:{currency:'usd',recurring:{interval:'month'}}});await b2.sync(U1);assert.equal(SUB.items.data.filter(i=>i.metadata&&i.metadata.hweb_domain).length,1,'doublon retiré');}
 // exemption : même s'il reste une ligne payante, un compte exempté n'est jamais facturé et ses articles sont retirés
 {const ex=B.make({rest,now:()=>NOW,stripe:deps.stripe,env:ENV,logEvt:async()=>{},exemptOf:async()=>true});await ex.sync(U1);assert(!SUB.items.data.some(i=>i.metadata&&i.metadata.hweb_domain),'compte exempté : aucun article');}
 // domaines en attente ou suspendus : non facturés
 {DB.hweb_domains.forEach(d=>{if(d.billable)d.status='pending'});const b4=B.make({rest,now:()=>NOW,stripe:deps.stripe,env:ENV,logEvt:async()=>{}});await b4.sync(U1);assert(!SUB.items.data.some(i=>i.metadata&&i.metadata.hweb_domain),'en attente : non facturé');}
 // ===== durcissement avant activation =====
 {const mkB=(extra)=>B.make(Object.assign({rest,now:()=>NOW,stripe:deps.stripe,env:ENV,logEvt:async()=>{}},extra||{}));
  const reset=()=>{SUB.items.data=SUB.items.data.filter(i=>!(i.metadata&&i.metadata.hweb_domain));DB.hweb_domain_billing.length=0;DB.hweb_billing_locks.length=0;stripeCalls.length=0;DB.stripe_customers[0].status='active'};
  const act=()=>DB.hweb_domains.forEach(d=>{if(d.billable)d.status='active'});
  // 1) interrupteur éteint : aucune création ni augmentation, mais les baisses restent permises
  reset();act();await call('tsaal2',{action:'billingSet',domain_billing_enabled:false});
  await mkB().sync(U1);assert(!stripeCalls.some(c=>c[0]!=='GET'),'interrupteur éteint : aucun appel Stripe en écriture');assert(DB.hweb_domain_billing.every(l=>l.status!=='ok'||l.quantity===0));
  await call('tsaal2',{action:'billingSet',domain_billing_enabled:true});await mkB().sync(U1);const it0=SUB.items.data.find(i=>i.metadata&&i.metadata.hweb_domain);assert(it0,'allumé : article créé');const qtyOn=it0.quantity;
  await call('tsaal2',{action:'billingSet',domain_billing_enabled:false});
  DB.hweb_domains.push({id:'bbbbbbbb-0000-4000-8000-0000000fffff',site_id:'x',user_id:U1,hostname:'www.extra.com',status:'active',billable:true,price_cents:35});stripeCalls.length=0;
  await mkB().sync(U1);assert(!stripeCalls.some(c=>c[0]==='POST'),'éteint : pas d’augmentation');assert.equal(SUB.items.data.find(i=>i.metadata&&i.metadata.hweb_domain).quantity,qtyOn);
  DB.hweb_domains.pop();DB.hweb_domains.filter(d=>d.billable).slice(0,1).forEach(d=>d.status='pending');await mkB().sync(U1);
  const it1=SUB.items.data.find(i=>i.metadata&&i.metadata.hweb_domain);assert(!it1||it1.quantity<qtyOn||qtyOn===1,'éteint : une baisse reste appliquée');
  await call('tsaal2',{action:'billingSet',domain_billing_enabled:true});
  // 2) protection des comptes exemptés : si la vérification échoue, rien n'est facturé ni retiré
  reset();act();stripeCalls.length=0;let thrown=false;try{await mkB({exemptOf:async()=>{throw new Error('lecture impossible')}}).sync(U1)}catch(e){thrown=true}
  assert(thrown,'vérification impossible : la synchronisation s’arrête');assert(!stripeCalls.length,'aucun appel Stripe quand l’exemption est invérifiable');
  // formule illisible : aucun nouveau domaine payant n'est proposé
  const origPlanOf=deps.planOf;deps.planOf=async()=>{throw new Error('base indisponible')};r=await call('t1',{action:'domainList',id:A});assert.equal(r.j.billing.canBuy,false);r=await call('t1',{action:'domainAdd',id:A,hostname:'www.panne.com',confirmed:true,confirmPaid:true,confirmChargeCents:CH});assert.notEqual(r.s,200);assert(!DB.hweb_domains.some(d=>d.hostname==='www.panne.com'));deps.planOf=origPlanOf;
  // 3) domaine suspendu : jamais rétabli sur une simulation
  reset();const dsus=DB.hweb_domains.find(d=>d.billable);dsus.status='suspended';DB.hweb_domain_billing.push({user_id:U1,unit_cents:35,quantity:1,status:'unpaid',unpaid_since:new Date(NOW-9*D).toISOString()});
  const dry2=B.make({rest,now:()=>NOW,stripe:deps.stripe,env:{},logEvt:async()=>{}});await dry2.sweep({del:async()=>{}});assert.equal(dsus.status,'suspended','simulation : reste suspendu');
  DB.stripe_customers[0].status='canceled';await mkB().sweep({del:async()=>{}});assert.equal(dsus.status,'suspended','abonnement inactif : reste suspendu');
  DB.stripe_customers[0].status='active';DB.hweb_domain_billing.forEach(l=>l.status='unpaid');await mkB().sweep({del:async()=>{}});assert.equal(dsus.status,'pending','abonnement actif vérifié chez Stripe : rétabli');
  // 4) plusieurs instances : le verrou en base empêche la double création
  reset();act();dsus.status='active';
  const slowS=async(m,p,pr,h)=>{if(m==='POST'&&p==='subscription_items')await new Promise(r=>setTimeout(r,60));return deps.stripe(m,p,pr,h)};
  const i1=B.make({rest,now:()=>NOW,stripe:slowS,env:ENV,logEvt:async()=>{}}),i2=B.make({rest,now:()=>NOW,stripe:slowS,env:ENV,logEvt:async()=>{}});
  const rr=await Promise.allSettled([i1.sync(U1),i2.sync(U1)]);assert.equal(rr.filter(x=>x.status==='fulfilled').length,1,'une seule instance synchronise');assert.equal(rr.filter(x=>x.status==='rejected'&&x.reason.status===409).length,1);
  assert.equal(SUB.items.data.filter(i=>i.metadata&&i.metadata.hweb_domain).length,1,'un seul article');assert.equal(DB.hweb_billing_locks.length,0,'verrou libéré');
  // verrou expiré : repris ; table de verrou absente : rien n'est facturé
  DB.hweb_billing_locks.push({user_id:U1,until:new Date(NOW-1000).toISOString(),holder:'mort'});reset.call&&0;stripeCalls.length=0;SUB.items.data=SUB.items.data.filter(i=>!(i.metadata&&i.metadata.hweb_domain));await mkB().sync(U1);assert(SUB.items.data.some(i=>i.metadata&&i.metadata.hweb_domain),'verrou expiré repris');
  SUB.items.data=SUB.items.data.filter(i=>!(i.metadata&&i.metadata.hweb_domain));stripeCalls.length=0;const noLock=B.make({rest:async(m,p,b,h)=>{if(/hweb_billing_locks/.test(p))throw new Error('rest 404 table absente');return rest(m,p,b,h)},now:()=>NOW,stripe:deps.stripe,env:ENV,logEvt:async()=>{}});
  let t2=false;try{await noLock.sync(U1)}catch(e){t2=e.status===503}assert(t2,'verrou indisponible : 503');assert(!stripeCalls.some(c=>c[0]!=='GET'),'rien n’est facturé sans verrou');
  // 5) concordance du montant confirmé et du montant facturé
  reset();act();
  r=await call('t1',{action:'domainAdd',id:A,hostname:'www.montant.com',confirmed:true,confirmPaid:true,confirmChargeCents:CH-5});assert.equal(r.j.needsPaidConfirm,true);assert.equal(r.j.priceChanged,true,'montant confirmé périmé : reconfirmation demandée');assert(!DB.hweb_domains.some(d=>d.hostname==='www.montant.com'));
  const badS=async(m,p,pr,h)=>{const o=await deps.stripe(m,p,pr,h);if(m==='POST'&&p==='subscription_items'){o.price.unit_amount+=7}return o};
  let t3=false;try{await B.make({rest,now:()=>NOW,stripe:badS,env:ENV,logEvt:async()=>{}}).sync(U1)}catch(e){t3=/Montant facturé différent/.test(e.message)}assert(t3,'montant différent détecté');assert(!SUB.items.data.some(i=>i.metadata&&i.metadata.hweb_domain),'article incohérent annulé');
  // le montant facturé est celui enregistré à la confirmation (par domaine), même si le tarif change ensuite
  reset();act();await call('tsaal2',{action:'billingSet',domain_prices:{gratuit:null,essentiel:50,avancee:50,pro:99,affaires:30,institution:20}});await mkB().sync(U1);
  const itx=SUB.items.data.find(i=>i.metadata&&i.metadata.hweb_domain);assert.equal(itx.price.unit_amount,35,'facturé au prix confirmé (35), pas au nouveau tarif (99)');
 }
 // aucun secret dans le code
 for(const f of ['hweb-domain-billing.js','hweb-sites.js'])assert(!/sk_(live|test)_[A-Za-z0-9]{8,}/.test(require('fs').readFileSync('/tmp/out/netlify/functions/'+f,'utf8')));
 console.log('Facturation des domaines OK');
})().catch(e=>{console.error(e);process.exit(1)});
