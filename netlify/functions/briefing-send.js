/* HelpNaud.ai — envoi planifié du briefing quotidien (Netlify scheduled function, toutes les heures). Fichier : netlify/functions/briefing-send.js
 * Planification : voir netlify-briefing.toml.txt (section [functions."briefing-send"]). Chaque heure, envoie le briefing aux personnes dont l’heure
 * choisie (dans leur fuseau) est l’heure courante et qui n’en ont pas déjà reçu un aujourd’hui. N’envoie rien s’il n’y a rien à signaler.
 * Variables Netlify : RESEND_API_KEY, SUPABASE_SECRET_KEY, BRIEFING_CRON_SECRET (facultative : appel manuel avec l’en-tête x-briefing-secret). */
'use strict';
const L = require('./stripe-lib.js'), B = require('./briefing-lib.js'), S = require('./briefing-save.js');
const { reply, rest, eq } = L;

exports.handler = async function (event) {
  const h = (event && event.headers) || {}, ua = String(h['user-agent'] || h['User-Agent'] || '');
  const secret = process.env.BRIEFING_CRON_SECRET || '';
  const ok = /netlify (clockwork|functions scheduler)/i.test(ua) || (secret && (h['x-briefing-secret'] || '') === secret);
  if (!ok) { console.error('briefing-send: appel refusé (403). user-agent=' + ua.slice(0, 80) + ' ; en-têtes reçus=' + Object.keys(h).join(',')); return reply(403, { error: 'forbidden' }); }
  const key = process.env.RESEND_API_KEY || '';
  if (!key || !L.SB_SECRET) { console.error('briefing-send: non configuré'); return reply(503, { error: 'not_configured' }); }
  const now = new Date(), stat = { vus: 0, envoyes: 0, vides: 0, erreurs: 0 };
  try {
    const rows = await rest('GET', 'briefing_prefs?enabled=eq.true&select=user_id,email,hour,minute,tz,snapshot,last_sent&limit=1000', null);
    for (const p of rows || []) {
      stat.vus++;
      const lp = B.localParts(p.tz, now);
      if (!lp || !B.dueNow(lp, p.hour, p.minute) || p.last_sent === lp.ymd) continue;
      try {
        const m = B.build(B.cleanTasks(p.snapshot), p.tz, now, await S.criticalIncidents(p.user_id), { site: L.SITE });
        if (m) { await B.sendMail(key, p.email, m); stat.envoyes++; } else stat.vides++;
        await rest('PATCH', 'briefing_prefs?user_id=eq.' + eq(p.user_id), { last_sent: lp.ymd }, { Prefer: 'return=minimal' });
      } catch (e) { stat.erreurs++; console.error('briefing-send', p.user_id, e.message, e.detail || ''); }
    }
  } catch (e) { console.error('briefing-send', e.message, e.detail || ''); return reply(502, { error: 'failed' }); }
  console.log('briefing-send', JSON.stringify(stat));
  return reply(200, stat);
};
