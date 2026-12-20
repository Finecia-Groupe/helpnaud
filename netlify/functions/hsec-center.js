/* H-Sécurité — Centre de sécurité (protections RÉELLES côté serveur).
 * Actions authentifiées : dashboard · deviceReport · devices · deviceRevoke · audit · auditList · roles · roleSet
 *                         incidents · incidentCreate · incidentUpdate · recoveryGenerate · freeze · unfreeze · reportData
 * Action publique (limitée) : recover (code de récupération → déblocage)
 * Variables d'environnement (noms seulement) : HSEC_SALT, HSEC_OWNER_EMAIL, RESEND_API_KEY, INVITE_FROM, SUPABASE_SECRET_KEY.
 * Tables : voir supabase-hsec2.sql (RLS : lecture seule de ses propres lignes ; écriture uniquement ici, avec la clé de service). */
const crypto = require('crypto');
const L = require('./stripe-lib.js');
const G = require('./hsec-guard.js');
const B = require('./hsec-behavior.js');
const { GErr, reply, clamp, geo, clientIp, norm, iso, limited, hdr, makeDb, notifyMail, mailInfo } = G.util;
const h256 = G.h256, eq = L.eq;

const ROLES = ['owner', 'admin', 'security', 'member'];
const CLIENT_AUDIT = ['password_change', 'email_change', 'mfa_enrolled', 'mfa_removed', 'profile_update'];
const ALERT_AUDIT = ['password_change', 'email_change', 'mfa_removed'];
const SEV = ['low', 'medium', 'high', 'critical'], STAT = ['open', 'investigating', 'resolved'];
const mask = e => { const [a, d] = String(e).split('@'); return (a || '').slice(0, 2) + '***@' + (d || ''); };
const aalOf = tok => { try { return JSON.parse(Buffer.from(String(tok).split('.')[1], 'base64url').toString('utf8')).aal || 'aal1'; } catch (_) { return 'aal1'; } };
const codeNorm = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const codeHash = c => h256('rc|' + codeNorm(c));
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() { const b = crypto.randomBytes(12); let s = ''; for (let i = 0; i < 12; i++) s += ALPHA[b[i] % ALPHA.length]; return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12); }

