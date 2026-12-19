const assert=require('assert');process.env.SUPABASE_SECRET_KEY='sec';process.env.HSEC_ENFORCE_MFA='1';
const L=require('/tmp/out/netlify/functions/stripe-lib.js');
const tok=a=>'x.'+Buffer.from(JSON.stringify({aal:a})).toString('base64')+'.y';
let factors=[{status:'verified'}],calls=0,adminOk=true;
global.fetch=async(u)=>{if(/auth\/v1\/user$/.test(u))return{ok:true,json:async()=>({id:'U1',email:'a@b.c'})};calls++;return adminOk?{ok:true,json:async()=>({factors})}:{ok:false,status:500}};
(async()=>{
 assert.equal(await L.userFromToken(tok('aal1')),null,'aal1 + facteur → refusé');
 assert((await L.userFromToken(tok('aal2'))).id==='U1','aal2 accepté');
 assert((await L.userFromToken(tok('aal1'),{allowAal1:true})).id==='U1','H-Sécurité accepte aal1');
 const c0=calls;await L.userFromToken(tok('aal1'));assert.equal(calls,c0,'cache 60 s');
 factors=[];L.__x=0;
 const L2=(delete require.cache[require.resolve('/tmp/out/netlify/functions/stripe-lib.js')],require('/tmp/out/netlify/functions/stripe-lib.js'));
 assert((await L2.userFromToken(tok('aal1'))).id==='U1','sans facteur → accepté');
 adminOk=false;const L3=(delete require.cache[require.resolve('/tmp/out/netlify/functions/stripe-lib.js')],require('/tmp/out/netlify/functions/stripe-lib.js'));
 assert((await L3.userFromToken(tok('aal1'))).id==='U1','panne → accès maintenu');
 process.env.HSEC_ENFORCE_MFA='0';factors=[{status:'verified'}];adminOk=true;
 assert((await L3.userFromToken(tok('aal1'))).id==='U1','option désactivée → comportement d’avant');
 console.log('stripe-lib MFA OK');})();
