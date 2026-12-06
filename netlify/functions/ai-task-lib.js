/* HelpNaud.ai — tâches planifiées exécutées par l'IA (briefing quotidien) : logique commune. Aucune clé dans ce fichier.
 * Variables Netlify : ANTHROPIC_API_KEY, SUPABASE_SECRET_KEY, RESEND_API_KEY, AI_TASK_SECRET (nouvelle : chaîne secrète au choix),
 *                     AI_TASK_MODEL (facultative, défaut claude-sonnet-5-5), AI_COST_TASK (facultative, crédits par exécution, défaut 4). */
'use strict';
const L = require('./stripe-lib.js'), B = require('./briefing-lib.js');
const { rest, eq } = L;
const MODEL = process.env.AI_TASK_MODEL || 'claude-sonnet-5-5';
const COST = Number(process.env.AI_COST_TASK) || 4;
const PRICE = (function () { const p = { 'claude-haiku-5-5': [0.10, 0.50], 'claude-sonnet-5-5': [2, 10], 'claude-opus-5-5': [4, 20] }; try { Object.assign(p, JSON.parse(process.env.AI_PRICES || '{}')); } catch (e) {} return p; })();
const SEARCH_MICRO = 10000;
const costMicro = (m, i, o) => { const p = PRICE[m] || [3, 15]; return Math.ceil((i || 0) * p[0] + (o || 0) * p[1]); };