function makeC(rest) {
  const g = (t, q) => rest('GET', t + '?' + q);
  return {
    roleRow: uid => g('hsec_roles', 'user_id=eq.' + eq(uid) + '&select=role&limit=1').then(r => r[0] || null),
    roles: () => g('hsec_roles', 'select=user_id,role,label,created_at&order=created_at.asc&limit=200'),
    ownersCount: () => g('hsec_roles', 'role=eq.owner&select=user_id'),
    setRole: row => rest('POST', 'hsec_roles?on_conflict=user_id', row, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
    delRole: uid => rest('DELETE', 'hsec_roles?user_id=eq.' + eq(uid), undefined, { Prefer: 'return=minimal' }),
    device: (uid, dh) => g('hsec_devices', 'user_id=eq.' + eq(uid) + '&device_hash=eq.' + eq(dh) + '&select=*&limit=1').then(r => r[0] || null),
    devices: uid => g('hsec_devices', 'user_id=eq.' + eq(uid) + '&select=id,device_hash,label,country,first_seen,last_seen,revoked&order=last_seen.desc&limit=50'),
    devAdd: row => rest('POST', 'hsec_devices', row, { Prefer: 'return=minimal' }),
    devTouch: (id, row) => rest('PATCH', 'hsec_devices?id=eq.' + eq(id), row, { Prefer: 'return=minimal' }),
    audit: row => rest('POST', 'hsec_audit', row, { Prefer: 'return=minimal' }),
    auditLast: (uid, kind) => g('hsec_audit', 'user_id=eq.' + eq(uid) + '&kind=eq.' + eq(kind) + '&select=created_at&order=created_at.desc&limit=1').then(r => r[0] || null),
    auditList: (uid, all) => g('hsec_audit', (all ? '' : 'user_id=eq.' + eq(uid) + '&') + 'select=id,user_id,kind,detail,country,created_at&order=created_at.desc&limit=200'),
    incidents: (uid, all) => g('hsec_incidents', (all ? '' : 'user_id=eq.' + eq(uid) + '&') + 'select=*&order=created_at.desc&limit=200'),
    incOne: id => g('hsec_incidents', 'id=eq.' + eq(id) + '&select=*&limit=1').then(r => r[0] || null),
    incAdd: row => rest('POST', 'hsec_incidents', row, { Prefer: 'return=minimal' }),
    incSet: (id, row) => rest('PATCH', 'hsec_incidents?id=eq.' + eq(id), row, { Prefer: 'return=minimal' }),
    recLeft: uid => g('hsec_recovery', 'user_id=eq.' + eq(uid) + '&used_at=is.null&select=id'),
    recFind: (uid, ch) => g('hsec_recovery', 'user_id=eq.' + eq(uid) + '&code_hash=eq.' + eq(ch) + '&used_at=is.null&select=id&limit=1').then(r => r[0] || null),
    recUse: id => rest('PATCH', 'hsec_recovery?id=eq.' + eq(id), { used_at: iso(Date.now()) }, { Prefer: 'return=minimal' }),
    recClear: uid => rest('DELETE', 'hsec_recovery?user_id=eq.' + eq(uid) + '&used_at=is.null', undefined, { Prefer: 'return=minimal' }),
    recAdd: rows => rest('POST', 'hsec_recovery', rows, { Prefer: 'return=minimal' }),
    recFails: (eh, sinceMs) => g('hsec_events', 'email_hash=eq.' + eq(eh) + '&kind=eq.recovery_fail&created_at=gte.' + eq(iso(sinceMs)) + '&select=id'),
    cnt: (uid, kind, sinceMs) => g('hsec_events', 'user_id=eq.' + eq(uid) + '&kind=eq.' + eq(kind) + '&created_at=gte.' + eq(iso(sinceMs)) + '&select=id'),
    events: uid => g('hsec_events', 'user_id=eq.' + eq(uid) + '&created_at=gte.' + eq(iso(Date.now() - 90 * 864e5)) + '&select=kind,country,detail,created_at&order=created_at.desc&limit=500'),
    alertsOpen: uid => g('hsec_alerts', 'user_id=eq.' + eq(uid) + '&acked=eq.false&select=id')
  };
}

async function handle(event, deps) {
  deps = deps || {};
  const rest = deps.rest || L.rest, userFromToken = deps.userFromToken || L.userFromToken, fetchImpl = deps.fetch || fetch;
  const db = makeDb(rest), c = makeC(rest);
  if (event.httpMethod === 'OPTIONS') return reply(204, {});
  if (event.httpMethod !== 'POST') throw new GErr(405, 'Méthode non autorisée.');
  if (!L.SB_SECRET && !deps.rest) throw new GErr(503, 'Le serveur n’est pas configuré.');
  const ip = clientIp(event), ih = h256(ip);
  let b; try { b = JSON.parse(event.body || '{}'); } catch (_) { throw new GErr(400, 'Requête invalide.'); }
  const action = String(b.action || ''), country = geo(event);
  const adm = (method, path, body) => fetchImpl(L.SB_URL + '/auth/v1/admin' + path, { method, headers: { apikey: L.SB_SECRET, Authorization: 'Bearer ' + L.SB_SECRET, 'Content-Type': 'application/json' }, body: body == null ? undefined : JSON.stringify(body) });
  const factorsOf = async uid => { try { const r = await adm('GET', '/users/' + uid); if (!r.ok) return []; const j = await r.json(); return (j.factors || []); } catch (_) { return []; } };
  const setBan = async (uid, on) => { const r = await adm('PUT', '/users/' + uid, { ban_duration: on ? '876000h' : 'none' }); if (!r.ok) throw new GErr(502, 'Impossible de ' + (on ? 'geler' : 'dégeler') + ' le compte pour le moment.'); };

  /* ---------- Action publique : récupération par code ---------- */
  if (action === 'recover') {
    if (limited('rc' + ih, 5)) throw new GErr(429, 'Trop de tentatives. Réessayez dans une minute.');
    const email = norm(b.email), eh = h256(email);
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email) || codeNorm(b.code).length !== 12) throw new GErr(400, 'Code invalide.');
    if ((await c.recFails(eh, Date.now() - 3600000)).length >= 5) throw new GErr(429, 'Trop de tentatives pour ce compte. Réessayez dans une heure.');
    const st = await db.settingsByEmail(eh), row = st && st.user_id ? await c.recFind(st.user_id, codeHash(b.code)) : null;
    if (!row) { await db.event({ user_id: st && st.user_id || null, email_hash: eh, ip_hash: ih, country, kind: 'recovery_fail', detail: 'Code de récupération refusé' }); throw new GErr(400, 'Code invalide ou déjà utilisé.'); }
    await c.recUse(row.id);
    let mfaReset = false;
    if (b.resetMfa) { for (const f of await factorsOf(st.user_id)) { const r = await adm('DELETE', '/users/' + st.user_id + '/factors/' + f.id); if (r.ok) mfaReset = true; } }
    try { await setBan(st.user_id, false); } catch (e) { throw e; }
    await db.upsertSettings({ user_id: st.user_id, email_hash: eh, frozen: false, updated_at: iso(Date.now()) });
    await db.event({ user_id: st.user_id, email_hash: eh, ip_hash: ih, country, kind: 'unlocked', detail: 'Déblocage par code de récupération' });
    await db.event({ user_id: st.user_id, email_hash: eh, ip_hash: ih, country, kind: 'recovery_used', detail: 'Code de récupération utilisé' + (mfaReset ? ' (double authentification réinitialisée)' : '') });
    await c.audit({ user_id: st.user_id, actor_id: st.user_id, kind: 'recovery_used', detail: mfaReset ? 'MFA réinitialisée' : 'Déblocage', country });
    await db.alert({ user_id: st.user_id, kind: 'recovery', country, acked: false });
    await notifyMail(db, fetchImpl, Object.assign({}, st, { last_mail_at: null }), email, 'recovery', country, mailInfo(event));
    return reply(200, { ok: true, remaining: (await c.recLeft(st.user_id)).length, mfaReset });
  }

  /* ---------- Actions authentifiées ---------- */
  const tok = String(hdr(event, 'authorization')).replace(/^Bearer\s+/i, '');
  const u = tok ? await userFromToken(tok, { allowAal1: true }) : null;
  if (!u) throw new GErr(401, 'Connexion requise.');
  if (limited('ac' + u.id, 60)) throw new GErr(429, 'Trop de requêtes. Réessayez dans une minute.');
  const eh = h256(norm(u.email)), aal = aalOf(tok);
  const ownerEnv = process.env.HSEC_OWNER_EMAIL && norm(process.env.HSEC_OWNER_EMAIL) === norm(u.email);
  const role = ownerEnv ? 'owner' : ((await c.roleRow(u.id)) || {}).role || 'member';
  const staff = ['owner', 'admin', 'security'].includes(role);
  const factors = await factorsOf(u.id), verified = factors.filter(f => f.status === 'verified');
  /* Double authentification exigée : si un facteur est vérifié, la session doit être aal2 ; pour les rôles d'administration, un facteur est obligatoire. */
  const needMfa = (adminOnly) => {
    if (verified.length && aal !== 'aal2') throw new GErr(403, 'Vérifiez d’abord votre double authentification.', { mfaRequired: true });
    if ((adminOnly || staff) && !verified.length) throw new GErr(403, 'Cette action exige la double authentification (activez-la dans « Double authentification »).', { mfaEnrollRequired: true });
  };
  const who = mask(u.email);
  const audit = (kind, detail) => c.audit({ user_id: u.id, actor_id: u.id, kind, detail: String(detail || '').slice(0, 300), country });
  const stOf = async () => (await db.settingsByUser(u.id)) || (await db.upsertSettings({ user_id: u.id, email_hash: eh }));
  const mailTo = async (kind) => { const st = await stOf(); return notifyMail(db, fetchImpl, st, u.email, kind, country, mailInfo(event)); };

  if (action === 'deviceReport') {
    if (verified.length && aal !== 'aal2') throw new GErr(403, 'Vérifiez d’abord votre double authentification.', { mfaRequired: true });
    const id = String(b.deviceId || ''); if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) throw new GErr(400, 'Appareil invalide.');
    const dh = h256('dev|' + id), label = String(b.label || 'Appareil').replace(/[<>]/g, '').slice(0, 80), cur = await c.device(u.id, dh);
    if (cur) { if (cur.revoked) return reply(200, { revoked: true }); await c.devTouch(cur.id, { last_seen: iso(Date.now()), country, label }); return reply(200, { revoked: false, isNew: false }); }
    const others = (await c.devices(u.id)).length;
    await c.devAdd({ user_id: u.id, device_hash: dh, label, country, first_seen: iso(Date.now()), last_seen: iso(Date.now()), revoked: false });
    await audit('new_device', label + (country ? ' · ' + country : ''));
    if (others > 0) { await db.alert({ user_id: u.id, kind: 'new_device', country, acked: false }); await mailTo('new_device'); }
    return reply(200, { revoked: false, isNew: true });
  }
  if (action === 'devices') {
    const cd = b.deviceId && /^[A-Za-z0-9_-]{16,64}$/.test(String(b.deviceId)) ? h256('dev|' + b.deviceId) : '';
    return reply(200, { devices: (await c.devices(u.id)).map(d => ({ id: d.id, label: d.label, country: d.country, firstSeen: d.first_seen, lastSeen: d.last_seen, revoked: !!d.revoked, current: !!cd && d.device_hash === cd })) });
  }
  if (action === 'deviceRevoke') {
    const d = (await c.devices(u.id)).find(x => String(x.id) === String(b.id)); if (!d) throw new GErr(404, 'Appareil introuvable.');
    await c.devTouch(d.id, { revoked: true }); await audit('device_revoked', d.label); return reply(200, { ok: true });
  }
  if (action === 'audit') {
    const k = String(b.kind || ''); if (!CLIENT_AUDIT.includes(k)) throw new GErr(400, 'Type invalide.');
    const last = await c.auditLast(u.id, k); if (last && Date.now() - Date.parse(last.created_at) < 60000) return reply(200, { ok: true, deduped: true });
    await audit(k, b.detail);
    if (ALERT_AUDIT.includes(k)) { await db.alert({ user_id: u.id, kind: 'sensitive', country, acked: false }); await mailTo('sensitive'); }
    return reply(200, { ok: true });
  }
  if (action === 'auditList') { const all = b.scope === 'all'; if (all && !staff) throw new GErr(403, 'Réservé aux rôles d’administration.'); if (all) needMfa(true); return reply(200, { audit: await c.auditList(u.id, all) }); }

  if (action === 'roles') {
    const mustEnroll = process.env.HSEC_ADMIN_MFA === '1' && staff && !verified.length;
    if (!staff) return reply(200, { role, roles: [], mustEnroll: false });
    return reply(200, { role, roles: (await c.roles()).map(r => ({ userId: r.user_id, role: r.role, label: r.label, since: r.created_at, you: r.user_id === u.id })), envOwner: !!process.env.HSEC_OWNER_EMAIL, mustEnroll, adminMfa: process.env.HSEC_ADMIN_MFA === '1' });
  }
  if (action === 'roleSet') {
    if (role !== 'owner') throw new GErr(403, 'Seul le propriétaire peut gérer les rôles.');
    needMfa(true);
    const email = norm(b.email), nr = String(b.role || ''); if (!ROLES.includes(nr) || !/^[^\s@]+@[^\s@]+$/.test(email)) throw new GErr(400, 'Courriel ou rôle invalide.');
    const tst = await db.settingsByEmail(h256(email)); if (!tst || !tst.user_id) throw new GErr(404, 'Utilisateur inconnu de H‑Sécurité (il doit s’être connecté une fois).');
    if (nr !== 'member' && !(await factorsOf(tst.user_id)).some(f => f.status === 'verified')) throw new GErr(409, 'Cette personne doit d’abord activer sa double authentification avant de recevoir un rôle d’administration.', { needTargetMfa: true });
    if (tst.user_id === u.id && nr !== 'owner' && !ownerEnv) { const own = (await c.ownersCount()).filter(x => x.user_id !== u.id); if (!own.length) throw new GErr(409, 'Impossible : vous êtes le dernier propriétaire.'); }
    if (nr === 'member') await c.delRole(tst.user_id); else await c.setRole({ user_id: tst.user_id, role: nr, label: mask(email), granted_by: u.id, created_at: iso(Date.now()) });
    await audit('role_change', mask(email) + ' → ' + nr);
    return reply(200, { ok: true });
  }

  if (action === 'incidents') { const all = b.scope === 'all'; if (all && !staff) throw new GErr(403, 'Réservé aux rôles d’administration.'); if (all) needMfa(true); return reply(200, { incidents: await c.incidents(u.id, all) }); }
  if (action === 'incidentCreate') {
    const title = String(b.title || '').trim().slice(0, 160); if (!title) throw new GErr(400, 'Titre requis.');
    const sev = SEV.includes(b.severity) ? b.severity : 'medium', ms = b.measure ? [{ t: String(b.measure).slice(0, 300), at: iso(Date.now()), by: who }] : [];
    await c.incAdd({ user_id: u.id, title, severity: sev, status: 'open', source: 'manual', measures: ms }); await audit('incident_created', title); return reply(200, { ok: true });
  }
  if (action === 'incidentUpdate') {
    const inc = await c.incOne(b.id); if (!inc) throw new GErr(404, 'Incident introuvable.');
    if (inc.user_id !== u.id) { if (!staff) throw new GErr(403, 'Accès refusé.'); needMfa(true); }
    const row = { updated_at: iso(Date.now()) };
    if (b.status) { if (!STAT.includes(b.status)) throw new GErr(400, 'Statut invalide.'); row.status = b.status; row.resolved_at = b.status === 'resolved' ? iso(Date.now()) : null; }
    if (b.measure) row.measures = (Array.isArray(inc.measures) ? inc.measures : []).concat([{ t: String(b.measure).slice(0, 300), at: iso(Date.now()), by: who }]).slice(-50);
    await c.incSet(inc.id, row); await audit('incident_updated', inc.title + (b.status ? ' → ' + b.status : '')); return reply(200, { ok: true });
  }

  if (action === 'recoveryGenerate') {
    needMfa(false);
    const codes = Array.from({ length: 10 }, newCode);
    await c.recClear(u.id); await c.recAdd(codes.map(x => ({ user_id: u.id, code_hash: codeHash(x) })));
    await audit('recovery_generated', '10 codes'); await db.alert({ user_id: u.id, kind: 'sensitive', country, acked: false }); await mailTo('sensitive');
    return reply(200, { codes });
  }
  if (action === 'freeze') {
    needMfa(false);
    const left = (await c.recLeft(u.id)).length;
    if (!left) throw new GErr(409, 'Générez d’abord vos codes de récupération : sans eux, vous ne pourriez pas débloquer le compte.', { needRecovery: true });
    try { await fetchImpl(L.SB_URL + '/auth/v1/logout?scope=global', { method: 'POST', headers: { apikey: L.SB_PUB, Authorization: 'Bearer ' + tok } }); } catch (_) {}
    await setBan(u.id, true);
    await db.upsertSettings({ user_id: u.id, email_hash: eh, frozen: true, frozen_at: iso(Date.now()), updated_at: iso(Date.now()) });
    await db.event({ user_id: u.id, email_hash: eh, ip_hash: ih, country, kind: 'frozen', detail: String(b.reason || 'Gel demandé').slice(0, 200) });
    await audit('frozen', b.reason || 'Gel demandé'); await db.alert({ user_id: u.id, kind: 'frozen', country, acked: false });
    await c.incAdd({ user_id: u.id, title: 'Compte gelé par son propriétaire', severity: 'critical', status: 'open', source: 'auto', measures: [{ t: 'Sessions fermées et connexions bloquées', at: iso(Date.now()), by: who }] });
    await mailTo('frozen');
    return reply(200, { ok: true, frozen: true });
  }
  if (action === 'unfreeze') {
    needMfa(false);
    await setBan(u.id, false); await db.upsertSettings({ user_id: u.id, email_hash: eh, frozen: false, updated_at: iso(Date.now()) });
    await db.event({ user_id: u.id, email_hash: eh, ip_hash: ih, country, kind: 'unfrozen', detail: 'Compte dégelé' }); await audit('unfrozen', 'Compte dégelé');
    return reply(200, { ok: true, frozen: false });
  }

  /* Tableau de bord : indicateurs réels → score et niveau de risque */
  /* Analyse des comportements : crée au plus une alerte par règle et par 24 h. */
  const behave = async (events, devs) => {
    try {
      const now = Date.now();
      let pubs = []; try { pubs = await rest('GET', 'hweb_publish_log?user_id=eq.' + eq(u.id) + '&created_at=gte.' + eq(iso(now - 864e5)) + '&select=kind,detail,created_at&limit=200'); } catch (_) {}
      const found = B.analyse({ now, events, devices: devs.map(d => ({ first_seen: d.first_seen })), publishes: pubs || [] });
      const done = new Set(events.filter(e => e.kind === 'anomaly' && now - Date.parse(e.created_at) < 864e5).map(e => e.detail));
      for (const a of found) {
        if (done.has(a.rule)) continue;
        await db.event({ user_id: u.id, email_hash: eh, ip_hash: ih, country, kind: 'anomaly', detail: a.rule });
        if (a.sev !== 'low') { await db.alert({ user_id: u.id, kind: 'anomaly', country, acked: false }); if (a.sev === 'high') { const st = await stOf(); await notifyMail(db, fetchImpl, st, u.email, 'anomaly', country, Object.assign(mailInfo(event), { detail: a.text })); } }
        await audit('anomaly', a.text);
      }
      return found;
    } catch (_) { return []; }
  };
  const dash = async () => {
    const now = Date.now(), st = await stOf();
    const [f24, l7, n7, al, devs, rec, incs] = await Promise.all([c.cnt(u.id, 'login_fail', now - 864e5), c.cnt(u.id, 'locked', now - 7 * 864e5), c.cnt(u.id, 'new_country', now - 7 * 864e5), c.alertsOpen(u.id), c.devices(u.id), c.recLeft(u.id), c.incidents(u.id, false)]);
    const openInc = incs.filter(i => i.status !== 'resolved'), hot = openInc.filter(i => i.severity === 'high' || i.severity === 'critical');
    const anomalies = await behave(await c.events(u.id).catch(() => []), devs);
    const mfa = verified.length > 0, devActive = devs.filter(d => !d.revoked).length;
    let score = 100; const recs = [], pen = (n, id, sev, text) => { score -= n; recs.push({ id, sev, text }); };
    if (!mfa) pen(staff ? 35 : 25, 'mfa', 'high', 'Activez la double authentification (application d’authentification) : c’est la protection la plus efficace contre le vol de mot de passe.');
    if (!rec.length) pen(staff ? 20 : 15, 'recovery', staff ? 'high' : 'medium', 'Générez vos codes de récupération et rangez-les hors ligne : ils évitent de perdre définitivement l’accès au compte.');
    if (f24.length) pen(Math.min(15, f24.length * 3), 'fails', 'medium', f24.length + ' mot(s) de passe refusé(s) ces dernières 24 h : changez votre mot de passe si ce n’était pas vous.');
    if (l7.length) pen(10, 'locked', 'medium', 'Votre compte a été verrouillé cette semaine : vérifiez l’historique des connexions.');
    if (n7.length) pen(10, 'country', 'medium', 'Une connexion depuis un pays jamais vu a eu lieu cette semaine : confirmez ou signalez-la.');
    if (al.length) pen(Math.min(15, al.length * 5), 'alerts', 'high', al.length + ' alerte(s) non traitée(s) : répondez « C’était moi » ou « Ce n’est pas moi ».');
    if (anomalies.length) pen(Math.min(25, anomalies.reduce((n, a) => n + (B.PENALTY[a.sev] || 0), 0)), 'anomaly', anomalies.some(a => a.sev === 'high') ? 'high' : 'medium', anomalies.map(a => a.text).join(' '));
    if (devActive > 5) pen(5, 'devices', 'low', 'Vous avez ' + devActive + ' appareils actifs : révoquez ceux que vous n’utilisez plus.');
    if (hot.length) pen(10, 'incidents', 'high', hot.length + ' incident(s) grave(s) ouvert(s) : appliquez des mesures correctives et clôturez-les.');
    if (mfa && aal !== 'aal2') recs.push({ id: 'aal', sev: 'low', text: 'Votre session n’a pas encore validé la double authentification : saisissez le code pour débloquer les actions sensibles.' });
    score = Math.max(0, Math.min(100, score));
    const level = score >= 80 ? 'faible' : score >= 60 ? 'moyen' : score >= 40 ? 'élevé' : 'critique';
    return { score, level, role, indicators: { mfa, aal, recoveryCodes: rec.length, failedLogins24h: f24.length, lockouts7d: l7.length, newCountries7d: n7.length, openAlerts: al.length, devicesActive: devActive, openIncidents: openInc.length, frozen: !!st.frozen, loginProxy: process.env.HSEC_LOGIN_PROXY === '1' }, recommendations: recs, anomalies: anomalies.map(a => ({ rule: a.rule, sev: a.sev, text: a.text })) };
  };
  if (action === 'dashboard') return reply(200, await dash());
  if (action === 'reportData') {
    needMfa(false);
    const [d, events, aud, incs, devs] = await Promise.all([dash(), c.events(u.id), c.auditList(u.id, false), c.incidents(u.id, false), c.devices(u.id)]);
    await audit('report_exported', 'Rapport de sécurité');
    return reply(200, { generatedAt: iso(Date.now()), account: who, dashboard: d, events, audit: aud, incidents: incs, devices: devs.map(x => ({ label: x.label, country: x.country, firstSeen: x.first_seen, lastSeen: x.last_seen, revoked: !!x.revoked })) });
  }
  throw new GErr(400, 'Action inconnue.');
}
exports.handler = async event => {
  try { return await handle(event); }
  catch (e) { return reply(e.status || 500, Object.assign({ error: e.status ? e.message : 'Erreur du serveur.' }, e.extra || {})); }
};
exports.handle = handle;
