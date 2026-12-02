/* HelpNaud.ai — briefing quotidien par courriel : logique commune (aucune clé dans ce fichier). */
'use strict';
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FROM = process.env.INVITE_FROM || 'HelpNaud <noreply@helpnaud.ai>';
const YMD = /^\d{4}-\d{2}-\d{2}$/, HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/* Échéance à l'heure:minute choisie : vrai pendant les 10 minutes qui suivent (la planification passe toutes les 5 minutes). */
function dueNow(lp, hour, minute) { const d = (lp.hour * 60 + lp.minute) - (hour * 60 + (minute || 0)); return d >= 0 && d < 10; }

/* Date (AAAA-MM-JJ) et heure locales dans un fuseau IANA ; null si le fuseau est invalide. */
function localParts(tz, d) {
  try {
    const p = {}; new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d || new Date()).forEach(x => { p[x.type] = x.value; });
    return { ymd: p.year + '-' + p.month + '-' + p.day, hour: parseInt(p.hour, 10), minute: parseInt(p.minute, 10) };
  } catch (e) { return null; }
}
function addDays(ymd, n) { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function longDate(ymd) { return new Date(ymd + 'T12:00:00Z').toLocaleDateString('fr-CA', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }); }

/* Nettoie la liste de tâches reçue du navigateur (jamais de confiance au client). */
function cleanTasks(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, 80).map(t => t && ({
    titre: String(t.titre || '').replace(/[\r\n]+/g, ' ').slice(0, 120).trim(),
    date: YMD.test(String(t.date || '')) ? t.date : '', heure: HM.test(String(t.heure || '')) ? t.heure : null, fait: !!t.fait
  })).filter(t => t && t.titre && t.date && !t.fait);
}

/* Construit le courriel. incidents = nombre d’incidents critiques ouverts. Retourne null s’il n’y a rien à signaler. */
function build(tasks, tz, now, incidents, opts) {
  opts = opts || {};
  const lp = localParts(tz, now); if (!lp) return null;
  const today = lp.ymd, soon = addDays(today, 3);
  const late = tasks.filter(t => t.date < today), now0 = tasks.filter(t => t.date === today), next = tasks.filter(t => t.date > today && t.date <= soon);
  const by = (a, b) => (a.date + (a.heure || '')).localeCompare(b.date + (b.heure || ''));
  [late, now0, next].forEach(l => l.sort(by));
  const inc = Math.max(0, incidents | 0);
  if (!late.length && !now0.length && !next.length && !inc && !opts.force) return null;
  const line = (t, withDate) => '• ' + t.titre + (withDate ? ' — ' + longDate(t.date) : '') + (t.heure ? ' à ' + t.heure : '');
  const sec = (title, list, wd) => list.length ? { title, items: list.map(t => line(t, wd)) } : null;
  const secs = [
    inc ? { title: 'Cybersécurité', items: ['• ' + inc + (inc > 1 ? ' incidents critiques ouverts' : ' incident critique ouvert') + ' dans le registre d’Agent Cybersec'] } : null,
    sec('En retard', late, true), sec('Aujourd’hui', now0, false), sec('Dans les 3 prochains jours', next, true)
  ].filter(Boolean);
  if (!secs.length) secs.push({ title: 'Aujourd’hui', items: ['• Rien d’urgent pour le moment.'] });
  const subject = 'Votre briefing HelpNaud — ' + longDate(today);
  const foot = 'Pour arrêter ce courriel : HelpNaud › Tâches planifiées › Briefing quotidien par courriel.';
  const text = 'Bonjour,\n\nVoici votre briefing du ' + longDate(today) + '.\n\n' + secs.map(s => s.title + '\n' + s.items.join('\n')).join('\n\n') + '\n\n' + foot + '\n\nHelpNaud — Powered by FINECIA GROUPE';
  const html = '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#1a2233;line-height:1.5"><h2 style="margin:0 0 4px">Votre briefing HelpNaud</h2><p style="margin:0 0 14px;color:#667">' + esc(longDate(today)) + '</p>' +
    secs.map(s => '<h3 style="margin:16px 0 4px;font-size:15px">' + esc(s.title) + '</h3><ul style="margin:0;padding-left:18px">' + s.items.map(i => '<li>' + esc(i.replace(/^• /, '')) + '</li>').join('') + '</ul>').join('') +
    '<p style="margin:22px 0 0"><a href="' + esc(opts.site || 'https://helpnaud.ai') + '/" style="display:inline-block;background:#12285a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Ouvrir HelpNaud</a></p>' +
    '<p style="color:#667;font-size:12px;margin-top:16px">' + esc(foot) + '<br>HelpNaud — Powered by FINECIA GROUPE</p></div>';
  return { subject, text, html };
}

async function sendMail(key, to, m) {
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [to], subject: m.subject, text: m.text, html: m.html }) });
  if (!r.ok) { const d = await r.text().catch(() => ''); const e = new Error('resend ' + r.status); e.detail = d.slice(0, 300); throw e; }
}
module.exports = { dueNow, localParts, addDays, cleanTasks, build, sendMail, YMD, HM };
