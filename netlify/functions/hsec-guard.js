/* HelpNaud.ai — H-Sécurité : protections réelles côté serveur (Netlify Function, HTTP POST, JSON). Fichier : netlify/functions/hsec-guard.js
 * Actions : login · report · status · settings · alert · closeSessions.
 *  - login  : connexion « gardée » (verrouillage après N échecs, par courriel + adresse, journal, alerte de nouveau pays).
 *             Désactivée tant que la variable Netlify HSEC_LOGIN_PROXY n'est pas égale à 1 (le navigateur retombe alors sur la connexion normale).
 *  - report : après une connexion normale réussie, enregistre l'événement et détecte un pays jamais vu.
 *  - status / settings / alert / closeSessions : réservées au compte connecté (jeton Supabase vérifié côté serveur).
 * Aucun mot de passe n'est stocké ni journalisé ; courriel et adresse IP ne sont conservés que sous forme d'empreinte salée (SHA-256).
 * Courriel d'alerte (nouveau pays, verrouillage) : envoyé au courriel du compte via Resend, au plus un toutes les 30 minutes par compte ; jamais d'adresse IP dans le message.
 * Variables Netlify : SUPABASE_SECRET_KEY (déjà présente) ; HSEC_SALT (texte aléatoire, recommandé) ; HSEC_LOGIN_PROXY=1 (pour activer le verrouillage) ;
 *                     RESEND_API_KEY (déjà présente, pour les courriels d'alerte) ; INVITE_FROM (facultative). */
'use strict';
const crypto = require('crypto');
const L = require('./stripe-lib.js');
const { eq } = L;
const FROM = process.env.INVITE_FROM || 'HelpNaud <noreply@helpnaud.ai>';
const escH = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const hits = new Map();
const limited = (k, max) => { const n = Date.now(), a = (hits.get(k) || []).filter(t => n - t < 60000); a.push(n); hits.set(k, a); return a.length > (max || 30); };
class GErr extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra || {}; } }
const reply = (status, obj) => ({ statusCode: status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) });
const clamp = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const salt = () => process.env.HSEC_SALT || ('hsec:' + (L.SB_SECRET || 'dev').slice(-12));
const h256 = s => crypto.createHash('sha256').update(salt() + '|' + String(s)).digest('hex');
const hdr = (e, k) => { const h = e.headers || {}; return h[k] || h[k.toLowerCase()] || ''; };
function geo(e) {
  let c = '';
  try { const g = JSON.parse(Buffer.from(hdr(e, 'x-nf-geo'), 'base64').toString('utf8')); c = (g && g.country && (g.country.name || g.country.code)) || ''; } catch (_) {}
  if (!c) c = hdr(e, 'x-country') || '';
  return String(c).slice(0, 60);
}
const clientIp = e => String(hdr(e, 'x-nf-client-connection-ip') || String(hdr(e, 'x-forwarded-for')).split(',')[0] || 'inconnue').trim();
const norm = s => String(s || '').trim().toLowerCase();
const iso = ms => new Date(ms).toISOString();

