const {chromium}=require('playwright');
(async()=>{const b=await chromium.launch();const ctx=await b.newContext({viewport:{width:1000,height:1000}});const m=await ctx.newPage();m.setDefaultTimeout(4000);
m.on('pageerror',e=>{if(!/Chart|getSession|Failed to fetch/i.test(e.message))console.log('ERR',e.message)});
m.on('dialog',d=>d.accept());
let rev=1,theirs='<!doctype html><html><body>\nversion de l\'autre appareil\n</body></html>',sites=[{id:'aaaaaaaa-0000-4000-8000-000000000001',label:'Boutique',status:'draft',slug:null,url:null,createdAt:'2026-12-20',updatedAt:'2026-12-20',rev:1}];const seen=[];
await ctx.route('**/hweb-sites',async r=>{const j=JSON.parse(r.request().postData());seen.push(j.action+(j.rev?':'+j.rev:''));let o={},st=200;
 const q={tier:'gratuit',limits:{max_sites:3,max_published:1,max_publishes_month:5,max_versions:5},usage:{sites:sites.length,published:0,publishesMonth:0}};
 if(j.action==='overview')o={baseDomain:'sites.helpnaud.ai',quota:q,sites,legacy:[],emailConfirmed:true};
 else if(j.action==='get'){sites[0].rev=rev;o={site:sites[0],versions:[{id:1,created_at:'2026-12-20',source:'blank'}],versionId:1,html:theirs}}
 else if(j.action==='save'){if(j.rev!==rev){st=409;o={error:'Ce site a été modifié ailleurs.',conflict:true,rev}}else{theirs=j.html;rev++;o={versionId:2,rev}}}
 else if(j.action==='create'){sites.push({id:'bbbbbbbb-0000-4000-8000-000000000002',label:j.label,status:'draft',rev:1});o={site:sites[1],notes:[]}}
 await r.fulfill({status:st,contentType:'application/json',body:JSON.stringify(o)})});
await m.goto('http://127.0.0.1:8794/index.html');await m.evaluate(()=>{localStorage.setItem('helpnaud_onboarded','1')});await m.reload();await m.waitForTimeout(1200);
await m.evaluate(()=>{window.__hnAiToken=()=>Promise.resolve('tok');document.querySelectorAll('.modal-backdrop').forEach(x=>x.remove());window.hnMySites.open()});await m.waitForTimeout(500);
await m.evaluate(()=>document.querySelector('[data-ms="open"]').click());await m.waitForTimeout(500);
rev=3; // l'autre appareil a enregistré entre-temps
await m.evaluate(()=>{document.getElementById('ms-html').value='<!doctype html><html><body>\nMA modification\n</body></html>';document.querySelector('[data-ms="save"]').click()});await m.waitForTimeout(600);
console.log('boîte conflit:',await m.evaluate(()=>!!document.querySelector('#ms-cf [data-ms="c-diff"]')),'| texte conservé:',await m.evaluate(()=>document.getElementById('ms-html').value.includes('MA modification')));
await m.evaluate(()=>document.querySelector('[data-ms="c-diff"]').click());await m.waitForTimeout(500);
console.log('diff:',await m.evaluate(()=>document.getElementById('ms-cf-out').innerText.replace(/\n/g,' | ').slice(0,260)));
await m.evaluate(()=>document.querySelector('[data-ms="c-copy"]').click());await m.waitForTimeout(600);
console.log('copie:',await m.evaluate(()=>document.getElementById('ms-msg').innerText.slice(0,60)),'| éditeur ouvert:',await m.evaluate(()=>!!document.getElementById('ms-html')&&document.getElementById('ms-html').value.includes('MA modification')));
await m.evaluate(()=>document.querySelector('[data-ms="c-force"]').click());await m.waitForTimeout(800);
console.log('par-dessus:',await m.evaluate(()=>document.getElementById('ms-msg').innerText.slice(0,70)),'| contenu serveur:',/MA modification/.test(theirs));
console.log(seen.join(','));await b.close()})();
