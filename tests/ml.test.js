const assert=require('assert');process.env.RESEND_API_KEY='k';process.env.HSEC_SALT='s';
const G=require('/tmp/out/netlify/functions/hsec-guard.js');const {notifyMail,mailInfo}=G.util;
const geo=Buffer.from(JSON.stringify({country:{name:'Canada'},timezone:'America/Toronto'})).toString('base64');
const ev={headers:{'user-agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36 Edg/120','x-nf-geo':geo}};
const info=mailInfo(ev);assert.equal(info.browser,'Edge');assert.equal(info.os,'Windows');assert.equal(info.tz,'America/Toronto');assert(/^HN-[A-Z0-9]+-[A-F0-9]{4}$/.test(info.ref));
const sent=[];const f=async(u,o)=>{sent.push(JSON.parse(o.body));return{ok:true}};const db={upsertSettings:async()=>{}};
(async()=>{
 const st={user_id:'u',email_hash:'h',last_mail_at:new Date().toISOString()};
 assert.equal(await notifyMail(db,f,st,'a@b.c','new_device','Canada',info),false,'limite 30 min conservée');
 assert.equal(await notifyMail(db,f,st,'a@b.c','sensitive','Canada',info),true,'modification sensible jamais retenue');
 assert.equal(await notifyMail(db,f,st,'a@b.c','frozen','Canada',info),true);
 const m=sent[0];for(const w of ['Edge','Windows','Canada','America/Toronto',info.ref,'Sécuriser mon compte','apple-touch-icon.png','#hsec-secure'])assert(m.html.includes(w)&&(w==='Sécuriser mon compte'||w.includes('apple')||w==='#hsec-secure'||m.text.includes(w)),w);
 assert(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(m.html+m.text),'pas d’adresse IP');
 console.log('courriels OK');})();
