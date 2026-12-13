/* HelpNaud.ai — exécution d'une demande IA longue (Netlify BACKGROUND function : le suffixe « -background » est obligatoire ; jusqu'à 15 min).
 * Lancée par la fonction « ai » (demande complexe, ou demande rapide arrivée à son délai) avec l'en-tête x-task-secret = AI_TASK_SECRET.
 * Elle charge la demande enregistrée dans ai_jobs, la traite avec EXACTEMENT la même logique que « ai » (réservation, remboursement, journal :
 * un seul débit), puis enregistre la réponse dans ai_jobs. Aucune clé dans ce fichier. Variables : celles de « ai » + AI_TASK_SECRET. */
'use strict';
const ai = require('./ai.js');
const SB_URL = (process.env.SUPABASE_URL || 'https://elzdsyfxpeqnrhlxbgbk.supabase.co').replace(/\/+$/, '');
const SB_SECRET = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function hdr(extra) { const h = { 'Content-Type': 'application/json', apikey: SB_SECRET }; if (!SB_SECRET.startsWith('sb_secret_')) h.Authorization = 'Bearer ' + SB_SECRET; return Object.assign(h, extra || {}); }
async function patch(id, filter, data) {
  const r = await fetch(SB_URL + '/rest/v1/ai_jobs?id=eq.' + id + (filter || ''), { method: 'PATCH', headers: hdr({ Prefer: 'return=representation' }), body: JSON.stringify(data) });
  if (!r.ok) throw new Error('patch ' + r.status);
  return r.json();
}
const SPACE_OF = { assistant: 'chat', 'cowork-discuss': 'cowork', hstat: 'consult' };
async function appendConv(job, id, text) {
  const c = job.ctx, space = c && SPACE_OF[c.scope];
  if (!space || !c.convId || !text) return false;
  const r = await fetch(SB_URL + '/rest/v1/rpc/svc_sync_append', { method: 'POST', headers: hdr(), body: JSON.stringify({ p_uid: job.user_id, p_space: space, p_conv: String(c.convId), p_jid: id, p_text: text }) });
  return r.ok;
}
exports.handler = async function (event) {
  const secret = process.env.AI_TASK_SECRET || '', h = (event && event.headers) || {};
  if (!secret || (h['x-task-secret'] || '') !== secret) return { statusCode: 403, body: '' };
  let id = ''; try { id = String(JSON.parse(event.body || '{}').job_id || ''); } catch (e) {}
  if (!UUID.test(id) || !SB_SECRET) return { statusCode: 400, body: '' };
  let job = null;
  try {
    /* « queued » → « running » en une seule opération : si Netlify relance la fonction, la demande n'est jamais traitée (ni débitée) deux fois. */
    const rows = await patch(id, '&status=eq.queued', { status: 'running', started_at: new Date().toISOString() });
    job = rows && rows[0]; if (!job) return { statusCode: 200, body: '' };
    /* Texte partiel : écrit au plus toutes les 1,2 s pour que l'écran affiche la réponse au fur et à mesure (comme ChatGPT). */
    let lastW = 0, pending = null, writing = false;
    const flushP = async () => { if (writing || pending == null) return; writing = true; const txt = pending; pending = null; try { await patch(id, '&status=eq.running', { partial: txt.slice(-60000) }); } catch (e) {} writing = false; if (pending != null && Date.now() - lastW > 1200) { lastW = Date.now(); flushP(); } };
    const onPartial = (txt) => { pending = txt; if (Date.now() - lastW > 1200) { lastW = Date.now(); flushP(); } };
    /* Journal d'activité : étapes réelles (pièces jointes, recherche web, rédaction) écrites dans « steps » (colonne facultative : si absente, on l'ignore). */
    const steps = []; let stepsOk = true;
    const pushSteps = async () => { if (!stepsOk) return; try { await patch(id, '&status=eq.running', { steps: steps.slice(-12) }); } catch (e) { stepsOk = false; } };
    const onStep = (k, d) => { if (k !== 'search_done' && steps.some(x => x.k === k)) return; steps.push({ k, at: Date.now(), d: d || null }); pushSteps(); };
    const onPartial2 = (txt) => { if (!steps.some(x => x.k === 'write')) onStep('write', {}); onPartial(txt); };
    const res = await ai.run({ httpMethod: 'POST', headers: {}, body: '' }, { bg: true, uid: job.user_id, body: job.body, onPartial: onPartial2, onStep });
    let out = null; try { out = JSON.parse(res.body || '{}'); } catch (e) { out = {}; }
    const ok = res.statusCode === 200 && out && typeof out.text === 'string';
    /* La réponse rejoint la conversation côté serveur AVANT « done » : tous les appareils du compte la reçoivent, même si l'onglet d'origine est fermé. */
    if (ok) { try { await appendConv(job, id, out.text); } catch (e) { console.log('ai-job append', String(e && e.message || '').slice(0, 80)); } }
    await patch(id, '', ok ? { status: 'done', result: out, body: null, partial: null, finished_at: new Date().toISOString() }
      : { status: 'error', error: { error: out.error || ('http_' + res.statusCode), message: out.message || 'L’analyse n’a pas abouti.', credits: out.credits || null }, body: null, partial: null, finished_at: new Date().toISOString() });
    console.log('ai-job', id, ok ? 'ok' : 'erreur ' + (out && out.error), 'ms=' + (Date.now() - new Date(job.started_at).getTime()));
  } catch (e) {
    console.error('ai-job', id, e && e.message);
    try { await patch(id, '&status=in.(queued,running)', { status: 'error', error: { error: 'server', message: 'L’analyse n’a pas abouti (erreur du serveur).' }, body: null, finished_at: new Date().toISOString() }); } catch (e2) {}
  }
  return { statusCode: 200, body: '' };
};
