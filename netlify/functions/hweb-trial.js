/* HelpNaud H-Web — règles de l'essai gratuit « Découverte » (module pur, sans accès réseau : testable).
 * Calendrier par défaut : jour 1 début (1re création d'un site) · rappels aux jours 16, 23, 29 (J-14, J-7, J-1)
 * · jour 30 expiration + délai de grâce de 7 jours (le site reste en ligne, plus de création ni de publication)
 * · jour 37 dépublication automatique (contenu et versions conservés) · conservation 90 jours après l'expiration, sans suppression automatique.
 * Le propriétaire et les formules payantes ne sont jamais concernés. Fichier : netlify/functions/hweb-trial.js */
'use strict';
const crypto = require('crypto');
const DAY = 86400000;
const DEFAULTS = { trial_enabled: true, trial_days: 30, grace_days: 7, reminder_days: [14, 7, 1], retention_days: 90 };
const BOUNDS = { trial_days: [1, 365], grace_days: [0, 90], retention_days: [0, 3650] };

function readSettings(rows) {
  const o = Object.assign({}, DEFAULTS, { reminder_days: DEFAULTS.reminder_days.slice() });
  (rows || []).forEach(r => { if (r && r.key in DEFAULTS && r.value !== null && r.value !== undefined) o[r.key] = r.value; });
  o.trial_enabled = o.trial_enabled !== false && o.trial_enabled !== 'false';
  for (const k of Object.keys(BOUNDS)) { const n = Number(o[k]); o[k] = Number.isFinite(n) ? Math.min(BOUNDS[k][1], Math.max(BOUNDS[k][0], Math.floor(n))) : DEFAULTS[k]; }
  o.reminder_days = (Array.isArray(o.reminder_days) ? o.reminder_days : DEFAULTS.reminder_days).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n < o.trial_days).sort((a, b) => b - a).slice(0, 6);
  return o;
}
function checkSetting(key, value) {
  if (key === 'trial_enabled') { if (typeof value !== 'boolean') return null; return { ok: value }; }
  if (key in BOUNDS) { const n = Number(value); if (!Number.isInteger(n) || n < BOUNDS[key][0] || n > BOUNDS[key][1]) return null; return { ok: n }; }
  if (key === 'reminder_days') { if (!Array.isArray(value) || value.length > 6) return null; const a = value.map(Number); if (!a.every(n => Number.isInteger(n) && n >= 1 && n <= 365)) return null; return { ok: a.sort((x, y) => y - x) }; }
  return null;
}
/* Situation d'un essai à l'instant now. started / extendedUntil en ms (ou null). */
function status(now, startedMs, extendedUntilMs, set) {
  const s = set || DEFAULTS;
  if (!s.trial_enabled || !startedMs) return { phase: 'none' };
  let expiry = startedMs + s.trial_days * DAY;
  if (extendedUntilMs && extendedUntilMs > expiry) expiry = extendedUntilMs;
  const graceEnd = expiry + s.grace_days * DAY, retentionEnd = expiry + s.retention_days * DAY;
  const phase = now < expiry ? 'active' : now < graceEnd ? 'grace' : 'expired';
  return { phase, startedMs, expiry, graceEnd, retentionEnd, daysLeft: Math.max(0, Math.ceil((expiry - now) / DAY)), graceDaysLeft: Math.max(0, Math.ceil((graceEnd - now) / DAY)), retentionDaysLeft: Math.max(0, Math.ceil((retentionEnd - now) / DAY)) };
}
/* Rappels à envoyer : le plus avancé non envoyé, jamais plusieurs d'un coup (ex. compte inactif revenu tard). */
function dueReminder(now, st, sent, set) {
  if (!st || st.phase !== 'active') return null;
  const left = Math.ceil((st.expiry - now) / DAY), days = (set || DEFAULTS).reminder_days;
  const due = days.filter(d => left <= d && !(sent && sent[String(d)]));
  if (!due.length) return null;
  const pick = Math.min.apply(null, due);   // le plus proche de l'expiration
  return { day: pick, daysLeft: left, skip: due.filter(d => d !== pick) };
}
/* Empreinte du courriel normalisé : « a.b+x@gmail.com » = « ab@gmail.com ». */
function emailKey(email) {
  let e = String(email || '').trim().toLowerCase(); const at = e.lastIndexOf('@'); if (at < 1) return null;
  let local = e.slice(0, at), dom = e.slice(at + 1);
  local = local.split('+')[0];
  if (dom === 'googlemail.com') dom = 'gmail.com';
  if (dom === 'gmail.com') local = local.replace(/\./g, '');
  if (!local) return null;
  return crypto.createHash('sha256').update(local + '@' + dom + ':' + (process.env.HSEC_SALT || 'hn')).digest('hex').slice(0, 40);
}
const fmt = ms => new Date(ms).toLocaleDateString('fr-CA', { timeZone: 'America/Toronto', year: 'numeric', month: 'long', day: 'numeric' });
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/* Courriels (français). kind : reminder | expired | suspended */
function mail(kind, st, extra, site) {
  site = site || 'https://helpnaud.ai';
  const link = site + '/#hweb-sites', logo = site + '/apple-touch-icon.png';
  let subject, lines;
  if (kind === 'reminder') {
    subject = 'Votre période Découverte H‑Web se termine dans ' + extra.daysLeft + (extra.daysLeft > 1 ? ' jours' : ' jour');
    lines = ['Votre période Découverte gratuite de HelpNaud H‑Web prend fin le ' + fmt(st.expiry) + '.', 'Pour garder votre site en ligne et continuer à publier, choisissez un abonnement HelpNaud admissible. Aucun prélèvement n’aura lieu sans votre accord explicite.', 'Vous pouvez aussi télécharger votre site à tout moment.'];
  } else if (kind === 'expired') {
    subject = 'Votre période Découverte H‑Web est terminée';
    lines = ['Votre période Découverte s’est terminée le ' + fmt(st.expiry) + '.', 'Votre site reste en ligne jusqu’au ' + fmt(st.graceEnd) + ' (délai de grâce). Après cette date, il sera mis hors ligne ; vos brouillons et vos versions seront conservés et le site reviendra dès que vous aurez un abonnement.'];
  } else {
    subject = 'Votre site H‑Web a été mis hors ligne';
    lines = ['Votre période Découverte est terminée : votre site a été mis hors ligne.', 'Vos brouillons et vos versions sont conservés jusqu’au ' + fmt(st.retentionEnd) + ' au moins. Vous pouvez les modifier et les télécharger. Votre site reviendra en ligne dès que vous aurez choisi un abonnement HelpNaud admissible.'];
  }
  const text = 'Bonjour,\n\n' + lines.join('\n\n') + '\n\nGérer mes sites : ' + link + '\n\nHelpNaud — Powered by FINECIA GROUPE';
  const html = '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#1a2233;line-height:1.5"><p style="margin:0 0 10px"><img src="' + esc(logo) + '" alt="HelpNaud" width="44" height="44" style="border-radius:10px;vertical-align:middle"> <b style="font-size:17px;vertical-align:middle">HelpNaud H‑Web</b></p><p>Bonjour,</p>' + lines.map(l => '<p>' + esc(l) + '</p>').join('') + '<p><a href="' + esc(link) + '" style="display:inline-block;background:#1d3b6f;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Gérer mes sites</a></p><p style="color:#667;font-size:12px">HelpNaud — Powered by FINECIA GROUPE</p></div>';
  return { subject, text, html };
}
module.exports = { DEFAULTS, DAY, readSettings, checkSetting, status, dueReminder, emailKey, mail };
