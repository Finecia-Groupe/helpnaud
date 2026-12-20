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
const salt = () => { if (process.env.HSEC_SALT) return process.env.HSEC_SALT; if (global.__HSEC_DEV) return 'dev'; throw new GErr(503, 'Le serveur n’est pas configuré (HSEC_SALT manquante).'); };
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
    lastLock: (eh, ih) => rest('GET', 'hsec_events?email_hash=eq.' + eq(eh) + '&kind=eq.' + (ih ? 'locked&ip_hash=eq.' + eq(ih) : 'locked_acc') + '&select=created_at,until&order=created_at.desc&limit=1').then(r => r[0] || null),
    fails: (eh, ih, sinceMs) => rest('GET', 'hsec_events?email_hash=eq.' + eq(eh) + (ih ? '&ip_hash=eq.' + eq(ih) : '') + '&kind=eq.login_fail&created_at=gte.' + eq(iso(sinceMs)) + '&select=created_at&order=created_at.desc&limit=100'),
    lastUnlock: eh => rest('GET', 'hsec_events?email_hash=eq.' + eq(eh) + '&kind=eq.unlocked&select=created_at&order=created_at.desc&limit=1').then(r => r[0] || null),
    incident: row => rest('POST', 'hsec_incidents', row, { Prefer: 'return=minimal' }),
    events: uid => rest('GET', 'hsec_events?user_id=eq.' + eq(uid) + '&select=id,kind,country,detail,created_at&order=created_at.desc&limit=50'),
    alerts: uid => rest('GET', 'hsec_alerts?user_id=eq.' + eq(uid) + '&acked=eq.false&select=id,kind,country,created_at&order=created_at.desc&limit=20'),
    recentOk: (uid, ih, sinceMs) => rest('GET', 'hsec_events?user_id=eq.' + eq(uid) + '&ip_hash=eq.' + eq(ih) + '&kind=eq.login_ok&created_at=gte.' + eq(iso(sinceMs)) + '&select=id&limit=1'),
    alertOne: (uid, id) => rest('GET', 'hsec_alerts?id=eq.' + eq(id) + '&user_id=eq.' + eq(uid) + '&select=*&limit=1').then(r => r[0] || null),
    ack: (uid, id) => rest('PATCH', 'hsec_alerts?id=eq.' + eq(id) + '&user_id=eq.' + eq(uid), { acked: true }, { Prefer: 'return=minimal' }),
    purge: () => rest('DELETE', 'hsec_events?created_at=lt.' + eq(iso(Date.now() - 90 * 864e5)), undefined, { Prefer: 'return=minimal' })
  };
}
/* Détails de l'événement pour le courriel : navigateur / système (depuis l'en-tête de la requête), heure locale (fuseau fourni par Netlify), référence. */
function mailInfo(e) {
  const ua = String(hdr(e, 'user-agent') || '');
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navigateur inconnu';
  const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'Système inconnu';
  let tz = ''; try { const g = JSON.parse(Buffer.from(hdr(e, 'x-nf-geo'), 'base64').toString('utf8')); tz = (g && g.timezone) || ''; } catch (_) {}
  return { browser: br, os, tz: String(tz).slice(0, 60), ref: 'HN-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase() };
}
const BYPASS_THROTTLE = ['sensitive', 'frozen', 'recovery'];   // jamais retenus par la limite « 1 courriel / 30 min »
function alertMail(kind, country, whenIso, info) {
  info = info || {};
  const when = whenIso.replace('T', ' ').slice(0, 16) + ' UTC', link = L.SITE + '/#hsec-secure', logo = L.SITE + '/apple-touch-icon.png';
  let local = '';
  if (info.tz) { try { local = new Date(whenIso).toLocaleString('fr-CA', { timeZone: info.tz, dateStyle: 'long', timeStyle: 'short' }) + ' (' + info.tz + ')'; } catch (_) { local = ''; } }
  const MSG = {
    locked: ['Plusieurs essais de connexion échoués ont verrouillé temporairement votre compte HelpNaud.', 'compte verrouillé'],
    frozen: ['Votre compte HelpNaud a été gelé : toutes les sessions ont été fermées et les connexions sont bloquées. Seul un code de récupération permet de le débloquer.', 'compte gelé'],
    recovery: ['Un code de récupération a été utilisé pour débloquer votre compte HelpNaud.', 'code de récupération utilisé'],
    sensitive: ['Une modification sensible a été faite sur votre compte HelpNaud (mot de passe, courriel, double authentification ou codes de récupération).', 'modification sensible du compte'],
    new_device: ['Un nouvel appareil s’est connecté à votre compte HelpNaud.', 'nouvel appareil'],
    anomaly: ['Un comportement inhabituel a été détecté sur votre compte HelpNaud.', 'comportement inhabituel']
  };
  const what = MSG[kind] ? MSG[kind][0] : 'Une connexion à votre compte HelpNaud a eu lieu depuis un pays que nous n’avions jamais vu : ' + (country || 'inconnu') + '.';
  const subject = 'Alerte de sécurité HelpNaud : ' + (MSG[kind] ? MSG[kind][1] : 'nouveau pays de connexion');
  const rows = [['Quand', (local ? local + ' — ' : '') + when]];
  if (info.detail) rows.push(['Détail', info.detail]);
  if (info.browser) rows.push(['Navigateur', info.browser]);
  if (info.os) rows.push(['Système', info.os]);
  if (country) rows.push(['Pays', country]);
  if (info.ref) rows.push(['Référence', info.ref]);
  const text = 'Bonjour,\n\n' + what + '\n\n' + rows.map(r => r[0] + ' : ' + r[1]).join('\n') + '\n\nSi c’était vous, ouvrez H-Sécurité et choisissez « C’était moi ».\nSinon : sécurisez votre compte maintenant (changez votre mot de passe, puis « Fermer toutes mes sessions ») :\n' + link + '\n\nHelpNaud — Powered by FINECIA GROUPE';
  const html = '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#1a2233;line-height:1.5"><p style="margin:0 0 10px"><img src="' + escH(logo) + '" alt="HelpNaud" width="44" height="44" style="border-radius:10px;vertical-align:middle"> <b style="font-size:18px;vertical-align:middle">HelpNaud</b></p><h2 style="margin:0 0 12px">Alerte de sécurité</h2><p>' + escH(what) + '</p>' +
    '<table style="border-collapse:collapse;font-size:14px;margin:8px 0">' + rows.map(r => '<tr><td style="padding:3px 14px 3px 0;color:#556"><b>' + escH(r[0]) + '</b></td><td style="padding:3px 0">' + escH(r[1]) + '</td></tr>').join('') + '</table>' +
    '<p>Si c’était vous, ouvrez <b>H-Sécurité</b> et choisissez « C’était moi ».<br>Sinon, sécurisez votre compte maintenant.</p>' +
    '<p><a href="' + escH(link) + '" style="display:inline-block;background:#c3382c;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Sécuriser mon compte</a></p><p style="color:#667;font-size:12px">HelpNaud — Powered by FINECIA GROUPE. Nous ne vous demandons jamais votre mot de passe ni vos codes par courriel.</p></div>';
  return { subject, text, html };
}
/* Envoie le courriel d'alerte (au plus 1 / 30 min / compte, sauf modifications sensibles, gel et récupération). Ne lève jamais d'erreur : l'alerte reste visible dans H-Sécurité. */
async function notifyMail(db, fetchImpl, st, to, kind, country, info) {
  try {
    const key = process.env.RESEND_API_KEY || '';
    if (!key || !st || st.notify_email === false || !to) return false;
    const bypass = BYPASS_THROTTLE.indexOf(kind) >= 0;
    if (!bypass && st.last_mail_at && Date.now() - Date.parse(st.last_mail_at) < 30 * 60000) return false;
    const m = alertMail(kind, country, iso(Date.now()), info);
    const r = await fetchImpl('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: FROM, to: [to], subject: m.subject, text: m.text, html: m.html }) });
    if (!r.ok) return false;
    if (!bypass) await db.upsertSettings({ user_id: st.user_id, email_hash: st.email_hash, last_mail_at: iso(Date.now()) });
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
    /* Verrou = date d'expiration enregistrée au moment du blocage (indépendante du compteur) ; après expiration, le compteur repart de zéro. */
    if (st && st.frozen) { await db.event({ user_id: st.user_id, email_hash: eh, ip_hash: ih, country, kind: 'blocked', detail: 'Connexion refusée : compte gelé' }); throw new GErr(423, 'Ce compte est gelé. Utilisez un code de récupération pour le débloquer.', { frozen: true }); }
    const [lockP, lockA, unl] = await Promise.all([db.lastLock(eh, ih), db.lastLock(eh, null), db.lastUnlock(eh)]);
    const unlAt = unl ? Date.parse(unl.created_at) : 0;
    const active = l => l && l.until && Date.parse(l.until) > Date.now() && Date.parse(l.created_at) > unlAt;
    if (active(lockP) || active(lockA)) {
      const until = Math.max(active(lockP) ? Date.parse(lockP.until) : 0, active(lockA) ? Date.parse(lockA.until) : 0);
      await db.event({ user_id: st && st.user_id || null, email_hash: eh, ip_hash: ih, country, kind: 'blocked', detail: 'Connexion refusée : verrouillage actif' });
      throw new GErr(429, 'Trop d’essais. Réessayez dans ' + Math.max(1, Math.ceil((until - Date.now()) / 60000)) + ' minute(s).', { locked: true });
    }
    const sincePair = Math.max(since, unlAt, lockP ? Date.parse(lockP.created_at) : 0), sinceAcc = Math.max(since, unlAt, lockA ? Date.parse(lockA.created_at) : 0);
    const [mine, all] = await Promise.all([db.fails(eh, ih, sincePair), db.fails(eh, null, sinceAcc)]);
    const body = { email, password: pw }; if (b.captchaToken) body.gotrue_meta_security = { captcha_token: String(b.captchaToken).slice(0, 4000) };
    let r, j;
    try {
      r = await fetchImpl(L.SB_URL + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: L.SB_PUB, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      j = await r.json().catch(() => ({}));
    } catch (_) { throw new GErr(503, 'Service de connexion momentanément indisponible. Réessayez.', { unavailable: true }); }
    if (!r.ok) {
      const txt = String(j.error_code || '') + ' ' + String(j.msg || j.message || j.error_description || '');
      const captcha = /captcha/i.test(txt);
      /* Seul un vrai refus d'identifiants compte comme un échec : une panne (5xx), une limite de débit (429) ou un compte non confirmé ne verrouillent jamais personne. */
      const badCreds = !captcha && (r.status === 400 || r.status === 401 || r.status === 422) && /invalid_credentials|invalid login credentials/i.test(txt);
      if (badCreds) {
        await db.event({ user_id: st && st.user_id || null, email_hash: eh, ip_hash: ih, country, kind: 'login_fail', detail: 'Mot de passe refusé' });
        if (mine.length + 1 >= tries) {
          await db.event({ user_id: st && st.user_id || null, email_hash: eh, ip_hash: ih, country, kind: 'locked', detail: 'Verrouillage après ' + tries + ' échecs', until: iso(Date.now() + lockMin * 60000) });
          if (st && st.user_id) { await db.alert({ user_id: st.user_id, kind: 'locked', country, acked: false }); await notifyMail(db, fetchImpl, st, email, 'locked', country, mailInfo(event)); try { await db.incident({ user_id: st.user_id, title: 'Verrouillage après ' + tries + ' échecs de connexion', severity: 'medium', status: 'open', source: 'auto', measures: ['Verrouillage automatique du compte pour ' + lockMin + ' minutes'] }); } catch (_) {} }
        } else if (all.length + 1 >= tries * 4) {
          await db.event({ user_id: st && st.user_id || null, email_hash: eh, ip_hash: null, country, kind: 'locked_acc', detail: 'Verrouillage du compte (essais depuis plusieurs adresses)', until: iso(Date.now() + lockMin * 60000) });
        }
      }
      if (captcha) throw new GErr(400, 'Vérification anti-robot refusée. Réessayez.');
      if (badCreds) throw new GErr(401, 'Courriel ou mot de passe incorrect.');
      throw new GErr(r.status >= 500 || r.status === 429 ? 503 : 400, r.status >= 500 || r.status === 429 ? 'Service de connexion momentanément indisponible. Réessayez.' : 'Connexion impossible. Vérifiez votre compte.', r.status >= 500 || r.status === 429 ? { unavailable: true } : {});
    }
    const uid = j.user && j.user.id;
    await db.event({ user_id: uid, email_hash: eh, ip_hash: ih, country, kind: 'login_ok', detail: 'Connexion réussie' });
    let newCountry = false; try { newCountry = await countryCheck(db, uid, st, country, ih, (k, c) => notifyMail(db, fetchImpl, st, email, k, c, mailInfo(event))); } catch (_) {}
    if (Math.random() < 0.02) db.purge().catch(() => {});
    return reply(200, { session: { access_token: j.access_token, refresh_token: j.refresh_token, expires_in: j.expires_in, token_type: j.token_type }, newCountry });
  }

  const tok = String(hdr(event, 'authorization')).replace(/^Bearer\s+/i, '');
  const u = tok ? await userFromToken(tok, { allowAal1: true }) : null;
  if (!u) throw new GErr(401, 'Connexion requise.');
  const eh = h256(norm(u.email));

  if (action === 'report') {
    if ((await db.recentOk(u.id, ih, Date.now() - 600000)).length) return reply(200, { newCountry: false, deduped: true });
    await db.event({ user_id: u.id, email_hash: eh, ip_hash: ih, country, kind: 'login_ok', detail: 'Connexion réussie' });
    const st = await db.settingsByUser(u.id);
    return reply(200, { newCountry: st ? await countryCheck(db, u.id, st, country, ih, (k, c) => notifyMail(db, fetchImpl, st, u.email, k, c, mailInfo(event))) : false });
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
exports.util = { GErr, reply, clamp, geo, clientIp, norm, iso, limited, hdr, makeDb, notifyMail, mailInfo, escH };
