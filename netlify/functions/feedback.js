/* HelpNaud.ai — avis des utilisateurs (Netlify Function, HTTP POST, JSON). Fichier : netlify/functions/feedback.js
 * Corps : { rating?: 1-5, reasons?: [ids], comment?: texte, email?: courriel, page?: texte }. Seuls les champs remplis sont traités.
 * Le jeton de session Supabase (en-tête Authorization) est facultatif : s'il est valide, l'avis est rattaché au compte.
 * Deux destinations : (1) table Supabase « feedback » (supabase-feedback.sql), (2) courriel à FEEDBACK_TO (défaut support@helpnaud.ai) via Resend.
 * La réponse est ok:true si au moins une des deux a réussi (aucun avis perdu) ; mail:true/false indique si le courriel est parti.
 * Variables Netlify : RESEND_API_KEY, SUPABASE_SECRET_KEY (déjà présentes), FEEDBACK_TO et INVITE_FROM (facultatives). Aucune clé n'est écrite ici. */
'use strict';
const L = require('./stripe-lib.js');
const { reply, rest } = L;
const MAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const FROM = process.env.INVITE_FROM || 'HelpNaud <noreply@helpnaud.ai>';
const TO = process.env.FEEDBACK_TO || 'support@helpnaud.ai';
const REASONS = {
  slow: 'Trop long ou trop compliqué (étapes ou questions en trop)',
  stuck: 'S’est entêté dans une approche qui ne fonctionnait pas',
  cut: 'Réponse arrêtée trop tôt',
  assume: 'A supposé des choses sans me demander',
  good: 'La démarche m’a bien convenu',
  early: 'Trop tôt pour le dire'
};
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hits = new Map();
function limited(k) { const n = Date.now(), a = (hits.get(k) || []).filter(t => n - t < 3600000); a.push(n); hits.set(k, a); return a.length > 10; }

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'method' });
  let b; try { b = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'bad_request' }); }
  const rating = Number.isInteger(b.rating) && b.rating >= 1 && b.rating <= 5 ? b.rating : null;
  const reasons = Array.isArray(b.reasons) ? Array.from(new Set(b.reasons.filter(x => typeof x === 'string' && REASONS[x]))) : [];
  const comment = typeof b.comment === 'string' ? b.comment.trim().slice(0, 2000) : '';
  let email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (email && (!MAIL.test(email) || email.length > 254)) return reply(400, { error: 'bad_email', message: 'Adresse courriel invalide.' });
  const page = typeof b.page === 'string' ? b.page.replace(/[^\w\-./ ]/g, '').slice(0, 60) : '';
  if (rating == null && !reasons.length && !comment) return reply(400, { error: 'empty', message: 'Ajoutez une note, une case cochée ou un commentaire.' });

  const ip = (event.headers && (event.headers['x-nf-client-connection-ip'] || event.headers['x-forwarded-for'])) || 'anon';
  let user = null;
  const auth = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  const token = /^Bearer\s+(.+)$/i.exec(auth) ? RegExp.$1.trim() : '';
  if (token && L.SB_SECRET) { try { user = await L.userFromToken(token); } catch (e) { user = null; } }
  if (limited(user ? user.id : String(ip).split(',')[0].trim())) return reply(429, { error: 'rate', message: 'Trop d’avis envoyés : réessayez plus tard.' });

  let saved = false, mailed = false;
  if (L.SB_SECRET) {
    try {
      const row = { rating, reasons, comment: comment || null, contact_email: email || null, user_id: user ? user.id : null, page: page || null };
      await rest('POST', 'feedback', row, { Prefer: 'return=minimal' });
      saved = true;
    } catch (e) { console.error('feedback save', e && e.message, e && e.detail); }
  }
  const key = process.env.RESEND_API_KEY || '';
  if (key) {
    try {
      const lines = [];
      if (rating != null) lines.push('Note : ' + rating + ' / 5');
      if (reasons.length) lines.push('Réponses cochées :\n- ' + reasons.map(r => REASONS[r]).join('\n- '));
      if (comment) lines.push('Commentaire :\n' + comment);
      if (email) lines.push('À recontacter : ' + email);
      if (user && user.email) lines.push('Compte : ' + user.email);
      if (page) lines.push('Page : ' + page);
      const text = lines.join('\n\n');
      const html = '<div style="font-family:Arial,sans-serif;color:#1a2233;line-height:1.5;max-width:560px">' + lines.map(l => '<p style="white-space:pre-wrap;margin:0 0 12px">' + esc(l) + '</p>').join('') + '</div>';
      const payload = { from: FROM, to: [TO], subject: 'Avis HelpNaud' + (rating != null ? ' — ' + rating + '/5' : ''), text, html };
      if (email) payload.reply_to = email;
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (r.ok) mailed = true; else console.error('resend', r.status, (await r.text().catch(() => '')).slice(0, 300));
    } catch (e) { console.error('feedback mail', e && e.message); }
  }
  if (!saved && !mailed) return reply(502, { error: 'send_failed', message: 'L’avis n’a pas pu être envoyé. Vos réponses sont conservées : réessayez.' });
  return reply(200, { ok: true, saved, mail: mailed });
};
