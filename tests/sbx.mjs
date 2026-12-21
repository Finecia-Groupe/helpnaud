import http from 'http';
import W from '/tmp/out/cloudflare-worker/sites-worker.js';
import {createRequire} from 'module';const require=createRequire(import.meta.url);
const {chromium}=require('playwright');
const png='data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';
const pageA=`<!doctype html><html><head><meta charset="utf-8"><style>h1{color:rgb(255,0,0)}</style></head><body><h1 id=t>Site A</h1><img id=i src="${png}"><a id=an href="#bas">ancre</a><a id=ext target=_blank href="http://127.0.0.1:9911/ext">externe</a><form id=f method=post action="/x"><button id=sb>go</button></form><div id=bas>bas</div></body></html>`;
const kv={'site:sitea':JSON.stringify({h:pageA,b:1}),'site:siteb':JSON.stringify({h:'<p>B</p>',b:0})};
const env={SITES:{get:async k=>kv[k]??null},BASE_DOMAIN:'sites.helpnaud.ai'};
const srv=http.createServer(async(q,r)=>{const u='http://'+(q.headers.host.startsWith('sitea.')?'sitea.sites.helpnaud.ai':'siteb.sites.helpnaud.ai')+q.url;const w=await W.fetch(new Request(u,{method:q.method}),env);const h={};w.headers.forEach((v,k)=>h[k]=v);r.writeHead(w.status,h);r.end(Buffer.from(await w.arrayBuffer()))}).listen(9910,'127.0.0.1');
const ext=http.createServer((q,r)=>{r.writeHead(200,{'content-type':'text/html'});r.end('<!doctype html><title>ext</title><body>externe OK</body>')}).listen(9911,'127.0.0.1');
const b=await chromium.launch({args:['--host-resolver-rules=MAP *.sites.helpnaud.ai 127.0.0.1:9910']});const ctx=await b.newContext();const p=await ctx.newPage();
const errs=[];p.on('console',m=>{if(/Blocked|sandbox|Content Security/i.test(m.text()))errs.push(m.text().slice(0,90))});
await p.goto('http://sitea.sites.helpnaud.ai/');
const res=await p.evaluate(()=>({color:getComputedStyle(document.getElementById('t')).color,img:document.getElementById('i').naturalWidth,origin:location.origin==='http://sitea.sites.helpnaud.ai',opaque:(()=>{try{return document.cookie,'accessible'}catch(e){return 'bloqué ('+e.name+')'}})(),badge:document.body.innerText.includes('Créé avec HelpNaud')}));
console.log('style/img/badge',res);
await p.click('#an');console.log('ancre -> url',p.url().split('/').pop());
await p.click('#sb',{noWaitAfter:true});await p.waitForTimeout(500);console.log('formulaire bloqué, URL inchangée:',p.url().endsWith('#bas'));
const [pop]=await Promise.all([ctx.waitForEvent('page',{timeout:3000}).catch(()=>null),p.click('#ext')]);if(pop){await pop.waitForLoadState();console.log('lien externe (nouvel onglet):',(await pop.textContent('body')).trim())}else console.log('lien externe: bloqué');
// script injecté : ne s'exécute pas
const p2=await ctx.newPage();await p2.goto('http://siteb.sites.helpnaud.ai/');const hdr=(await (await ctx.request.get('http://127.0.0.1:9910/',{headers:{host:'siteb.sites.helpnaud.ai'}})).headers())['content-security-policy'];console.log('CSP:',hdr.slice(0,90));
const ran=await p2.evaluate(()=>{const s=document.createElement('script');s.textContent='window.__x=1';document.body.appendChild(s);return window.__x===1});console.log('script exécuté:',ran);
// isolation entre clients : A ne peut pas lire B (origine opaque)
const iso=await p.evaluate(()=>{try{localStorage.setItem('a','1');return 'stockage accessible'}catch(e){return 'stockage bloqué ('+e.name+')'}});console.log('isolation A:',iso);
await b.close();srv.close();ext.close();
