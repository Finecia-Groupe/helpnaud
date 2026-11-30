/* HelpNaud.ai — envoi du courriel d'invitation (Netlify Function, HTTP POST, JSON). Fichier : netlify/functions/invite-mail.js
 * Corps : { org_id, email }. Le navigateur envoie le jeton de session Supabase dans l'en-tête Authorization.
 * Le serveur vérifie lui-même : (1) l'appelant est administrateur actif de l'organisation, (2) une invitation en attente existe
 * pour ce courriel dans cette organisation. Il n'envoie jamais à une adresse qui n'a pas été invitée.
 * Variables Netlify : RESEND_API_KEY (clé Resend), SUPABASE_SECRET_KEY (déjà présente), SITE_URL (facultatif),
 *                     INVITE_FROM (facultatif, défaut « HelpNaud <noreply@helpnaud.ai> »). Aucune clé n'est écrite dans ce fichier. */
'use strict';
const L = require('./stripe-lib.js');
const { reply, rest, eq } = L;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const FROM = process.env.INVITE_FROM || 'HelpNaud <noreply@helpnaud.ai>';
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hits = new Map(), sent = new Map();
function limited(k) { const n = Date.now(), a = (hits.get(k) || []).filter(t => n - t < 3600000); a.push(n); hits.set(k, a); return a.length > 20; }

function build(org, by, role, name) {
  const link = L.SITE + '/', r = role === 'admin' ? 'administrateur' : 'employé';
  const subject = 'Invitation à rejoindre « ' + org + ' » sur HelpNaud';
  const text = (name ? 'Bonjour ' + name + ',\n\n' : 'Bonjour,\n\n') + by + ' vous invite à rejoindre l’organisation « ' + org + ' » sur HelpNaud (rôle : ' + r + ').\n\n' +
    '1. Ouvrez ' + link + ' et connectez-vous avec cette adresse courriel (créez votre compte HelpNaud au besoin).\n2. Acceptez l’invitation affichée. Elle est valable 14 jours.\n\n' +
    'Si vous ne connaissez pas cette personne, ignorez ce message.\n\nHelpNaud — Powered by FINECIA GROUPE';
  const html = '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#1a2233;line-height:1.5">' +
    '<h2 style="margin:0 0 12px">Invitation HelpNaud</h2><p>' + (name ? 'Bonjour ' + esc(name) + ',' : 'Bonjour,') + '</p>' +
    '<p><b>' + esc(by) + '</b> vous invite à rejoindre l’organisation <b>« ' + esc(org) + ' »</b> sur HelpNaud (rôle : ' + r + ').</p>' +
    '<ol><li>Connectez-vous avec cette adresse courriel (créez votre compte HelpNaud au besoin).</li><li>Acceptez l’invitation affichée. Elle est valable 14 jours.</li></ol>' +
    '<p><a href="' + esc(link) + '" style="display:inline-block;background:#12285a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Ouvrir HelpNaud</a></p>' +
    '<p style="color:#667;font-size:12px">Si vous ne connaissez pas cette personne, ignorez ce message.<br>HelpNaud — Powered by FINECIA GROUPE</p></div>';
  return { subject, text, html };
}

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'method' });
  const key = process.env.RESEND_API_KEY || '';
  if (!key || !L.SB_SECRET) return reply(503, { error: 'not_configured', message: 'L’envoi de courriels n’est pas encore configuré sur le serveur.' });
  let body; try { body = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'bad_request' }); }
  const orgId = String(body.org_id || ''), email = String(body.email || '').trim().toLowerCase();
  if (!UUID.test(orgId) || !MAIL.test(email) || email.length > 254) return reply(400, { error: 'bad_request', message: 'Courriel ou organisation invalide.' });
  const auth = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  const token = /^Bearer\s+(.+)$/i.exec(auth) ? RegExp.$1.trim() : '';
  if (!token) return reply(401, { error: 'auth', message: 'Connectez-vous pour continuer.' });
  try {
    const user = await L.userFromToken(token);
    if (!user) return reply(401, { error: 'auth', message: 'Session expirée : reconnectez-vous.' });
    if (limited(user.id)) return reply(429, { error: 'rate', message: 'Trop d’envois : réessayez plus tard.' });
    const adm = await rest('GET', 'ops_members?org_id=eq.' + eq(orgId) + '&user_id=eq.' + eq(user.id) + '&active=eq.true&role=eq.admin&select=id', null);
    if (!adm || !adm.length) return reply(403, { error: 'forbidden', message: 'Réservé à l’administrateur de l’organisation.' });
    const rows = await rest('GET', 'ops_members?org_id=eq.' + eq(orgId) + '&email=ilike.' + eq(email.replace(/[%_*]/g, '')) + '&select=name,role,user_id,active', null);
    const inv = (rows || []).filter(r => !r.user_id)[0];
    if (!inv) return reply(404, { error: 'no_invitation', message: (rows && rows.length) ? 'Cette personne a déjà rejoint l’organisation.' : 'Aucune invitation en attente pour ce courriel.' });
    const ck = orgId + '|' + email;
    if (sent.get(ck) && Date.now() - sent.get(ck) < 60000) return reply(429, { error: 'rate', message: 'Courriel déjà envoyé à l’instant : patientez une minute.' });
    const o = await rest('GET', 'ops_orgs?id=eq.' + eq(orgId) + '&select=name', null);
    const m = build((o && o[0] && o[0].name) || 'votre organisation', user.email, inv.role, inv.name || '');
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: [email], reply_to: user.email, subject: m.subject, text: m.text, html: m.html }) });
    if (!r.ok) { const d = await r.text().catch(() => ''); console.error('resend', r.status, d.slice(0, 300)); return reply(502, { error: 'mail_failed', message: 'Le courriel n’a pas pu être envoyé (service de messagerie).' }); }
    sent.set(ck, Date.now());
    return reply(200, { ok: true });
  } catch (e) {
    console.error('invite-mail', e && e.message, e && e.detail);
    return reply(500, { error: 'server', message: 'Erreur du serveur.' });
  }
};
