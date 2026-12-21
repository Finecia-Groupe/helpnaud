const assert=require('assert');process.env.SUPABASE_SECRET_KEY='sec';
// --- HSEC_ADMIN_MFA : administrateur sans double authentification ---
(async()=>{
 process.env.HSEC_ENFORCE_MFA='0';process.env.HSEC_ADMIN_MFA='1';process.env.HSEC_OWNER_EMAIL='boss@x.y';
 delete require.cache[require.resolve('/tmp/out/netlify/functions/stripe-lib.js')];
 const L=require('/tmp/out/netlify/functions/stripe-lib.js');
 const tok=a=>'x.'+Buffer.from(JSON.stringify({aal:a})).toString('base64')+'.y';
 let user={id:'A1',email:'boss@x.y'},fac=[],roleRows=[];
 global.fetch=async(u)=>{if(/auth\/v1\/user$/.test(u))return{ok:true,json:async()=>user};if(/admin\/users/.test(u))return{ok:true,json:async()=>({factors:fac})};if(/hsec_roles/.test(u))return{ok:true,status:200,json:async()=>roleRows};return{ok:true,json:async()=>({})}};
 assert.equal(await L.userFromToken(tok('aal1')),null,'propriétaire sans MFA refusé');
 assert((await L.userFromToken(tok('aal1'),{allowAal1:true})).id==='A1','H-Sécurité reste joignable pour s’inscrire');
 user={id:'B2',email:'bob@x.y'};roleRows=[{role:'admin'}];
 assert.equal(await L.userFromToken(tok('aal1')),null,'admin (table) sans MFA refusé');
 fac=[{status:'verified'}];assert.equal(await L.userFromToken(tok('aal1')),null,'admin avec MFA mais session non validée refusé');
 assert((await L.userFromToken(tok('aal2'))).id==='B2','admin aal2 accepté');
 user={id:'C3',email:'carl@x.y'};roleRows=[];fac=[];
 assert((await L.userFromToken(tok('aal1'))).id==='C3','membre ordinaire non touché');
 console.log('admin MFA OK');
})();
