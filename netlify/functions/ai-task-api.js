/* HelpNaud.ai — API des tâches IA (Netlify Function, POST, JSON, jeton Supabase). Fichier : netlify/functions/ai-task-api.js
 * Actions : list | save {topics,hour,tz,weekdays_only,notify,enabled} | delete | run_now. Une tâche « briefing » par personne. */
'use strict';
const L = require('./stripe-lib.js'), B = require('./briefing-lib.js'), T = require('./ai-task-lib.js');
const { reply, rest, eq } = L;
const manual = new Map();
function limited(id) { const n = Date.now(), a = (manual.get(id) || []).filter(t => n - t < 3600000); a.push(n); manual.set(id, a); return a.length > 4; }
exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'method' });
  if (!L.SB_SECRET) return reply(503, { error: 'not_configured', message: 'Les tâches IA ne sont pas encore configurées sur le serveur.' });
  let body; try { body = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'bad_request' }); }
  const auth = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  const token = /^Bearer\s+(.+)$/i.exec(auth) ? RegExp.$1.trim() : '';
  if (!token) return reply(401, { error: 'auth', message: 'Connectez-vous pour utiliser les tâches IA.' });
  try {
    const user = await L.userFromToken(token);
    if (!user) return reply(401, { error: 'auth', message: 'Session expirée : reconnectez-vous.' });
    const uq = 'user_id=eq.' + eq(user.id), action = String(body.action || 'list');
    const getTask = async () => ((await rest('GET', 'ai_tasks?' + uq + '&kind=eq.briefing&select=*', null)) || [])[0] || null;
    if (action === 'save') {
      const hour = parseInt(body.hour, 10), minute = body.minute == null ? 0 : parseInt(body.minute, 10), tz = String(body.tz || '');
      if (!(hour >= 0 && hour <= 23) || !(minute >= 0 && minute <= 59) || !B.localParts(tz)) return reply(400, { error: 'bad_request', message: 'Heure ou fuseau horaire invalide.' });
      await rest('POST', 'ai_tasks?on_conflict=user_id,kind', { user_id: user.id, kind: 'briefing', email: user.email, topics: T.cleanTopics(body.topics), hour, minute, tz, weekdays_only: body.weekdays_only !== false, notify: !!body.notify, enabled: body.enabled !== false },
        { Prefer: 'resolution=merge-duplicates,return=minimal' });
    } else if (action === 'delete') {
      await rest('DELETE', 'ai_tasks?' + uq + '&kind=eq.briefing', null, { Prefer: 'return=minimal' });
      return reply(200, { ok: true, task: null, runs: [] });
    } else if (action === 'run_now') {
      const task = await getTask(); if (!task) return reply(404, { error: 'no_task', message: 'Enregistrez d’abord la tâche.' });
      // les réglages affichés à l’écran (sujets, courriel) s’appliquent à cette exécution et sont conservés
      if (typeof body.notify === 'boolean' || typeof body.topics === 'string') {
        const patch = {}; if (typeof body.notify === 'boolean') patch.notify = body.notify; if (typeof body.topics === 'string') patch.topics = T.cleanTopics(body.topics);
        await rest('PATCH', 'ai_tasks?id=eq.' + eq(task.id), patch, { Prefer: 'return=minimal' }); Object.assign(task, patch);
      }
      if (!process.env.AI_TASK_SECRET) return reply(503, { error: 'not_configured', message: 'Les tâches IA ne sont pas encore configurées sur le serveur.' });
      const busy = await rest('GET', 'ai_task_runs?' + uq + '&status=eq.running&started_at=gte.' + eq(new Date(Date.now() - 600000).toISOString()) + '&select=id', null);
      if (busy && busy.length) return reply(409, { error: 'busy', message: 'Une exécution est déjà en cours.' });
      if (limited(user.id)) return reply(429, { error: 'rate', message: 'Trop d’exécutions manuelles : réessayez dans une heure.' });
      const run = await rest('POST', 'ai_task_runs', { task_id: task.id, user_id: user.id, trigger: 'manuelle', status: 'running' }, { Prefer: 'return=representation' });
      const id = run && run[0] && run[0].id;
      if (!id || !(await T.trigger(id))) { if (id) await rest('PATCH', 'ai_task_runs?id=eq.' + eq(id), { status: 'error', error: 'Lancement impossible.', finished_at: new Date().toISOString() }, { Prefer: 'return=minimal' }); return reply(502, { error: 'trigger', message: 'Lancement impossible pour le moment.' }); }
    }
    const task = await getTask();
    const runs = task ? await rest('GET', 'ai_task_runs?' + uq + '&select=id,trigger,status,started_at,finished_at,duration_ms,credits,result,sources,error,notified,searches&order=started_at.desc&limit=14', null) : [];
    return reply(200, { ok: true, cost: T.COST, task: task && { topics: task.topics, hour: task.hour, minute: task.minute || 0, tz: task.tz, weekdays_only: task.weekdays_only, notify: task.notify, enabled: task.enabled, email: task.email }, runs: runs || [] });
  } catch (e) { console.error('ai-task-api', e.message, e.detail || ''); return reply(502, { error: 'failed', message: 'Tâches IA indisponibles pour le moment. Réessayez plus tard.' }); }
};