function makeDb(rest) {
  return {
    settingsByEmail: async eh => (await rest('GET', 'hsec_settings?email_hash=eq.' + eq(eh) + '&select=*&limit=1'))[0] || null,
    settingsByUser: async uid => (await rest('GET', 'hsec_settings?user_id=eq.' + eq(uid) + '&select=*&limit=1'))[0] || null,
    upsertSettings: row => rest('POST', 'hsec_settings?on_conflict=user_id', row, { Prefer: 'resolution=merge-duplicates,return=representation' }).then(r => r && r[0]),
    event: row => rest('POST', 'hsec_events', row, { Prefer: 'return=minimal' }),
    alert: row => rest('POST', 'hsec_alerts', row, { Prefer: 'return=minimal' }),
    fails: (eh, ih, sinceMs) => rest('GET', 'hsec_events?email_hash=eq.' + eq(eh) + (ih ? '&ip_hash=eq.' + eq(ih) : '') + '&kind=eq.login_fail&created_at=gte.' + eq(iso(sinceMs)) + '&select=created_at&order=created_at.desc&limit=100'),
    events: uid => rest('GET', 'hsec_events?user_id=eq.' + eq(uid) + '&select=id,kind,country,detail,created_at&order=created_at.desc&limit=50'),
    alerts: uid => rest('GET', 'hsec_alerts?user_id=eq.' + eq(uid) + '&acked=eq.false&select=id,kind,country,created_at&order=created_at.desc&limit=20'),
    recentOk: (uid, ih, sinceMs) => rest('GET', 'hsec_events?user_id=eq.' + eq(uid) + '&ip_hash=eq.' + eq(ih) + '&kind=eq.login_ok&created_at=gte.' + eq(iso(sinceMs)) + '&select=id&limit=1'),
    alertOne: (uid, id) => rest('GET', 'hsec_alerts?id=eq.' + eq(id) + '&user_id=eq.' + eq(uid) + '&select=*&limit=1').then(r => r[0] || null),
    ack: (uid, id) => rest('PATCH', 'hsec_alerts?id=eq.' + eq(id) + '&user_id=eq.' + eq(uid), { acked: true }, { Prefer: 'return=minimal' }),
    purge: () => rest('DELETE', 'hsec_events?created_at=lt.' + eq(iso(Date.now() - 90 * 864e5)), undefined, { Prefer: 'return=minimal' })
  };
}
function alertMail(kind, country, whenIso) {
  const when = whenIso.replace('T', ' ').slice(0, 16) + ' UTC', link = L.SITE + '/';
  const what = kind === 'locked' ? 'Plusieurs essais de connexion échoués ont verrouillé temporairement votre compte HelpNaud.' : 'Une connexion à votre compte HelpNaud a eu lieu depuis un pays que nous n’avions jamais vu : ' + (country || 'inconnu') + '.';
  const subject = kind === 'locked' ? 'Alerte de sécurité HelpNaud : compte verrouillé' : 'Alerte de sécurité HelpNaud : nouveau pays de connexion';
  const text = 'Bonjour,\n\n' + what + '\nQuand : ' + when + '\n\nSi c’était vous, ouvrez H-Sécurité et choisissez « C’était moi ».\nSinon : changez votre mot de passe maintenant, puis utilisez « Fermer toutes mes sessions » dans H-Sécurité.\n' + link + '\n\nHelpNaud — Powered by FINECIA GROUPE';
  const html = '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#1a2233;line-height:1.5"><h2 style="margin:0 0 12px">Alerte de sécurité</h2><p>' + escH(what) + '</p><p><b>Quand :</b> ' + escH(when) + '</p>' +
    '<p>Si c’était vous, ouvrez <b>H-Sécurité</b> et choisissez « C’était moi ».<br>Sinon : changez votre mot de passe maintenant, puis utilisez « Fermer toutes mes sessions ».</p>' +
    '<p><a href="' + escH(link) + '" style="display:inline-block;background:#12285a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Ouvrir HelpNaud</a></p><p style="color:#667;font-size:12px">HelpNaud — Powered by FINECIA GROUPE</p></div>';
  return { subject, text, html };
}
/* Envoie le courriel d'alerte (au plus 1 / 30 min / compte). Ne lève jamais d'erreur : l'alerte reste de toute façon visible dans H-Sécurité. */
async function notifyMail(db, fetchImpl, st, to, kind, country) {
  try {
    const key = process.env.RESEND_API_KEY || '';
    if (!key || !st || st.notify_email === false || !to) return false;
    if (st.last_mail_at && Date.now() - Date.parse(st.last_mail_at) < 30 * 60000) return false;
    const m = alertMail(kind, country, iso(Date.now()));
    const r = await fetchImpl('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: FROM, to: [to], subject: m.subject, text: m.text, html: m.html }) });
    if (!r.ok) return false;
    await db.upsertSettings({ user_id: st.user_id, email_hash: st.email_hash, last_mail_at: iso(Date.now()) });
    return true;
  } catch (_) { return false; }
}
const knownList = s => (s && Array.isArray(s.known_countries)) ? s.known_countries : [];

/* Compare le pays d'une connexion réussie aux pays connus ; apprend le premier pays ; crée une alerte sinon. */
async function countryCheck(db, uid, settings, country, ih, mailFn) {
  if (!settings || !country) return false;
  const kn = knownList(settings);
  if (!kn.length) { await db.upsertSettings({ user_id: uid, email_hash: settings.email_hash, known_countries: [country], updated_at: iso(Date.now()) }); return false; }
  if (kn.some(c => norm(c) === norm(country))) return false;
  await db.event({ user_id: uid, email_hash: settings.email_hash, ip_hash: ih, country, kind: 'new_country', detail: 'Pays jamais vu' });
  if (settings.alert_new_country !== false) { await db.alert({ user_id: uid, kind: 'new_country', country, acked: false }); if (mailFn) await mailFn('new_country', country); }
  return true;
}

async function handle(event, deps) {
  deps = deps || {};
  const rest = deps.rest || L.rest, userFromToken = deps.userFromToken || L.userFromToken, fetchImpl = deps.fetch || fetch;
  const db = makeDb(rest);
  if (event.httpMethod === 'OPTIONS') return reply(204, {});
  if (event.httpMethod !== 'POST') throw new GErr(405, 'Méthode non autorisée.');
  if (!L.SB_SECRET && !deps.rest) throw new GErr(503, 'Le serveur n’est pas configuré.');
  const ip = clientIp(event), ih = h256(ip);
  if (limited(ih, 30)) throw new GErr(429, 'Trop de requêtes. Réessayez dans une minute.');
  let b; try { b = JSON.parse(event.body || '{}'); } catch (_) { throw new GErr(400, 'Requête invalide.'); }
  const action = String(b.action || '');
  const country = geo(event);

  if (action === 'login') {
    if (process.env.HSEC_LOGIN_PROXY !== '1' && !deps.forceProxy) return reply(200, { disabled: true });
    const email = norm(b.email), pw = typeof b.password === 'string' ? b.password : '';
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email) || !pw || pw.length > 1000) throw new GErr(400, 'Courriel ou mot de passe incorrect.');
    const eh = h256(email), st = await db.settingsByEmail(eh);
    const tries = clamp(st && st.tries, 2, 20, 5), lockMin = clamp(st && st.lock_minutes, 5, 1440, 15), winMin = clamp(st && st.window_minutes, 5, 1440, 15);
    const since = Date.now() - winMin * 60000;
    const [mine, all] = await Promise.all([db.fails(eh, ih, since), db.fails(eh, null, since)]);
    const lastMine = mine[0] && Date.parse(mine[0].created_at), lastAll = all[0] && Date.parse(all[0].created_at);
    const lockedPair = mine.length >= tries && lastMine && Date.now() < lastMine + lockMin * 60000;
    const lockedAcc = all.length >= tries * 4 && lastAll && Date.now() < lastAll + lockMin * 60000;
    if (lockedPair || lockedAcc) {
      const until = (lockedPair ? lastMine : lastAll) + lockMin * 60000;
      await db.event({ user_id: st && st.user_id || null, email_hash: eh, ip_hash: ih, country, kind: 'blocked', detail: 'Connexion refusée : verrouillage actif' });
      throw new GErr(429, 'Trop d’essais. Réessayez dans ' + Math.max(1, Math.ceil((until - Date.now()) / 60000)) + ' minute(s).', { locked: true });
    }
    const body = { email, password: pw }; if (b.captchaToken) body.gotrue_meta_security = { captcha_token: String(b.captchaToken).slice(0, 4000) };
    const r = await fetchImpl(L.SB_URL + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: L.SB_PUB, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const captcha = /captcha/i.test(String(j.error_code || '') + String(j.msg || j.message || ''));
      if (!captcha) {
        await db.event({ user_id: st && st.user_id || null, email_hash: eh, ip_hash: ih, country, kind: 'login_fail', detail: 'Mot de passe refusé' });
        if (mine.length + 1 === tries && st && st.user_id) { await db.event({ user_id: st.user_id, email_hash: eh, ip_hash: ih, country, kind: 'locked', detail: 'Verrouillage après ' + tries + ' échecs' }); await db.alert({ user_id: st.user_id, kind: 'locked', country, acked: false }); await notifyMail(db, fetchImpl, st, email, 'locked', country); }
      }
      throw new GErr(captcha ? 400 : 401, captcha ? 'Vérification anti-robot refusée. Réessayez.' : 'Courriel ou mot de passe incorrect.');
    }
    const uid = j.user && j.user.id;
    await db.event({ user_id: uid, email_hash: eh, ip_hash: ih, country, kind: 'login_ok', detail: 'Connexion réussie' });
    let newCountry = false; try { newCountry = await countryCheck(db, uid, st, country, ih, (k, c) => notifyMail(db, fetchImpl, st, email, k, c)); } catch (_) {}
    if (Math.random() < 0.02) db.purge().catch(() => {});
    return reply(200, { session: { access_token: j.access_token, refresh_token: j.refresh_token, expires_in: j.expires_in, token_type: j.token_type }, newCountry });
  }

  const tok = String(hdr(event, 'authorization')).replace(/^Bearer\s+/i, '');
  const u = tok ? await userFromToken(tok) : null;
  if (!u) throw new GErr(401, 'Connexion requise.');
  const eh = h256(norm(u.email));

  if (action === 'report') {
    if ((await db.recentOk(u.id, ih, Date.now() - 600000)).length) return reply(200, { newCountry: false, deduped: true });
    await db.event({ user_id: u.id, email_hash: eh, ip_hash: ih, country, kind: 'login_ok', detail: 'Connexion réussie' });
    const st = await db.settingsByUser(u.id);
    return reply(200, { newCountry: st ? await countryCheck(db, u.id, st, country, ih, (k, c) => notifyMail(db, fetchImpl, st, u.email, k, c)) : false });
  }
  if (action === 'status') {
    let st = await db.settingsByUser(u.id);
    if (!st) st = await db.upsertSettings({ user_id: u.id, email_hash: eh });
    const [events, alerts] = await Promise.all([db.events(u.id), db.alerts(u.id)]);
    return reply(200, { settings: { tries: st.tries, lockMinutes: st.lock_minutes, knownCountries: knownList(st), alertNewCountry: st.alert_new_country !== false, notifyEmail: st.notify_email !== false }, events, alerts, currentCountry: country, proxyEnabled: process.env.HSEC_LOGIN_PROXY === '1', mailConfigured: !!process.env.RESEND_API_KEY });
  }
  if (action === 'settings') {
    const kc = Array.isArray(b.knownCountries) ? b.knownCountries.map(x => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 30) : undefined;
    const row = { user_id: u.id, email_hash: eh, tries: clamp(b.tries, 2, 20, 5), lock_minutes: clamp(b.lockMinutes, 5, 1440, 15), alert_new_country: b.alertNewCountry !== false, notify_email: b.notifyEmail !== false, updated_at: iso(Date.now()) };
    if (kc) row.known_countries = kc;
    const st = await db.upsertSettings(row);
    return reply(200, { ok: true, settings: { tries: st.tries, lockMinutes: st.lock_minutes, knownCountries: knownList(st) } });
  }
  if (action === 'alert') {
    const a = await db.alertOne(u.id, clamp(b.id, 1, 9e15, 0));
    if (!a) throw new GErr(404, 'Alerte introuvable.');
    if (b.decision === 'trust' && a.country) {
      const st = await db.settingsByUser(u.id), kn = knownList(st);
      if (!kn.some(c => norm(c) === norm(a.country))) await db.upsertSettings({ user_id: u.id, email_hash: eh, known_countries: kn.concat([a.country]).slice(0, 30), updated_at: iso(Date.now()) });
    } else if (b.decision !== 'notme') throw new GErr(400, 'Décision invalide.');
    await db.ack(u.id, a.id);
    return reply(200, { ok: true, decision: b.decision });
  }
  if (action === 'closeSessions') {
    const r = await fetchImpl(L.SB_URL + '/auth/v1/logout?scope=global', { method: 'POST', headers: { apikey: L.SB_PUB, Authorization: 'Bearer ' + tok } });
    if (!r.ok && r.status !== 204) throw new GErr(502, 'Impossible de fermer les sessions pour le moment.');
    await db.event({ user_id: u.id, email_hash: eh, ip_hash: ih, country, kind: 'sessions_closed', detail: 'Toutes les sessions fermées' });
    return reply(200, { ok: true });
  }
  throw new GErr(400, 'Action inconnue.');
}

exports.handler = async event => {
  try { return await handle(event); }
  catch (e) { return reply(e.status || 500, Object.assign({ error: e.status ? e.message : 'Erreur du serveur.' }, e.extra || {})); }
};
exports.handle = handle; exports._hits = hits; exports.h256 = h256;
