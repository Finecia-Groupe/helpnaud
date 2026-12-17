import {t as init} from './sqlite3-bundler-friendly-CKJF5XEn.mjs';
const quote=s=>'"'+s.replaceAll('"','""')+'"';
const fail=s=>{throw Error(s)};
function cell(v){
 if(v==null)return null;
 if(typeof v==='boolean')return +v;
 if(typeof v==='number')return Number.isFinite(v)?v:null;
 if(typeof v==='object')return JSON.stringify(v);
 return String(v);
}
function load(db,{name,cols,rows}){
 const types=cols.map((c,i)=>{
  let numeric=false;
  for(const row of rows){
   const x=cell(Array.isArray(row)?row[i]:Object.hasOwn(row,c)?row[c]:null);
   if(x===null||x==='')continue;
   if(typeof x==='number'||(/^-?(0|[1-9]\d*)(\.\d+)?$/.test(x)&&x.replace(/\D/g,'').length<=15))numeric=true;
   else return 'TEXT';
  }
  return numeric?'NUMERIC':'TEXT';
 });
 db.exec('CREATE TABLE '+quote(name)+' ('+cols.map((c,i)=>quote(c)+' '+types[i]).join(',')+')');
 const st=db.prepare('INSERT INTO '+quote(name)+' VALUES ('+cols.map(()=>'?').join(',')+')');
 try{for(const row of rows){
  st.bind(cols.map((c,i)=>{
   const v=cell(Array.isArray(row)?row[i]:Object.hasOwn(row,c)?row[c]:null);
   if(typeof v==='string'&&v.includes('\0'))fail('Caractère nul dans les données.');
   return v===''&&types[i]==='NUMERIC'?null:v;
  }));st.stepReset();
 }}finally{st.finalize()}
 return types;
}
self.onmessage=async({data:{tables,sql}})=>{
 try{
 if(!/^\s*(SELECT|WITH)\b/i.test(sql)||sql.includes('\0')||sql.length>32000) fail('Une seule requête SELECT ou WITH … SELECT est autorisée (32 000 caractères).');
 const {oo1,capi:c}=await init({print:()=>{},printErr:()=>{}});
 const db=new oo1.DB(':memory:','c');
 try{
 db.exec('PRAGMA temp_store=MEMORY; PRAGMA hard_heap_limit=100663296; BEGIN');
 c.sqlite3_db_config(db.pointer,c.SQLITE_DBCONFIG_DQS_DML,0,0);
 const types=tables.map(t=>load(db,t));
 db.exec('COMMIT; PRAGMA query_only=ON');
 c.sqlite3_limit(db.pointer,c.SQLITE_LIMIT_LENGTH,2000000);
 c.sqlite3_limit(db.pointer,c.SQLITE_LIMIT_COLUMN,256);
 c.sqlite3_limit(db.pointer,c.SQLITE_LIMIT_VARIABLE_NUMBER,0);
 const names=new Set(tables.map(t=>t.name.toLowerCase()));
 const rc=c.sqlite3_set_authorizer(db.pointer,(_,op,a,b)=>{
 if(op===c.SQLITE_SELECT||op===c.SQLITE_RECURSIVE)return c.SQLITE_OK;
 if(op===c.SQLITE_READ){const n=String(a).toLowerCase();return names.has(n)||!/^(sqlite_|pragma_)/.test(n)?c.SQLITE_OK:c.SQLITE_DENY}   // tables cochées + CTE (récursives comprises) ; catalogue interne et fonctions PRAGMA refusés
 if(op===c.SQLITE_FUNCTION&&!/^(load_extension|readfile|writefile|fts3_tokenizer|sqlite_.*)$/i.test(b))return c.SQLITE_OK;
 return c.SQLITE_DENY;
 },0);
 if(rc)fail('Contrôle de lecture indisponible.');
 const st=db.prepare(sql);
 try{
 if(!c.sqlite3_stmt_readonly(st.pointer)||!st.columnCount||st.parameterCount||sql.slice(c.sqlite3_sql(st.pointer).length).trim())fail('Exécutez un seul SELECT sans paramètres.');
 const columns=st.getColumnNames([]),rows=[];let size=0,cut=false;
 while(st.step()){
  if(rows.length>=5000){cut=true;break}
  const row=st.get([]).map(v=>typeof v==='bigint'?String(v):v instanceof Uint8Array?'[BLOB '+v.length+' octets]':v);
  size+=JSON.stringify(row).length;
  if(size>4000000){cut=true;break}
  rows.push(row);
 }
 postMessage({columns,rows,cut,types});
 }finally{st.finalize()}
 }finally{db.close()}
 }catch(e){postMessage({error:e.message||'Erreur SQLite'})}
};
