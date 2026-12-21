const assert=require('assert');process.env.SUPABASE_SECRET_KEY='x';
const H=require('/tmp/out/netlify/functions/hweb-publish.js');
const rows=[{user_id:'11111111-1111-1111-1111-111111111111',project_id:'p',netlify_site_id:'S1',last_deploy:{id:'d1',digest:'x'}},
 {user_id:'22222222-2222-2222-2222-222222222222',project_id:'p',cloudflare_pages:{accountId:'a'.repeat(32),projectName:'cl2',secretRef:'HWEB_CF_TOKEN_X'},cf_last_deploy:{id:'abcdef12-aaaa-bbbb'}}];
const U1=rows[0].user_id,U2=rows[1].user_id,STAFF='33333333-3333-3333-3333-333333333333';
const users={t1:{id:U1,email:'a@x'},t2:{id:U2,email:'b@x'},ts:{id:STAFF,email:'s@x'},ts1:{id:STAFF,email:'s@x'},tn:{id:'44444444-4444-4444-4444-444444444444',email:'n@x'}};
let nfCalls=[],cfCalls=[],alerts=[],logs=[],recentN=0;
const request=async(path,o)=>{o=o||{};nfCalls.push((o.method||'GET')+' '+path);if(/\/deploys\/d1$/.test(path))return{state:'ready'};if(/\/deploys$/.test(path)&&o.method==='POST')return{id:'dm',required:Object.values(o.json.files),state:'pending'};return{}};
const cloudflare={publish:async(c,h)=>{cfCalls.push('publish:'+(/suspendu/.test(h)?'maint':'site'));return{deploymentId:'newdep-1234'}},rollback:async(c,id)=>{cfCalls.push('rollback:'+id);return{}},status:async()=>({})};
const deps={userFromToken:async t=>users[t.replace(/aal.*/,'')]||null,request,cloudflare,
 withProject:async(uid,pid,cb)=>{const row=rows.find(r=>r.user_id===uid&&r.project_id===pid);return cb(row||null,async p=>Object.assign(row,p))},
 logEvent:async r=>logs.push(r.kind),countRecent:async()=>recentN,notifyOwner:async(u,k)=>alerts.push(u+':'+k),
 staffRole:async u=>u.id===STAFF?'admin':null,aalOf:t=>/aal2/.test(t)?'aal2':'aal1',hasVerifiedFactor:async()=>true,
 listAll:async()=>rows};
let n=0;const call=async(tok,body)=>{try{const r=await H.handle({httpMethod:'POST',headers:{authorization:'Bearer '+tok},body:JSON.stringify(body)},deps);return{s:r.statusCode,j:JSON.parse(r.body)}}catch(e){if(e.status)return{s:e.status,j:{error:e.message}};throw e}};
(async()=>{
 // gel propriétaire (Netlify)
 assert.equal((await call('t1',{action:'freeze',projectId:'p'})).s,400,'confirmation exigée');
 let r=await call('t1',{action:'freeze',projectId:'p',confirmed:true});assert.equal(r.s,200);assert(rows[0].frozen);assert.equal(rows[0].frozen_by,'owner');assert.equal(rows[0].frozen_restore.deploymentId,'d1');assert(nfCalls.some(c=>/POST \/sites\/S1\/deploys$/.test(c)),'page de suspension publiée');
 r=await call('t1',{action:'publish',projectId:'p',confirmed:true,html:'<!doctype html><p>x'});assert.equal(r.s,423);assert(r.j.frozen);
 r=await call('t1',{action:'domain',projectId:'p',confirmed:true,domain:'a.exemple.ca'});assert.equal(r.s,423);
 // isolation : un autre compte ne voit pas ce projet
 r=await call('tn',{action:'freeze',projectId:'p',confirmed:true});assert.equal(r.s,404,'autre compte : projet introuvable');
 r=await call('t1',{action:'unfreeze',projectId:'p',confirmed:true});assert.equal(r.s,200);assert(!rows[0].frozen);assert(nfCalls.some(c=>c==='POST /sites/S1/deploys/d1/restore'),'restauration Netlify');assert.equal(rows[0].last_deploy.id,'d1');
 // gel par l'administration
 r=await call('t2',{action:'staffFreeze',userId:U1,projectId:'p',confirmed:true});assert.equal(r.s,403,'non administrateur');
 r=await call('ts1',{action:'staffFreeze',userId:U1,projectId:'p',confirmed:true});assert.equal(r.s,403,'administrateur sans aal2');
 r=await call('tsaal2',{action:'staffFreeze',userId:U1,projectId:'p',confirmed:true,reason:'Hameçonnage signalé'});assert.equal(r.s,200);assert.equal(rows[0].frozen_by,'staff');assert(alerts.includes(U1+':site_frozen'),'propriétaire averti');
 r=await call('t1',{action:'unfreeze',projectId:'p',confirmed:true});assert.equal(r.s,403,'le client ne peut pas lever un gel administratif');
 r=await call('tsaal2',{action:'staffList'});assert.equal(r.s,200);assert.equal(r.j.sites.length,2);assert(r.j.sites.find(x=>x.userId===U1).frozen);
 r=await call('t1',{action:'staffList'});assert.equal(r.s,403);
 r=await call('tsaal2',{action:'staffUnfreeze',userId:U1,projectId:'p',confirmed:true});assert.equal(r.s,200);assert(!rows[0].frozen);
 // Cloudflare
 r=await call('t2',{action:'freeze',projectId:'p',confirmed:true});assert.equal(r.s,200);assert.deepEqual(cfCalls,['publish:maint']);assert.equal(rows[1].frozen_restore.deploymentId,'abcdef12-aaaa-bbbb');
 r=await call('t2',{action:'unfreeze',projectId:'p',confirmed:true});assert.equal(r.s,200);assert.equal(cfCalls[1],'rollback:abcdef12-aaaa-bbbb');assert(!rows[1].frozen);
 r=await call('t2',{action:'publish',provider:'cloudflare-pages',projectId:'p',confirmed:true,html:'<!doctype html><p>x'});assert.equal(r.s,200);assert.equal(rows[1].cf_last_deploy.id,'newdep-1234','point de reprise mémorisé');assert(logs.includes('publish'));
 // quota
 recentN=100;r=await call('t2',{action:'publish',provider:'cloudflare-pages',projectId:'p',confirmed:true,html:'<!doctype html><p>x'});assert.equal(r.s,429);assert(logs.includes('refused'));
 console.log('H-Web gel et isolation OK');
})().catch(e=>{console.error(e);process.exit(1)});
