/* HelpNaud.ai — déclenche, toutes les 5 minutes, les tâches IA arrivées à échéance (Netlify scheduled function, ≤ 30 s : il ne fait que créer
 * l'exécution et la confier à ai-task-exec-background). Planification : voir netlify-briefing.toml.txt. */
'use strict';
const L = require('./stripe-lib.js'), T = require('./ai-task-lib.js');
const { reply, rest, eq } = L;
exports.handler = async function (event) {
  const h = (event && event.headers) || {}, ua = String(h['user-agent'] || h['User-Agent'] || ''), secret = process.env.AI_TASK_SECRET || '';
  if (!(/netlify (clockwork|functions scheduler)/i.test(ua) || (secret && h['x-task-secret'] === secret))) { console.error('ai-task-tick: appel refusé (403). user-agent=' + ua.slice(0, 80) + ' ; en-têtes reçus=' + Object.keys(h).join(',')); return reply(403, { error: 'forbidden' }); }
  console.log('ai-task-tick: démarré');
  if (!L.SB_SECRET || !secret) { console.error('ai-task-tick: non configuré'); return reply(503, { error: 'not_configured' }); }
  const now = new Date(), st = { vues: 0, lancees: 0, erreurs: 0 };
  try {
    const rows = await rest('GET', 'ai_tasks?enabled=eq.true&select=*&limit=1000', null);
    for (const t of rows || []) {
      st.vues++;
      const lp = T.isDue(t, now); if (!lp) continue;
      try {
        await rest('PATCH', 'ai_tasks?id=eq.' + eq(t.id), { last_run: lp.ymd }, { Prefer: 'return=minimal' });   // d'abord : jamais deux exécutions le même jour
        const run = await rest('POST', 'ai_task_runs', { task_id: t.id, user_id: t.user_id, trigger: 'planifiee', status: 'running' }, { Prefer: 'return=representation' });
        const id = run && run[0] && run[0].id; if (!id) throw new Error('run non créé');
        if (await T.trigger(id)) st.lancees++; else { st.erreurs++; await rest('PATCH', 'ai_task_runs?id=eq.' + eq(id), { status: 'error', error: 'Lancement impossible.', finished_at: new Date().toISOString() }, { Prefer: 'return=minimal' }); }
      } catch (e) { st.erreurs++; console.error('ai-task-tick', t.id, e.message, e.detail || ''); }
    }
  } catch (e) { console.error('ai-task-tick', e.message, e.detail || ''); return reply(502, { error: 'failed' }); }
  console.log('ai-task-tick', JSON.stringify(st));
  return reply(200, st);
};
