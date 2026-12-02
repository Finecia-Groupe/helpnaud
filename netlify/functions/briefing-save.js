/* HelpNaud.ai — enregistre les préférences du briefing quotidien (Netlify Function, POST, JSON). Fichier : netlify/functions/briefing-save.js
 * Corps : { action: 'save' | 'off' | 'test', hour: 0-23, tz: 'America/Toronto', tasks: [{titre,date,heure,fait}] }
 * Le navigateur envoie le jeton de session Supabase (Authorization: Bearer …). Le courriel est TOUJOURS celui du compte connecté.
 * Variables Netlify : RESEND_API_KEY, SUPABASE_SECRET_KEY (déjà présentes), SITE_URL, INVITE_FROM (facultatives). Aucune clé dans ce fichier. */
'use strict';
const L = require('./stripe-lib.js'), B = require('./briefing-lib.js');
const { reply, rest, eq } = L;
const tests = new Map();
function limited(id) { const n = Date.now(), a = (tests.get(id) || []).filter(t => n - t < 3600000); a.push(n); tests.set(id, a); return a.length > 5; }

async function criticalIncidents(userId) {
  try {
    const m = await rest('GET', 'ops_members?user_id=eq.' + eq(userId) + '&active=eq.true&select=org_id', null);
    const ids = (m || []).map(x => x.org_id).filter(Boolean).slice(0, 20); if (!ids.length) return 0;
    const r = await rest('GET', 'cyber_incidents?org_id=in.(' + ids.map(eq).join(',') + ')&sev=eq.critique&status=in.(nouveau,%22en%20analyse%22,confin%C3%A9)&select=id', null);
    return (r || []).length;
  } catch (e) { return 0; }
}
exports.criticalIncidents = criticalIncidents;

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'method' });
  if (!L.SB_SECRET) return reply(503, { error: 'not_configured', message: 'Le briefing par courriel n’est pas encore configuré sur le serveur.' });
  let body; try { body = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'bad_request' }); }
  const auth = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  const token = /^Bearer\s+(.+)$/i.exec(auth) ? RegExp.$1.trim() : '';
  if (!token) return reply(401, { error: 'auth', message: 'Connectez-vous pour recevoir le briefing par courriel.' });
  try {
    const user = await L.userFromToken(token);
    if (!user) return reply(401, { error: 'auth', message: 'Session expirée : reconnectez-vous.' });
    const action = String(body.action || 'save');
    if (action === 'off') {
      await rest('PATCH', 'briefing_prefs?user_id=eq.' + eq(user.id), { enabled: false }, { Prefer: 'return=minimal' });
      return reply(200, { ok: true, enabled: false });
    }
    const hour = parseInt(body.hour, 10), minute = body.minute == null ? 0 : parseInt(body.minute, 10), tz = String(body.tz || '');
    if (!(hour >= 0 && hour <= 23) || !(minute >= 0 && minute <= 59) || !B.localParts(tz)) return reply(400, { error: 'bad_request', message: 'Heure ou fuseau horaire invalide.' });
    const tasks = B.cleanTasks(body.tasks);
    if (action === 'test') {
      const key = process.env.RESEND_API_KEY || '';
      if (!key) return reply(503, { error: 'not_configured', message: 'L’envoi de courriels n’est pas encore configuré sur le serveur.' });
      if (limited(user.id)) return reply(429, { error: 'rate', message: 'Trop d’essais : réessayez dans une heure.' });
      const m = B.build(tasks, tz, new Date(), await criticalIncidents(user.id), { force: true, site: L.SITE });
      await B.sendMail(key, user.email, m);
      return reply(200, { ok: true, email: user.email });
    }
    await rest('POST', 'briefing_prefs?on_conflict=user_id', { user_id: user.id, email: user.email, enabled: true, hour, minute, tz, snapshot: tasks, snapshot_at: new Date().toISOString() },
      { Prefer: 'resolution=merge-duplicates,return=minimal' });
    return reply(200, { ok: true, enabled: true, hour, minute, email: user.email });
  } catch (e) {
    console.error('briefing-save', e.message, e.detail || '');
    return reply(502, { error: 'failed', message: 'Briefing indisponible pour le moment. Réessayez plus tard.' });
  }
};