function weekday(tz, d) { try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(d || new Date()); } catch (e) { return ''; } }
/* La tâche est-elle due à cet instant ? (heure choisie dans son fuseau, jours ouvrables si demandé, pas déjà exécutée aujourd'hui) */
function isDue(t, now) {
  const lp = B.localParts(t.tz, now); if (!lp || !t.enabled) return null;
  if (!B.dueNow(lp, t.hour, t.minute) || t.last_run === lp.ymd) return null;
  if (t.weekdays_only && /^(Sat|Sun)$/.test(weekday(t.tz, now))) return null;
  return lp;
}
const cleanTopics = s => String(s || '').replace(/[\r\n]+/g, ' ').replace(/[<>]/g, '').trim().slice(0, 300);
const longDate = ymd => new Date(ymd + 'T12:00:00Z').toLocaleDateString('fr-CA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

function prompt(task, ymd) {
  const system = 'Tu rédiges le briefing quotidien d’une personne qui utilise HelpNaud (finances, conformité et cybersécurité pour petites organisations au Québec et au Canada). ' +
    'Utilise la recherche web : seulement des sources publiques ; privilégie les sources officielles (gouvernements du Canada et du Québec, Agence du revenu du Canada, Revenu Québec, Centre canadien pour la cybersécurité, CISA, ANSSI, NIST, MITRE) puis les grands médias. Quand une page officielle existe sur le sujet (canada.ca, quebec.ca, revenuquebec.ca, cisa.gov, cyber.gc.ca, nist.gov, mitre.org, ssi.gouv.fr), cite-la en priorité comme source plutôt qu’un article de presse ; sinon indique clairement qu’aucune source officielle n’a été trouvée. ' +
    'Format : « À retenir » puis 3 à 5 points au maximum, chacun avec un titre court en **gras**, une ou deux phrases et la date de la source. 250 mots au plus, sans tableau. ' +
    'N’invente rien : si rien de notable n’est trouvé sur un sujet, dis-le en une phrase. Écris en français. Ne donne pas de conseil juridique, fiscal ou financier personnalisé.';
  const user = 'Date du jour : ' + longDate(ymd) + '.\nSujets à suivre : ' + (cleanTopics(task.topics) || 'actualités financières et fiscales, cybersécurité, réglementation pour les petites organisations') + '.';
  return { system, user };
}

/* Extrait texte, sources (citations puis résultats de recherche) et usage d'une réponse Anthropic. */
function parseAnswer(j) {
  const blocks = (j && j.content) || [], src = new Map(); let text = '';
  const add = (u, t) => { if (/^https?:\/\//i.test(u || '') && !src.has(u) && src.size < 12) src.set(u, String(t || u).slice(0, 160)); };
  blocks.forEach(b => {
    if (b.type === 'text') { text += b.text || ''; (b.citations || []).forEach(c => add(c.url, c.title)); }
  });
  if (!src.size) blocks.forEach(b => { if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) b.content.forEach(r => add(r.url, r.title)); });
  const u = (j && j.usage) || {};
  return { text: text.trim(), sources: Array.from(src, ([url, title]) => ({ url, title })), tin: u.input_tokens || 0, tout: u.output_tokens || 0, searches: (u.server_tool_use && u.server_tool_use.web_search_requests) || 0 };
}

async function finish(runId, patch) {
  await rest('PATCH', 'ai_task_runs?id=eq.' + eq(runId), Object.assign({ finished_at: new Date().toISOString() }, patch), { Prefer: 'return=minimal' });
}
const RESERVE_MSG = {
  quota: 'Crédits IA épuisés pour ce mois : la tâche n’a pas été exécutée.', budget: 'Limite d’utilisation mensuelle atteinte pour votre forfait : tâche non exécutée.',
  pool_quota: 'Crédits IA communs de l’équipe épuisés : tâche non exécutée.', pool_budget: 'Budget IA commun de l’équipe atteint : tâche non exécutée.',
  member_quota: 'Quota IA individuel atteint : tâche non exécutée.', not_member: 'Compte HelpNaud requis.', suspended: 'Compte suspendu.'
};

/* Exécute une tâche (appelée par la fonction « background », jusqu’à 15 minutes). Ne lève jamais d’exception. */
async function execute(runId) {
  const t0 = Date.now();
  let run = null, task = null, reserved = false;
  const uid = () => run.user_id;
  try {
    run = ((await rest('GET', 'ai_task_runs?id=eq.' + eq(runId) + '&select=*', null)) || [])[0];
    if (!run || run.status !== 'running') return { skipped: true };
    task = ((await rest('GET', 'ai_tasks?id=eq.' + eq(run.task_id) + '&select=*', null)) || [])[0];
    if (!task) { await finish(runId, { status: 'error', error: 'Tâche introuvable.', duration_ms: Date.now() - t0 }); return {}; }
    const key = process.env.ANTHROPIC_API_KEY || '';
    if (!key) { await finish(runId, { status: 'error', error: 'Service IA non configuré sur le serveur.', duration_ms: Date.now() - t0 }); return {}; }
    // plafond global : même règle que l'assistant (comptes gratuits suspendus à 90 % du plafond souple)
    try {
      const soft = Number(process.env.AI_GLOBAL_BUDGET_USD || 100) * 1000000, hard = Number(process.env.AI_HARD_BUDGET_USD || 0) * 1000000 || soft * 3;
      const spent = Number(await L.rpc('svc_ai_global_cost', {}));
      if (isFinite(spent) && soft > 0) {
        let stop = spent >= hard;
        if (!stop && spent >= soft * 0.9) { let cls = 'paid'; try { cls = String(await L.rpc('svc_ai_caller_class', { p_uid: uid() })) || 'paid'; } catch (e) { cls = 'free'; } stop = cls === 'free'; }
        if (stop) { await finish(runId, { status: 'skipped', error: 'Service IA momentanément suspendu (forte demande ce mois-ci) : tâche non exécutée.', duration_ms: Date.now() - t0 }); return {}; }
      }
    } catch (e) { /* plafonds par compte toujours actifs */ }
    let r; try { r = await L.rpc('svc_ai_reserve', { p_uid: uid(), p_cost: COST }); } catch (e) { await finish(runId, { status: 'error', error: 'Compteur de crédits indisponible.', duration_ms: Date.now() - t0 }); return {}; }
    if (!r || r.ok !== true) { await finish(runId, { status: 'skipped', error: RESERVE_MSG[r && r.error] || 'Demande refusée.', duration_ms: Date.now() - t0 }); return {}; }
    reserved = true;
    const lp = B.localParts(task.tz) || { ymd: new Date().toISOString().slice(0, 10) }, p = prompt(task, lp.ymd);
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 170000);
    const msgs = [{ role: 'user', content: p.user }], agg = { text: '', src: new Map(), tin: 0, tout: 0, searches: 0 };
    let last = null;
    try {
      // La recherche web peut interrompre le tour (stop_reason « pause_turn ») : on renvoie le contenu et on laisse l'IA continuer (4 passes au plus).
      for (let i = 0; i < 4; i++) {
        const resp = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: ctl.signal, headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
          body: JSON.stringify({ model: MODEL, max_tokens: 2400, system: p.system, ...(/^claude-[a-z]+-5/.test(MODEL) ? { thinking: { type: 'between_tools' }, output_config: { effort: 'low' } } : {}), messages: msgs, tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 4 }] }) });
        const j = await resp.json().catch(() => null);
        if (!resp.ok || !j) throw Object.assign(new Error('anthropic ' + resp.status), { detail: JSON.stringify(j || '').slice(0, 300) });
        const a1 = parseAnswer(j); last = j;
        agg.tin += a1.tin; agg.tout += a1.tout; agg.searches += a1.searches; a1.sources.forEach(x => { if (agg.src.size < 12) agg.src.set(x.url, x.title); });
        if (a1.text) agg.text = a1.text;
        if (j.stop_reason === 'pause_turn') { msgs.push({ role: 'assistant', content: j.content }); continue; }
        break;
      }
    } finally { clearTimeout(timer); }
    const a = { text: agg.text, sources: Array.from(agg.src, ([url, title]) => ({ url, title })), tin: agg.tin, tout: agg.tout, searches: agg.searches };
    if (!a.text) throw Object.assign(new Error('réponse vide'), { detail: 'stop_reason=' + (last && last.stop_reason) + ' blocs=' + ((last && last.content) || []).map(b => b.type).join(',') + ' sorties=' + agg.tout });
    try { await L.rpc('svc_ai_charge', { p_uid: uid(), p_micro: costMicro(MODEL, a.tin, a.tout) + a.searches * SEARCH_MICRO }); } catch (e) {}
    try { await L.rpc('svc_ai_log', { p_uid: uid(), p_tier: 'mediane', p_cost: COST, p_model: MODEL, p_in: a.tin, p_out: a.tout, p_ok: true }); } catch (e) {}
    await finish(runId, { status: 'ok', result: a.text.slice(0, 8000), sources: a.sources, searches: a.searches, credits: COST, duration_ms: Date.now() - t0 });
    if (task.notify && task.email) {
      try {
        const key2 = process.env.RESEND_API_KEY || '';
        if (key2) {
          const cap = x => x.charAt(0).toUpperCase() + x.slice(1);
          let hm = ''; try { hm = new Date().toLocaleTimeString('fr-CA', { timeZone: task.tz, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).replace(/[\u202f\u00a0:]/g, ' ').replace(/^(\d+) (\d+)$/, '$1 h $2'); } catch (e) {}
          const d = cap(longDate(lp.ymd)) + (hm ? ' à ' + hm : ''), link = L.SITE + '/';
          await B.sendMail(key2, task.email, { subject: 'Votre briefing IA HelpNaud est prêt — ' + d,
            text: 'Bonjour,\n\nVotre briefing IA du ' + d + ' est prêt. Ouvrez HelpNaud › Tâches planifiées pour le lire, avec ses sources.\n\n' + link + '\n\nHelpNaud — Powered by FINECIA GROUPE',
            html: '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#1a2233;line-height:1.5"><h2 style="margin:0 0 8px">Votre briefing IA est prêt</h2><p>Le briefing du ' + d + ' est disponible dans HelpNaud, avec ses sources.</p><p><a href="' + link + '" style="display:inline-block;background:#12285a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Lire le briefing</a></p><p style="color:#667;font-size:12px">Tâches planifiées › Briefing IA. HelpNaud — Powered by FINECIA GROUPE</p></div>' });
          await rest('PATCH', 'ai_task_runs?id=eq.' + eq(runId), { notified: true }, { Prefer: 'return=minimal' });
        }
      } catch (e) { console.error('ai-task notify', e.message); }
    }
    return { ok: true };
  } catch (e) {
    console.error('ai-task-exec', runId, e.message, e.detail || '');
    if (reserved && run) { try { await L.rpc('svc_ai_refund', { p_uid: uid(), p_cost: COST }); } catch (e2) {} try { await L.rpc('svc_ai_log', { p_uid: uid(), p_tier: 'mediane', p_cost: COST, p_model: MODEL, p_in: 0, p_out: 0, p_ok: false }); } catch (e3) {} }
    try { await finish(runId, { status: 'error', error: reserved ? 'L’exécution a échoué ; les crédits ont été remboursés.' : 'L’exécution a échoué.', duration_ms: Date.now() - t0 }); } catch (e4) {}
    return { error: true };
  }
}

/* Déclenche la fonction « background » (réponse 202 immédiate ; l'exécution continue jusqu'à 15 minutes). */
async function trigger(runId) {
  const secret = process.env.AI_TASK_SECRET || '';
  const r = await fetch(L.SITE + '/.netlify/functions/ai-task-exec-background', { method: 'POST', headers: { 'content-type': 'application/json', 'x-task-secret': secret }, body: JSON.stringify({ run_id: runId }) });
  return r.status === 202 || r.ok;
}
module.exports = { COST, isDue, cleanTopics, parseAnswer, prompt, execute, trigger, weekday };
