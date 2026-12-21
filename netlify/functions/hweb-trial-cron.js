/* HelpNaud H-Web — tâche quotidienne de l'essai gratuit « Découverte » (fonction planifiée Netlify, voir netlify.toml).
 * Pour chaque compte en essai : rappels par courriel, fin d'essai (début de la grâce), dépublication après la grâce
 * (contenu et versions conservés), remise en ligne après abonnement ou prolongation. Aucune suppression automatique.
 * Variables : SUPABASE_SECRET_KEY, HWEB_CF_ACCOUNT_ID, HWEB_KV_NAMESPACE_ID, HWEB_CF_KV_TOKEN, RESEND_API_KEY, INVITE_FROM, SITE_URL. */
'use strict';
const L = require('./stripe-lib.js');
const M = require('./hweb-sites.js');
const T = require('./hweb-trial.js');
const { eq } = L;
const iso = ms => new Date(ms).toISOString();

async function sweep(deps) {
  deps = deps || {};
  const rest = deps.rest || L.rest, now = deps.now || Date.now, kv = deps.kv || M.kvAdapter(), budget = deps.budgetMs || 20000, t0 = now();
  const rpc = deps.rpc || ((n, a) => rest('POST', 'rpc/' + n, a));
  const logEvt = deps.logEvent || (async row => { try { await rest('POST', 'hweb_publish_log', row, { Prefer: 'return=minimal' }); } catch (_) {} });
  const LIB = M.makeLib({ rest, kv, rpc, now, planOf: deps.planOf, logEvt });
  const emailOf = deps.emailOf || (async uid => { const r = await fetch(L.SB_URL + '/auth/v1/admin/users/' + eq(uid), { headers: { apikey: L.SB_SECRET, Authorization: 'Bearer ' + L.SB_SECRET } }); if (!r.ok) return null; const u = await r.json().catch(() => null); return u && u.email || null; });
  const send = deps.send || (async (to, m) => {
    const key = process.env.RESEND_API_KEY || ''; if (!key || !to) return false;
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: process.env.INVITE_FROM || 'HelpNaud <noreply@helpnaud.ai>', to: [to], subject: m.subject, text: m.text, html: m.html }) });
    return r.ok;
  });
  const SITE = (process.env.SITE_URL || 'https://helpnaud.ai').replace(/\/$/, '');
  const rows = (await rest('GET', 'hweb_trial?select=*&order=checked_at.asc.nullsfirst&limit=' + (deps.limit || 300), null)) || [];
  const res = { checked: 0, reminders: 0, expiredMails: 0, suspended: 0, reactivated: 0, refreshed: 0, errors: 0 };
  for (const row of rows) {
    if (now() - t0 > budget) break;
    try {
      const uid = row.user_id; let email = null, emailTried = false;
      const mailTo = async (kind, st, extra) => { if (!emailTried) { emailTried = true; email = await emailOf(uid).catch(() => null); } return email ? send(email, T.mail(kind, st, extra, SITE)).catch(() => false) : false; };
      const rc = await LIB.reconcile(uid, null, async (kind, st) => { await mailTo(kind, st, {}); });
      res.suspended += rc.suspended; res.reactivated += rc.reactivated; res.refreshed += rc.refreshed;
      const ts = rc.ts, sent = Object.assign({}, row.reminders || {});
      if (rc.tier === 'gratuit' && ts && ts.set && ts.set.trial_enabled) {
        if (ts.phase === 'active') {
          const due = T.dueReminder(now(), ts, sent, ts.set);
          if (due && await mailTo('reminder', ts, { daysLeft: due.daysLeft })) {
            [due.day].concat(due.skip).forEach(d => { sent[String(d)] = iso(now()); });
            res.reminders++; await logEvt({ user_id: uid, project_id: 'trial', kind: 'trial_reminder', provider: null, detail: 'J-' + due.day });
          }
        } else if (ts.phase === 'grace' && !sent.expired) {
          if (await mailTo('expired', ts, {})) { sent.expired = iso(now()); res.expiredMails++; await logEvt({ user_id: uid, project_id: 'trial', kind: 'trial_expired', provider: null, detail: null }); }
        }
      }
      await rest('PATCH', 'hweb_trial?user_id=eq.' + eq(uid), { checked_at: iso(now()), reminders: sent }, { Prefer: 'return=minimal' });
      res.checked++;
    } catch (e) { res.errors++; console.error('hweb-trial-cron', row.user_id, e && e.message); }
  }
  return res;
}
exports.sweep = sweep;
exports.handler = async () => {
  try { const r = await sweep(); console.log('hweb-trial-cron', JSON.stringify(r)); return { statusCode: 200, body: JSON.stringify(r) }; }
  catch (e) { console.error('hweb-trial-cron', e && e.message); return { statusCode: 500, body: '{}' }; }
};
