/* HelpNaud.ai — H-Web « Mes sites web » : plateforme multiclient (brouillons, versions, publication, quotas).
 * Fichier : netlify/functions/hweb-sites.js. Hébergement : Cloudflare Workers + KV (voir cloudflare-worker/sites-worker.js).
 * Variables Netlify (NOMS seulement) : HWEB_CF_ACCOUNT_ID, HWEB_KV_NAMESPACE_ID, HWEB_CF_KV_TOKEN, HWEB_BASE_DOMAIN (défaut sites.helpnaud.ai),
 * HWEB_MAX_STORAGE_MB (défaut 200). Aucune clé n'est jamais envoyée au navigateur. Toute lecture/écriture est filtrée par le compte (user_id). */
'use strict';
const crypto = require('crypto');
const L = require('./stripe-lib.js');
const B = require('./hweb-domain-billing.js');
const S = require('./hweb-sanitize.js');
const T = require('./hweb-trial.js');
const D = require('./hweb-domains.js');
const { reply, eq } = L;

class PErr extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra || {}; } }
const baseDomain = () => String(process.env.HWEB_BASE_DOMAIN || 'sites.helpnaud.ai').toLowerCase();
const siteUrl = slug => 'https://' + slug + '.' + baseDomain();
const iso = ms => new Date(ms).toISOString();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FALLBACK = {
  gratuit: { max_sites: 3, max_published: 1, max_publishes_month: 5, max_versions: 5, custom_domain: false, remove_badge: false, collaboration: false, max_domains: 0, max_collaborators: 0 },
  personnel: { max_sites: 5, max_published: 3, max_publishes_month: 30, max_versions: 20, custom_domain: true, remove_badge: true, collaboration: false, max_domains: 1, max_collaborators: 0 },
  professionnel: { max_sites: 10, max_published: 10, max_publishes_month: 100, max_versions: 50, custom_domain: true, remove_badge: true, collaboration: true, max_domains: 5, max_collaborators: 5 },
  entreprise: { max_sites: 25, max_published: 25, max_publishes_month: 300, max_versions: 100, custom_domain: true, remove_badge: true, collaboration: true, max_domains: 25, max_collaborators: 20 },
  proprietaire: { max_sites: 1000, max_published: 1000, max_publishes_month: 100000, max_versions: 500, custom_domain: true, remove_badge: true, collaboration: true, max_domains: 100, max_collaborators: 50 }   // niveau interne : propriétaire de HelpNaud
};
const NUM_KEYS = { max_sites: [0, 1000], max_published: [0, 1000], max_publishes_month: [0, 100000], max_versions: [1, 1000], max_domains: [0, 1000], max_collaborators: [0, 500] }, BOOL_KEYS = ['custom_domain', 'remove_badge', 'collaboration'];
const STARTER = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mon site</title><style>body{font:18px/1.6 system-ui,sans-serif;margin:0;color:#1c2330}header{background:#1d3b6f;color:#fff;padding:48px 24px;text-align:center}main{max-width:720px;margin:0 auto;padding:32px 24px}</style></head><body><header><h1>Bienvenue</h1><p>Votre site est prêt à être personnalisé.</p></header><main><h2>À propos</h2><p>Modifiez ce texte dans « Mes sites web » ou générez un site complet avec H‑Web.</p></main></body></html>';
const MAINT = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Site temporairement suspendu</title><style>body{font:18px system-ui,sans-serif;background:#f3f5f9;color:#1c2330;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}main{max-width:480px;padding:24px}</style></head><body><main><h1>Site temporairement suspendu</h1><p>Ce site est momentanément indisponible. Veuillez réessayer plus tard.</p><p lang="en" style="color:#667">This site is temporarily unavailable.</p></main></body></html>';

function kvAdapter(fetchImpl) {
  fetchImpl = fetchImpl || fetch;
  const cfg = () => {
    const a = process.env.HWEB_CF_ACCOUNT_ID, n = process.env.HWEB_KV_NAMESPACE_ID, t = process.env.HWEB_CF_KV_TOKEN;
    if (!/^[a-f0-9]{32}$/i.test(a || '') || !/^[a-f0-9]{32}$/i.test(n || '') || !t) throw new PErr(503, 'L’hébergement H-Web n’est pas encore configuré sur le serveur.');
    return { a, n, t };
  };
  const url = (c, key) => 'https://api.cloudflare.com/client/v4/accounts/' + c.a + '/storage/kv/namespaces/' + c.n + '/values/' + encodeURIComponent(key);
  return {
    async put(key, value) {
      const c = cfg(), r = await fetchImpl(url(c, key), { method: 'PUT', headers: { Authorization: 'Bearer ' + c.t, 'Content-Type': 'text/plain; charset=utf-8' }, body: value, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new PErr(502, 'L’hébergement a refusé l’opération (HTTP ' + r.status + ').');
    },
    async del(key) {
      const c = cfg(), r = await fetchImpl(url(c, key), { method: 'DELETE', headers: { Authorization: 'Bearer ' + c.t }, signal: AbortSignal.timeout(20000) });
      if (!r.ok && r.status !== 404) throw new PErr(502, 'L’hébergement a refusé l’opération (HTTP ' + r.status + ').');
    }
  };
}

const hits = new Map();   // limite de débit (meilleur effort, par instance) : 120 requêtes / minute / compte
function limited(uid) { const now = Date.now(), a = (hits.get(uid) || []).filter(t => now - t < 60000); a.push(now); hits.set(uid, a); if (hits.size > 2000) hits.clear(); return a.length > 120; }

/* ---------- fonctions partagées (serveur « Mes sites web » et tâche quotidienne de l'essai) ---------- */
function makeLib(ctx) {
  const { rest, kv, rpc, now, logEvt } = ctx;
  const g = (t, q) => rest('GET', t + '?' + q, null);
  const isEdge = r => r && typeof r.project_id === 'string' && r.project_id.startsWith('ms-') && !r.netlify_site_id && !r.cloudflare_pages;
  async function limitsOf(uid) {
    let tier = 'gratuit', plan = 'gratuit', verified = true;
    try {
      plan = String((await (ctx.planOf ? ctx.planOf(uid) : rpc('hweb_plan_of', { p_uid: uid }))) || 'gratuit');
      const m = await g('hweb_plan_map', 'hn_plan=eq.' + eq(plan) + '&select=tier&limit=1').catch(() => []);
      tier = (m && m[0] && m[0].tier) || (FALLBACK[plan] ? plan : 'gratuit');
    } catch (_) { verified = false; }   // formule illisible : la lecture retombe sur « gratuit » pour les quotas, mais toute décision de facturation s'arrête
    let lim = Object.assign({}, FALLBACK[tier] || FALLBACK.gratuit);
    try { const q = await g('hweb_quotas', 'tier=eq.' + eq(tier) + '&select=*&limit=1'); if (q && q[0]) Object.keys(lim).forEach(k => { if (q[0][k] !== undefined && q[0][k] !== null) lim[k] = q[0][k]; }); } catch (_) {}
    let ov = null;
    try { const o = await g('hweb_user_limits', 'user_id=eq.' + eq(uid) + '&select=limits&limit=1'); if (o && o[0] && o[0].limits) { ov = o[0].limits; Object.keys(lim).forEach(k => { if (ov[k] !== undefined) lim[k] = ov[k]; }); } } catch (_) {}
    // facturation des domaines : domaines gratuits accordés, exemption (propriétaire : permanente)
    const freeDomains = ov && Number.isInteger(Number(ov.free_domains)) ? Math.max(0, Math.min(1000, Number(ov.free_domains))) : 0;
    return Object.assign({ tier, plan, verified, free_domains: freeDomains, domain_exempt: tier === 'proprietaire' || !!(ov && ov.domain_exempt === true) }, lim);
  }
  async function versionHtml(site, vid) {
    const q = vid ? 'id=eq.' + eq(vid) + '&' : '';
    const r = await g('hweb_versions', q + 'site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id) + '&select=id,html,created_at&order=id.desc&limit=1');
    if (!r || !r[0]) throw new PErr(404, 'Version introuvable.');
    return r[0];
  }
  /* exp : date de coupure (ms) inscrite dans la copie en ligne ; le Worker refuse de servir le site après cette date, même si la tâche quotidienne n'a pas tourné. */
  async function putLive(site, html, badge, vid, exp) {
    const rec = { h: html, b: badge ? 1 : 0, v: vid || null, t: now() }; if (exp) rec.x = exp;
    await kv.put('site:' + site.slug, JSON.stringify(rec));
  }
  const settings = async () => { try { return T.readSettings(await g('hweb_settings', 'select=key,value')); } catch (_) { return T.readSettings([]); } };
  const getTrial = async uid => { try { const r = await g('hweb_trial', 'user_id=eq.' + eq(uid) + '&select=*&limit=1'); return r && r[0] || null; } catch (_) { return null; } };
  /* Situation de l'essai d'un compte. start:true → démarre l'essai à la 1re création d'un site (formule gratuite seulement). */
  async function trialState(uid, email, lim, start) {
    const set = await settings();
    if (lim.tier !== 'gratuit') return { phase: 'exempt', set };
    if (!set.trial_enabled) return { phase: 'none', set };
    let row = await getTrial(uid);
    if (!row) {
      const own = ((await g('hweb_sites', 'user_id=eq.' + eq(uid) + '&select=project_id,created_at,netlify_site_id,cloudflare_pages&order=created_at&limit=50').catch(() => [])) || []).filter(isEdge);
      if (!own.length && !start) return { phase: 'not_started', set };
      const key = T.emailKey(email); let startedAt = own.length ? own[0].created_at : iso(now());
      if (key) { try { const o = await g('hweb_trial', 'email_key=eq.' + eq(key) + '&select=user_id,started_at&order=started_at&limit=5'); const other = (o || []).find(x => x.user_id !== uid); if (other && Date.parse(other.started_at) < Date.parse(startedAt)) startedAt = other.started_at; } catch (_) {} }   // même courriel normalisé : l'essai ne repart pas à zéro
      try { const ins = await rest('POST', 'hweb_trial', { user_id: uid, started_at: startedAt, email_key: key }, { Prefer: 'return=representation' }); row = ins && ins[0] || { user_id: uid, started_at: startedAt }; await logEvt({ user_id: uid, project_id: 'trial', kind: 'trial_start', provider: 'edge', detail: null }); }
      catch (_) { row = await getTrial(uid); }
      if (!row) return { phase: 'none', set };   // base non migrée : pas de limitation
    }
    const st = T.status(now(), Date.parse(row.started_at), row.extended_until ? Date.parse(row.extended_until) : null, set);
    return Object.assign(st, { set, row });
  }
  const blocked = ts => ts && (ts.phase === 'grace' || ts.phase === 'expired');
  const expOf = ts => ts && (ts.phase === 'active' || ts.phase === 'grace') ? ts.graceEnd : null;
  /* Met la copie en ligne en accord avec la formule : coupure après la grâce, remise en ligne après abonnement ou prolongation. */
  async function reconcile(uid, email, mailer) {
    const lim = await limitsOf(uid), ts = await trialState(uid, email, lim, false), out = { suspended: 0, reactivated: 0, refreshed: 0 };
    const rows = ((await g('hweb_sites', 'user_id=eq.' + eq(uid) + '&select=*&order=created_at').catch(() => [])) || []).filter(r => isEdge(r) && r.slug);
    const patch = (site, body) => rest('PATCH', 'hweb_sites?id=eq.' + eq(site.id) + '&user_id=eq.' + eq(uid) + (site.rev !== undefined ? '&rev=eq.' + eq(site.rev) : ''), Object.assign({ updated_at: iso(now()) }, site.rev !== undefined ? { rev: Number(site.rev) + 1 } : {}, body), { Prefer: 'return=representation' });
    const want = expOf(ts), wantIso = want ? iso(want) : null;
    const badgeFor = r => lim.remove_badge ? (r.live_exp ? false : r.show_badge !== false) : true;   // formule payante : mention retirée ; gratuite : mention obligatoire
    const lineOk = site => (site.live_exp ? Date.parse(site.live_exp) : null) === (want || null) && (site.show_badge !== false) === badgeFor(site);
    if (ts.phase === 'expired') {
      for (const r of rows.filter(r => r.status === 'published')) {
        const u = await patch(r, { status: 'unpublished', suspended_reason: 'trial', live_exp: null }); if (!u || !u[0]) continue;
        await kv.del('site:' + r.slug); out.suspended++;
        await logEvt({ user_id: uid, project_id: r.project_id, kind: 'trial_suspend', provider: 'edge', detail: r.slug });
      }
      if (out.suspended && ts.row && !ts.row.suspended_at) { try { await rest('PATCH', 'hweb_trial?user_id=eq.' + eq(uid), { suspended_at: iso(now()) }, { Prefer: 'return=minimal' }); } catch (_) {} }
      if (out.suspended && mailer) await mailer('suspended', ts);
      return Object.assign(out, { tier: lim.tier, ts });
    }
    // essai actif / en grâce, ou formule payante / propriétaire / essai désactivé : rafraîchir la date de coupure et remettre en ligne
    let live = rows.filter(r => r.status === 'published').length;
    for (const r of rows.filter(r => r.status === 'published' && !r.frozen && !lineOk(r))) {
      const v = await versionHtml(r, r.published_version_id).catch(() => null); if (!v) continue; const sx = S.sanitize(v.html); if (sx.error) continue;
      const bd = badgeFor(r), u = await patch(r, { live_exp: wantIso, show_badge: bd }); if (!u || !u[0]) continue;
      await putLive(r, sx.html, bd, v.id, want); out.refreshed++;
    }
    for (const r of rows.filter(r => r.status === 'unpublished' && r.suspended_reason === 'trial' && !r.frozen)) {
      if (live >= lim.max_published || !r.published_version_id) continue;
      const v = await versionHtml(r, r.published_version_id).catch(() => null); if (!v) continue; const sx = S.sanitize(v.html); if (sx.error) continue;
      const bd = !lim.remove_badge, u = await patch(r, { status: 'published', suspended_reason: null, live_exp: wantIso, show_badge: bd }); if (!u || !u[0]) continue;
      await putLive(r, sx.html, bd, v.id, want); live++; out.reactivated++;
      await logEvt({ user_id: uid, project_id: r.project_id, kind: 'trial_reactivate', provider: 'edge', detail: r.slug });
    }
    if (out.reactivated && ts.row && ts.row.suspended_at) { try { await rest('PATCH', 'hweb_trial?user_id=eq.' + eq(uid), { suspended_at: null }, { Prefer: 'return=minimal' }); } catch (_) {} }
    return Object.assign(out, { tier: lim.tier, ts });
  }
  /* Domaine personnalisé : interroge Cloudflare, met à jour l'état, branche (ou débranche) le domaine dans KV. */
  async function refreshDomain(row, dom) {
    if (row.status === 'suspended') return row;   // suspendu pour impayé : ne se réactive qu'au retour de l'abonnement
    const r = await dom.get(row.cf_id, row.hostname);
    const sites = await g('hweb_sites', 'id=eq.' + eq(row.site_id) + '&select=slug&limit=1'), slug = sites && sites[0] && sites[0].slug;
    const body = { status: r.status, ssl_status: r.ssl_status, records: r.records, error: r.error, checked_at: iso(now()) };
    if (r.status === 'active' && !row.verified_at) body.verified_at = iso(now());
    await rest('PATCH', 'hweb_domains?id=eq.' + eq(row.id), body, { Prefer: 'return=minimal' });
    if (r.status === 'active' && slug) { await kv.put('host:' + row.hostname, slug); if (row.status !== 'active') await logEvt({ user_id: row.user_id, project_id: 'domain', kind: 'domain_active', provider: 'edge', detail: row.hostname }); }
    if (r.status === 'active' && row.status !== 'active' && row.billable && ctx.onDomainActive) { try { await ctx.onDomainActive(row.user_id); } catch (_) {} }   // début de la facturation ; en cas d'échec, le registre le note et la tâche planifiée réessaie
    else if (row.status === 'active' && r.status !== 'active') await kv.del('host:' + row.hostname);
    return Object.assign({}, row, body);
  }
  return { g, isEdge, limitsOf, versionHtml, putLive, settings, getTrial, trialState, blocked, expOf, reconcile, refreshDomain };
}

async function handle(event, deps) {
  deps = deps || {};
  const rest = deps.rest || L.rest, userFromToken = deps.userFromToken || L.userFromToken, kv = deps.kv || kvAdapter(deps.fetch), now = deps.now || Date.now;
  const staffRoleFn = deps.staffRole || L.staffRole, aalFn = deps.aalOf || L.aalOf, hasFactor = deps.hasVerifiedFactor || L.hasVerifiedFactor;
  const rpc = deps.rpc || ((name, args) => rest('POST', 'rpc/' + name, args));
  if (event.httpMethod === 'OPTIONS') return reply(204, {});
  if (event.httpMethod !== 'POST') throw new PErr(405, 'Méthode non autorisée.');
  if (!L.SB_SECRET && !deps.rest) throw new PErr(503, 'Le serveur n’est pas configuré.');
  const h = event.headers || {}, auth = h.authorization || h.Authorization || '', token = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!token) throw new PErr(401, 'Connectez-vous pour gérer vos sites.');
  const user = await userFromToken(token[1]);
  if (!user) throw new PErr(401, 'Session expirée : reconnectez-vous.');
  if (limited(user.id)) throw new PErr(429, 'Trop de requêtes : patientez une minute.');
  let cmd; try { cmd = JSON.parse(event.body || '{}'); } catch (_) { throw new PErr(400, 'Requête invalide.'); }
  const action = String(cmd.action || '');
  const g = (t, q) => rest('GET', t + '?' + q, null);
  const logEvt = deps.logEvent || (async row => { try { await rest('POST', 'hweb_publish_log', row, { Prefer: 'return=minimal' }); } catch (_) {} });
  const notifyOwner = deps.notifyOwner || (async (uid, kind) => { try { await rest('POST', 'hsec_alerts', { user_id: uid, kind, acked: false }, { Prefer: 'return=minimal' }); } catch (_) {} });
  const isEdge = r => r && typeof r.project_id === 'string' && r.project_id.startsWith('ms-') && !r.netlify_site_id && !r.cloudflare_pages;
  const MAXSTORE = (Number(process.env.HWEB_MAX_STORAGE_MB) || 200) * 1024 * 1024;
  const LIB = makeLib({ rest, kv, rpc, now, planOf: deps.planOf, logEvt, onDomainActive: uid => BILL.sync(uid) });
  const BILL = B.make({ rest, now, stripe: deps.stripe || L.stripe, env: deps.env, logEvt, exemptOf: async uid => { const l = await limitsOf(uid); if (!l.verified) throw new Error('formule du compte non vérifiable'); return !!l.domain_exempt; } });

  /* ---------- formule, quotas, usage ---------- */
  const { limitsOf, versionHtml } = LIB;
  const userRows = uid => g('hweb_sites', 'user_id=eq.' + eq(uid) + '&select=*&order=created_at');
  async function monthPublishes(uid) {
    const d = new Date(now()), start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    try { return ((await g('hweb_publish_log', 'user_id=eq.' + eq(uid) + '&kind=eq.publish&created_at=gte.' + eq(iso(start)) + '&select=id&limit=2000')) || []).length; } catch (_) { return 0; }
  }
  async function usageOf(uid, rows) {
    rows = rows || await userRows(uid); const edge = rows.filter(isEdge);
    return { sites: edge.length, published: edge.filter(r => r.status === 'published').length, publishesMonth: await monthPublishes(uid) };
  }

  /* ---------- accès aux sites (toujours filtré par le compte) ---------- */
  const RANK = { viewer: 1, editor: 2, publisher: 3, owner: 4 }, PERM = { read: 1, edit: 2, publish: 3, owner: 4 };
  /* Accès à un site : propriétaire, ou membre dont le rôle suffit. Sinon « introuvable » (on ne révèle pas l'existence). */
  async function mySite(id, perm) {
    if (typeof id !== 'string' || !UUID.test(id)) throw new PErr(400, 'Site invalide.');
    const r = await g('hweb_sites', 'id=eq.' + eq(id) + '&select=*&limit=1'), row = r && r[0];
    if (!row || !isEdge(row)) throw new PErr(404, 'Site introuvable.');
    const need = PERM[perm || 'owner'];
    if (row.user_id === user.id) { row.__role = 'owner'; return row; }
    let role = null; try { const m = await g('hweb_site_members', 'site_id=eq.' + eq(id) + '&user_id=eq.' + eq(user.id) + '&select=role&limit=1'); role = m && m[0] && m[0].role; } catch (_) {}
    if (!role || !RANK[role] || RANK[role] < need) throw new PErr(404, 'Site introuvable.');
    row.__role = role; return row;
  }
  async function requireStaff() {
    if (!(await staffRoleFn(user))) throw new PErr(403, 'Réservé à l’administration de HelpNaud.');
    if (aalFn(token[1]) !== 'aal2' || !(await hasFactor(user.id, true))) throw new PErr(403, 'Validez d’abord votre double authentification (H-Sécurité).');
  }
  const pub = r => ({ id: r.id, label: r.label || 'Sans titre', status: r.status || 'draft', slug: r.slug || null, url: r.slug && r.status === 'published' ? siteUrl(r.slug) : null, publishedAt: r.published_at || null, publishedVersionId: r.published_version_id || null, frozen: !!r.frozen, frozenBy: r.frozen ? (r.frozen_by || 'owner') : null, createdAt: r.created_at, updatedAt: r.updated_at || r.created_at, rev: Number(r.rev) || 1, suspendedReason: r.suspended_reason || null });
  const cleanLabel = v => { const s = String(v == null ? '' : v).replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 80); if (!s) throw new PErr(400, 'Donnez un nom à votre site.'); return s; };

  /* Contrôle de révision atomique : un seul enregistrement gagne si deux appareils partent de la même révision. */
  async function bump(site, expect, extra) {
    if (site.rev === undefined || site.rev === null) { await rest('PATCH', 'hweb_sites?id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id), Object.assign({ updated_at: iso(now()) }, extra || {}), { Prefer: 'return=minimal' }); return; }   // base non migrée : pas de contrôle
    const rows = await rest('PATCH', 'hweb_sites?id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id) + '&rev=eq.' + eq(expect), Object.assign({ rev: expect + 1, updated_at: iso(now()) }, extra || {}), { Prefer: 'return=representation' });
    if (!rows || !rows[0]) { const cur = await g('hweb_sites', 'id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id) + '&select=rev&limit=1'); throw new PErr(409, 'Ce site a été modifié ailleurs (autre appareil ou autre onglet). Vos modifications n’ont pas été perdues : elles restent dans l’éditeur.', { conflict: true, rev: cur && cur[0] ? Number(cur[0].rev) : null }); }
    Object.assign(site, rows[0]);
  }
  function wantRev(c, site, required) {
    if (c.rev === undefined || c.rev === null) { if (required) throw new PErr(400, 'Révision manquante : rechargez le site.'); return site.rev === undefined ? undefined : Number(site.rev); }
    const n = Number(c.rev); if (!Number.isInteger(n) || n < 1) throw new PErr(400, 'Révision invalide.');
    if (site.rev !== undefined && Number(site.rev) !== n) throw new PErr(409, 'Ce site a été modifié ailleurs (autre appareil ou autre onglet). Vos modifications n’ont pas été perdues : elles restent dans l’éditeur.', { conflict: true, rev: Number(site.rev) });
    return n;
  }
  async function addVersion(site, html, source, note, lim) {
    const bytes = Buffer.byteLength(html), vs = await g('hweb_versions', 'user_id=eq.' + eq(site.user_id) + '&select=bytes&limit=5000');
    if ((vs || []).reduce((n, v) => n + (v.bytes || 0), 0) + bytes > MAXSTORE) throw new PErr(413, 'Espace de stockage atteint : supprimez d’anciennes versions ou des sites.', { quota: 'storage' });
    const ins = await rest('POST', 'hweb_versions', Object.assign({ site_id: site.id, user_id: site.user_id, html, bytes, source, note: note ? String(note).replace(/[<>]/g, '').slice(0, 200) : null }, site.user_id !== user.id ? { author_id: user.id } : {}), { Prefer: 'return=representation' });
    const v = ins && ins[0]; if (!v) throw new PErr(502, 'Enregistrement impossible.');
    const list = await g('hweb_versions', 'site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id) + '&select=id&order=id.asc&limit=2000');
    let extra = (list || []).length - lim.max_versions;
    for (const o of (list || [])) { if (extra <= 0) break; if (o.id === v.id || o.id === site.published_version_id) continue; await rest('DELETE', 'hweb_versions?id=eq.' + eq(o.id) + '&site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id), undefined, { Prefer: 'return=minimal' }); extra--; }
    return v.id;
  }
  async function slugFree(slug, ownId) { const r = await g('hweb_sites', 'slug=eq.' + eq(slug) + '&select=id&limit=1'); return !(r && r[0]) || r[0].id === ownId; }
  async function suggestions(base, ownId) {
    const out = [], tries = [base + '-2', base + '-3', base + '-' + crypto.randomBytes(2).toString('hex'), base + '-site'];
    for (const t of tries) { const s = t.slice(0, 40).replace(/-+$/, ''); if (!S.slugProblem(s, false) && await slugFree(s, ownId)) out.push(s); if (out.length >= 3) break; }
    return out;
  }
  const putLive = LIB.putLive;
  async function publishSite(site, opts) {
    const expect = wantRev({ rev: opts.rev }, site, false);
    if (!user.confirmed) throw new PErr(403, 'Confirmez d’abord votre adresse courriel (lien reçu à l’inscription) pour publier.');
    if (site.frozen) { await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'refused', provider: 'edge', detail: 'site gelé' }); throw new PErr(423, site.frozen_by === 'staff' ? 'Ce site est suspendu par l’administration de HelpNaud. Contactez le support.' : 'Ce site est gelé. Dégelez-le dans H-Sécurité avant de republier.', { frozen: true }); }
    const lim = await limitsOf(site.user_id), rows = await userRows(site.user_id), use = await usageOf(site.user_id, rows), staff = !!(await staffRoleFn(user));
    const ts = await LIB.trialState(site.user_id, null, lim, false);
    if (LIB.blocked(ts)) { await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'refused', provider: 'edge', detail: 'essai terminé' }); throw new PErr(403, 'Votre période Découverte est terminée. Choisissez un abonnement HelpNaud admissible pour publier ou mettre à jour votre site en ligne (vos sites et leurs versions sont conservés).', { trial: ts.phase }); }
    const exp = LIB.expOf(ts);
    if (site.status !== 'published' && use.published >= lim.max_published) throw new PErr(403, 'Votre formule permet ' + lim.max_published + ' site(s) publié(s) en même temps. Dépubliez un site ou changez de formule.', { quota: 'published', limit: lim.max_published });
    if (use.publishesMonth >= lim.max_publishes_month) { await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'refused', provider: 'edge', detail: 'quota' }); throw new PErr(429, 'Limite de publications du mois atteinte (' + lim.max_publishes_month + ').', { quota: 'month', limit: lim.max_publishes_month }); }
    let slug = site.slug;
    if (!slug) {   // 1re publication : l'adresse est attribuée maintenant et ne changera plus (réservé au propriétaire)
      if (site.__role && site.__role !== 'owner') throw new PErr(403, 'Seul le propriétaire du site peut choisir son adresse à la première publication.');
      slug = S.normSlug(opts.slug); const prob = S.slugProblem(slug, staff);
      if (prob) throw new PErr(400, prob, { suggestions: [] });
      if (!(await slugFree(slug, site.id))) throw new PErr(409, 'Ce nom est déjà utilisé.', { taken: true, suggestions: await suggestions(slug, site.id) });
      try { await rest('PATCH', 'hweb_sites?id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id), { slug }, { Prefer: 'return=minimal' }); }
      catch (e) { if (/rest 409/.test(e.message)) throw new PErr(409, 'Ce nom vient d’être pris.', { taken: true, suggestions: await suggestions(slug, site.id) }); throw e; }
      site.slug = slug;
    }
    const v = await versionHtml(site, opts.versionId), s = S.sanitize(v.html);
    if (s.error) throw new PErr(400, s.error);
    const badge = !lim.remove_badge || opts.keepBadge === true;
    const before = { status: site.status || 'draft', published_version_id: site.published_version_id || null, published_at: site.published_at || null, show_badge: site.show_badge };
    await bump(site, expect, { status: 'published', suspended_reason: null, published_version_id: v.id, published_at: iso(now()), show_badge: badge, live_exp: exp ? iso(exp) : null });   // conflit détecté AVANT toute mise en ligne
    try { await putLive(site, s.html, badge, v.id, exp); }
    catch (e) { await rest('PATCH', 'hweb_sites?id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id), before, { Prefer: 'return=minimal' }).catch(() => {}); throw e; }
    await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'publish', provider: 'edge', detail: slug + (site.__role && site.__role !== 'owner' ? ' (par un membre)' : '') });
    return { url: siteUrl(slug), slug, versionId: v.id, rev: Number(site.rev) || undefined };
  }

  async function sharedWithMe() {
    const out = []; let ms = []; try { ms = (await g('hweb_site_members', 'user_id=eq.' + eq(user.id) + '&select=site_id,role&limit=50')) || []; } catch (_) { return out; }
    for (const m of ms) { const r = await g('hweb_sites', 'id=eq.' + eq(m.site_id) + '&select=*&limit=1').catch(() => null); if (r && r[0] && isEdge(r[0])) out.push(Object.assign(pub(r[0]), { role: m.role })); }
    return out;
  }
  const pubDom = d => ({ id: d.id, hostname: d.hostname, status: d.status, sslStatus: d.ssl_status || null, records: Array.isArray(d.records) ? d.records : [], error: d.error || null, createdAt: d.created_at, verifiedAt: d.verified_at || null, billable: !!d.billable, priceCents: d.billable ? Number(d.price_cents) || 0 : null });
  const dom = deps.domains || D.adapter(deps.fetch);
  const ROLES = ['viewer', 'editor', 'publisher'], sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
  const sendMail = deps.sendMail || (async (to, m) => {
    const key = process.env.RESEND_API_KEY || ''; if (!key || !to) return false;
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: process.env.INVITE_FROM || 'HelpNaud <noreply@helpnaud.ai>', to: [to], subject: m.subject, text: m.text, html: m.html }) });
    return r.ok;
  });
  /* ---------- actions ---------- */
  if (action === 'overview') {
    let rc = null; try { rc = await LIB.reconcile(user.id, user.email); } catch (_) {}
    const rows = await userRows(user.id), lim = await limitsOf(user.id), use = await usageOf(user.id, rows);
    const ts = rc && rc.ts ? rc.ts : await LIB.trialState(user.id, user.email, lim, false);
    const trial = { phase: ts.phase, enabled: !!(ts.set && ts.set.trial_enabled), trialDays: ts.set ? ts.set.trial_days : 30, graceDays: ts.set ? ts.set.grace_days : 7 };
    if (ts.expiry) Object.assign(trial, { startedAt: iso(ts.startedMs), expiry: iso(ts.expiry), graceEnd: iso(ts.graceEnd), retentionEnd: iso(ts.retentionEnd), daysLeft: ts.daysLeft, graceDaysLeft: ts.graceDaysLeft, retentionDaysLeft: ts.retentionDaysLeft });
    return reply(200, { trial, baseDomain: baseDomain(), quota: { tier: lim.tier, limits: lim, usage: use }, sites: rows.filter(isEdge).map(pub), shared: await sharedWithMe(), legacy: rows.filter(r => !isEdge(r) && (r.netlify_site_id || r.cloudflare_pages)).map(r => ({ projectId: r.project_id, label: r.label || null, frozen: !!r.frozen })), emailConfirmed: !!user.confirmed });
  }
  if (action === 'create') {
    const label = cleanLabel(cmd.label), lim = await limitsOf(user.id), use = await usageOf(user.id);
    const ts = await LIB.trialState(user.id, user.email, lim, true);
    if (LIB.blocked(ts)) throw new PErr(403, 'Votre période Découverte est terminée. Choisissez un abonnement HelpNaud admissible pour créer de nouveaux sites (vos sites existants sont conservés).', { trial: ts.phase });
    if (use.sites >= lim.max_sites) throw new PErr(403, 'Votre formule permet ' + lim.max_sites + ' site(s). Supprimez un site ou changez de formule.', { quota: 'sites', limit: lim.max_sites });
    let html, source = 'blank', notes = [];
    if (typeof cmd.html === 'string' && cmd.html.trim()) {
      const s = S.sanitize(cmd.html, { wrap: cmd.source === 'import' }); if (s.error) throw new PErr(400, s.error);
      html = s.html; notes = s.notes; source = cmd.source === 'import' ? 'import' : 'ia';
    } else html = STARTER;
    const ins = await rest('POST', 'hweb_sites', { user_id: user.id, project_id: 'ms-' + crypto.randomBytes(5).toString('hex'), label, status: 'draft' }, { Prefer: 'return=representation' });
    const site = ins && ins[0]; if (!site) throw new PErr(502, 'Création impossible.');
    try { await addVersion(site, html, source, null, lim); } catch (e) { await rest('DELETE', 'hweb_sites?id=eq.' + eq(site.id) + '&user_id=eq.' + eq(user.id), undefined, { Prefer: 'return=minimal' }); throw e; }
    await logEvt({ user_id: user.id, project_id: site.project_id, kind: 'create', provider: 'edge', detail: source });
    return reply(200, { site: pub(site), notes });
  }
  if (action === 'get' || action === 'getVersion') {
    const site = await mySite(cmd.id, 'read'), vs = await g('hweb_versions', 'site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id) + '&select=id,bytes,note,source,created_at&order=id.desc&limit=300');
    const cur = await versionHtml(site, action === 'getVersion' ? cmd.versionId : null);
    return reply(200, { role: site.__role, site: pub(site), versions: vs || [], versionId: cur.id, html: cur.html });
  }
  if (action === 'save') {
    const site = await mySite(cmd.id, 'edit'), lim = await limitsOf(site.user_id), s = S.sanitize(cmd.html); if (s.error) throw new PErr(400, s.error);
    const expect = wantRev(cmd, site, true);
    const last = await versionHtml(site, null).catch(() => null);
    if (last && last.html === s.html) return reply(200, { unchanged: true, versionId: last.id, notes: s.notes, rev: Number(site.rev) || undefined });
    await bump(site, expect);   // atomique : un seul des deux appareils passe
    const id = await addVersion(site, s.html, ['ia', 'import', 'edit'].includes(cmd.source) ? cmd.source : 'edit', cmd.note, lim);
    return reply(200, { versionId: id, notes: s.notes, rev: Number(site.rev) || undefined });
  }
  if (action === 'rename') { const site = await mySite(cmd.id), label = cleanLabel(cmd.label); await bump(site, wantRev(cmd, site, false), { label }); return reply(200, { ok: true, rev: Number(site.rev) || undefined }); }
  if (action === 'checkSlug') {
    const slug = S.normSlug(cmd.slug), staff = !!(await staffRoleFn(user)), prob = S.slugProblem(slug, staff);
    if (prob) return reply(200, { slug, available: false, reason: prob, suggestions: [] });
    const own = typeof cmd.id === 'string' && UUID.test(cmd.id) ? cmd.id : null, ok = await slugFree(slug, own);
    return reply(200, { slug, available: ok, reason: ok ? null : 'Ce nom est déjà utilisé.', url: siteUrl(slug), suggestions: ok ? [] : await suggestions(slug, own) });
  }
  if (action === 'publish') {
    if (cmd.confirmed !== true) throw new PErr(400, 'Confirmez la mise en ligne.');
    return reply(200, await publishSite(await mySite(cmd.id, 'publish'), { slug: cmd.slug, versionId: cmd.versionId, keepBadge: cmd.keepBadge, rev: cmd.rev }));
  }
  if (action === 'unpublish') {
    const site = await mySite(cmd.id, 'publish'); if (cmd.confirmed !== true) throw new PErr(400, 'Confirmez l’opération.');
    if (site.frozen) throw new PErr(423, 'Ce site est gelé : dégelez-le d’abord.');
    const expect = wantRev(cmd, site, false);
    await bump(site, expect, { status: 'unpublished', live_exp: null });
    if (site.slug) await kv.del('site:' + site.slug);
    await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'unpublish', provider: 'edge', detail: site.slug || null });
    return reply(200, { ok: true, rev: Number(site.rev) || undefined });
  }
  if (action === 'restore') {
    const site = await mySite(cmd.id, 'edit'), lim = await limitsOf(site.user_id), v = await versionHtml(site, cmd.versionId), expect = wantRev(cmd, site, true);
    if (cmd.publish === true && RANK[site.__role] < 3) throw new PErr(403, 'Votre rôle ne permet pas de publier.');
    await bump(site, expect);
    const id = await addVersion(site, v.html, 'restore', 'Restauration de la version n° ' + v.id, lim);
    await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'restore', provider: 'edge', detail: String(v.id) });
    if (cmd.publish === true) { if (RANK[site.__role] < 3) throw new PErr(403, 'Votre rôle ne permet pas de publier.'); const fresh = await mySite(site.id, 'publish'); return reply(200, Object.assign({ versionId: id }, await publishSite(fresh, { versionId: id, rev: fresh.rev }))); }
    return reply(200, { versionId: id, rev: Number(site.rev) || undefined });
  }
  if (action === 'deleteVersion') {
    const site = await mySite(cmd.id); if (cmd.versionId === site.published_version_id) throw new PErr(409, 'La version publiée ne peut pas être supprimée.');
    const all = await g('hweb_versions', 'site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(user.id) + '&select=id&limit=2000'); if ((all || []).length <= 1) throw new PErr(409, 'Un site doit conserver au moins une version.');
    await rest('DELETE', 'hweb_versions?id=eq.' + eq(cmd.versionId) + '&site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(user.id), undefined, { Prefer: 'return=minimal' });
    return reply(200, { ok: true });
  }
  if (action === 'delete') {
    const site = await mySite(cmd.id); if (cmd.confirmed !== true) throw new PErr(400, 'Confirmez la suppression.');
    if (site.frozen && site.frozen_by === 'staff') throw new PErr(423, 'Ce site est suspendu par l’administration de HelpNaud. Contactez le support.');
    const delDoms = ((await g('hweb_domains', 'site_id=eq.' + eq(site.id) + '&select=id,cf_id,hostname,billable').catch(() => [])) || []);
    for (const d of delDoms) { await dom.del(d.cf_id); await kv.del('host:' + d.hostname); }   // retire les domaines chez l'hébergeur avant de supprimer le site
    if (site.slug && site.status === 'published') await kv.del('site:' + site.slug);
    await rest('DELETE', 'hweb_sites?id=eq.' + eq(site.id) + '&user_id=eq.' + eq(user.id), undefined, { Prefer: 'return=minimal' });
    if (delDoms.some(d => d.billable)) await BILL.sync(user.id).catch(() => {});   // arrêt de la facturation des domaines du site supprimé
    await logEvt({ user_id: user.id, project_id: site.project_id, kind: 'delete', provider: 'edge', detail: site.slug || null });
    return reply(200, { ok: true });
  }

  /* ---------- collaboration : membres et invitations (propriétaire seulement) ---------- */
  if (action === 'memberList') {
    const site = await mySite(cmd.id), lim = await limitsOf(site.user_id);
    const ms = (await g('hweb_site_members', 'site_id=eq.' + eq(site.id) + '&select=user_id,role,email,created_at&order=created_at')) || [];
    const inv = ((await g('hweb_site_invites', 'site_id=eq.' + eq(site.id) + '&used_at=is.null&select=id,email,role,created_at,expires_at&order=created_at')) || []).filter(i => Date.parse(i.expires_at) > now());
    return reply(200, { members: ms, invites: inv, allowed: !!lim.collaboration && lim.max_collaborators > 0, max: lim.max_collaborators });
  }
  if (action === 'memberInvite') {
    const site = await mySite(cmd.id), lim = await limitsOf(site.user_id), role = String(cmd.role || ''), email = String(cmd.email || '').trim().toLowerCase();
    if (!lim.collaboration || !(lim.max_collaborators > 0)) throw new PErr(403, 'La collaboration n’est pas incluse dans votre formule.', { quota: 'collab' });
    if (!ROLES.includes(role)) throw new PErr(400, 'Rôle invalide.');
    if (email.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(email)) throw new PErr(400, 'Adresse courriel invalide.');
    if (email === String(user.email || '').toLowerCase()) throw new PErr(400, 'Vous êtes déjà propriétaire de ce site.');
    const ms = (await g('hweb_site_members', 'site_id=eq.' + eq(site.id) + '&select=user_id,email')) || [];
    if (ms.some(m => String(m.email || '').toLowerCase() === email)) throw new PErr(409, 'Cette personne a déjà accès à ce site.');
    const pend = ((await g('hweb_site_invites', 'site_id=eq.' + eq(site.id) + '&used_at=is.null&select=id,email,expires_at')) || []).filter(i => Date.parse(i.expires_at) > now());
    const others = pend.filter(i => String(i.email).toLowerCase() !== email);
    if (ms.length + others.length >= lim.max_collaborators) throw new PErr(403, 'Votre formule permet ' + lim.max_collaborators + ' collaborateur(s) par site.', { quota: 'collab', limit: lim.max_collaborators });
    for (const o of pend.filter(i => String(i.email).toLowerCase() === email)) await rest('DELETE', 'hweb_site_invites?id=eq.' + eq(o.id) + '&site_id=eq.' + eq(site.id), undefined, { Prefer: 'return=minimal' });
    const token = crypto.randomBytes(24).toString('base64url'), link = (process.env.SITE_URL || 'https://helpnaud.ai').replace(/\/$/, '') + '/#hweb-join=' + token;
    await rest('POST', 'hweb_site_invites', { site_id: site.id, email, role, token_hash: sha(token), invited_by: user.id, expires_at: iso(now() + 7 * 86400000) }, { Prefer: 'return=minimal' });
    const rl = { viewer: 'lecture seule', editor: 'modification', publisher: 'modification et publication' }[role];
    const text = 'Bonjour,\n\n' + (user.email || 'Un utilisateur HelpNaud') + ' vous invite à collaborer sur le site « ' + site.label + ' » dans HelpNaud H‑Web (accès : ' + rl + ').\n\nPour accepter, connectez-vous avec cette adresse courriel puis ouvrez : ' + link + '\n\nL’invitation est valable 7 jours. Si vous ne connaissez pas cette personne, ignorez ce message.\n\nHelpNaud — Powered by FINECIA GROUPE';
    const esc2 = x => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const html = '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#1a2233;line-height:1.5"><p>Bonjour,</p><p>' + esc2(user.email || 'Un utilisateur HelpNaud') + ' vous invite à collaborer sur le site « ' + esc2(site.label) + ' » dans HelpNaud H‑Web (accès : ' + esc2(rl) + ').</p><p><a href="' + esc2(link) + '" style="display:inline-block;background:#1d3b6f;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Accepter l’invitation</a></p><p style="color:#667;font-size:13px">Connectez-vous avec cette adresse courriel. L’invitation est valable 7 jours. Si vous ne connaissez pas cette personne, ignorez ce message.</p></div>';
    const emailed = await sendMail(email, { subject: 'Invitation à collaborer sur un site HelpNaud H‑Web', text, html }).catch(() => false);
    await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'member_invite', provider: 'edge', detail: role });
    return reply(200, { ok: true, emailed: !!emailed, link: emailed ? undefined : link });
  }
  if (action === 'inviteRevoke') {
    const site = await mySite(cmd.id); if (typeof cmd.inviteId !== 'string' || !UUID.test(cmd.inviteId)) throw new PErr(400, 'Invitation invalide.');
    await rest('DELETE', 'hweb_site_invites?id=eq.' + eq(cmd.inviteId) + '&site_id=eq.' + eq(site.id), undefined, { Prefer: 'return=minimal' });
    return reply(200, { ok: true });
  }
  if (action === 'memberRemove' || action === 'memberRole') {
    const site = await mySite(cmd.id); if (typeof cmd.userId !== 'string' || !UUID.test(cmd.userId)) throw new PErr(400, 'Membre invalide.');
    if (action === 'memberRole') { if (!ROLES.includes(cmd.role)) throw new PErr(400, 'Rôle invalide.'); await rest('PATCH', 'hweb_site_members?site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(cmd.userId), { role: cmd.role }, { Prefer: 'return=minimal' }); await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'member_role', provider: 'edge', detail: cmd.role }); }
    else { await rest('DELETE', 'hweb_site_members?site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(cmd.userId), undefined, { Prefer: 'return=minimal' }); await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'member_remove', provider: 'edge', detail: 'révocation' }); }
    return reply(200, { ok: true });
  }
  if (action === 'leaveSite') {
    const site = await mySite(cmd.id, 'read'); if (site.__role === 'owner') throw new PErr(400, 'Le propriétaire ne peut pas quitter son propre site.');
    await rest('DELETE', 'hweb_site_members?site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(user.id), undefined, { Prefer: 'return=minimal' });
    await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'member_remove', provider: 'edge', detail: 'départ' });
    return reply(200, { ok: true });
  }
  if (action === 'joinInvite') {
    if (!user.confirmed) throw new PErr(403, 'Confirmez d’abord votre adresse courriel pour accepter une invitation.');
    const tk = String(cmd.token || ''); if (!/^[A-Za-z0-9_-]{20,80}$/.test(tk)) throw new PErr(400, 'Invitation invalide ou expirée.');
    const r = await g('hweb_site_invites', 'token_hash=eq.' + eq(sha(tk)) + '&select=*&limit=1'), inv = r && r[0];
    if (!inv || inv.used_at || Date.parse(inv.expires_at) <= now()) throw new PErr(400, 'Invitation invalide ou expirée.');
    if (String(inv.email).toLowerCase() !== String(user.email || '').toLowerCase()) throw new PErr(403, 'Cette invitation n’est pas destinée à ce compte. Connectez-vous avec l’adresse courriel invitée.');
    const sr = await g('hweb_sites', 'id=eq.' + eq(inv.site_id) + '&select=*&limit=1'), site = sr && sr[0];
    if (!site || !isEdge(site)) throw new PErr(404, 'Ce site n’existe plus.');
    if (site.user_id === user.id) throw new PErr(400, 'Vous êtes déjà propriétaire de ce site.');
    const lim = await limitsOf(site.user_id), ms = (await g('hweb_site_members', 'site_id=eq.' + eq(site.id) + '&select=user_id')) || [];
    const existing = ms.some(m => m.user_id === user.id);
    if (!existing && ms.length >= lim.max_collaborators) throw new PErr(403, 'Le propriétaire a atteint le nombre de collaborateurs permis par sa formule.');
    if (existing) await rest('PATCH', 'hweb_site_members?site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(user.id), { role: inv.role }, { Prefer: 'return=minimal' });
    else await rest('POST', 'hweb_site_members', { site_id: site.id, user_id: user.id, role: inv.role, email: String(user.email || '').toLowerCase(), added_by: inv.invited_by }, { Prefer: 'return=minimal' });
    await rest('PATCH', 'hweb_site_invites?id=eq.' + eq(inv.id), { used_at: iso(now()) }, { Prefer: 'return=minimal' });
    await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'member_join', provider: 'edge', detail: inv.role });
    return reply(200, { siteId: site.id, role: inv.role, label: site.label });
  }

  /* ---------- domaines personnalisés (propriétaire seulement, formule avec domaine) ---------- */
  if (/^domain/.test(action)) {
    const site = await mySite(cmd.id), lim = await limitsOf(site.user_id);
    const billingInfo = async (uid, l, all) => {
      const included = l.max_domains + (l.free_domains || 0), paidRows = all.filter(r => r.billable);
      const info = { included, paidCount: paidRows.length, monthlyExtraCents: paidRows.reduce((a, r) => a + (Number(r.price_cents) || 0), 0), canBuy: false };
      if (all.length >= included && l.custom_domain && !l.domain_exempt) { const q = await BILL.quote(uid, l, paidRows.length).catch(() => ({ available: false })); if (q.available) Object.assign(info, { canBuy: true, unitCents: q.unitCents, interval: q.interval, chargeCents: q.chargeCents }); else if (q.reason && q.reason !== 'off') info.reason = q.reason; }
      return info;
    };
    const mine = async () => { if (typeof cmd.domainId !== 'string' || !UUID.test(cmd.domainId)) throw new PErr(400, 'Domaine invalide.'); const r = await g('hweb_domains', 'id=eq.' + eq(cmd.domainId) + '&site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id) + '&select=*&limit=1'); if (!r || !r[0]) throw new PErr(404, 'Domaine introuvable.'); return r[0]; };
    if (action === 'domainList') {
      const all = (await g('hweb_domains', 'user_id=eq.' + eq(site.user_id) + '&select=id,site_id,billable,price_cents')) || [], rows = (await g('hweb_domains', 'site_id=eq.' + eq(site.id) + '&user_id=eq.' + eq(site.user_id) + '&select=*&order=created_at')) || [];
      return reply(200, { domains: rows.map(pubDom), allowed: !!lim.custom_domain && lim.max_domains > 0, max: lim.max_domains, used: all.length, cnameTarget: process.env.HWEB_CNAME_TARGET || null, billing: await billingInfo(site.user_id, lim, all), siteHasAddress: !!site.slug });
    }
    if (action === 'domainAdd') {
      if (cmd.confirmed !== true) throw new PErr(400, 'Confirmez l’ajout du domaine.');
      if (!lim.custom_domain || !(lim.max_domains > 0)) throw new PErr(403, 'Le domaine personnalisé n’est pas inclus dans votre formule.', { quota: 'domains' });
      if (!site.slug) throw new PErr(400, 'Publiez d’abord le site une première fois : son adresse HelpNaud est nécessaire.');
      if (site.frozen) throw new PErr(423, 'Ce site est gelé.');
      const staff = !!(await staffRoleFn(user)), host = D.parseHostname(cmd.hostname, { baseDomain: baseDomain(), staff });
      const used = (await g('hweb_domains', 'user_id=eq.' + eq(site.user_id) + '&select=id,billable')) || [];
      let paid = null;
      if (used.length >= lim.max_domains + (lim.free_domains || 0)) {   // au-delà du quota inclus : domaine payant, seulement si la facturation est activée ET confirmée par le client
        const q = await BILL.quote(site.user_id, lim, used.filter(r => r.billable).length);
        if (!q.available) throw new PErr(403, q.reason && q.reason !== 'off' ? q.reason : 'Votre formule permet ' + lim.max_domains + ' domaine(s).', { quota: 'domains', limit: lim.max_domains });
        // le client doit avoir confirmé EXACTEMENT le montant actuel ; si le tarif a changé entre-temps, il doit reconfirmer
        if (cmd.confirmPaid !== true || Number(cmd.confirmChargeCents) !== q.chargeCents) return reply(200, { needsPaidConfirm: true, unitCents: q.unitCents, interval: q.interval, chargeCents: q.chargeCents, priceChanged: cmd.confirmPaid === true });
        paid = q;
      }
      const ex = await g('hweb_domains', 'hostname=eq.' + eq(host) + '&select=id&limit=1'); if (ex && ex[0]) throw new PErr(409, 'Ce domaine est déjà utilisé.');
      let cf; try { cf = await dom.create(host); } catch (e) { if (e instanceof D.DErr) throw new PErr(e.status, e.message, e.extra); throw e; }
      let row;
      try { const ins = await rest('POST', 'hweb_domains', Object.assign({ site_id: site.id, user_id: site.user_id, hostname: host, cf_id: cf.cf_id, status: cf.status, ssl_status: cf.ssl_status, records: cf.records, error: cf.error }, paid ? { billable: true, price_cents: paid.unitCents, paid_confirmed_at: iso(now()) } : {}), { Prefer: 'return=representation' }); row = ins && ins[0]; }
      catch (e) { await dom.del(cf.cf_id).catch(() => {}); if (/rest 409/.test(e.message)) throw new PErr(409, 'Ce domaine est déjà utilisé.'); throw e; }
      if (!row) { await dom.del(cf.cf_id).catch(() => {}); throw new PErr(502, 'Ajout impossible.'); }
      if (paid) {   // la facturation commence à l'activation du domaine (DNS validé + HTTPS), regroupée avec l'abonnement
        await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'domain_paid', provider: 'edge', detail: host + ' ' + paid.unitCents + 'c/' + paid.interval });
      }
      await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'domain_add', provider: 'edge', detail: host });
      return reply(200, { domain: pubDom(row), billed: !!paid });
    }
    if (action === 'domainCheck') {
      const row = await mine(); let out;
      try { out = await LIB.refreshDomain(row, dom); } catch (e) { if (e instanceof D.DErr) throw new PErr(e.status, e.message, e.extra); throw e; }
      return reply(200, { domain: pubDom(out) });
    }
    if (action === 'domainRemove') {
      const row = await mine(); if (cmd.confirmed !== true) throw new PErr(400, 'Confirmez la suppression du domaine.');
      try { await dom.del(row.cf_id); } catch (e) { if (e instanceof D.DErr) throw new PErr(e.status, e.message, e.extra); throw e; }
      await kv.del('host:' + row.hostname);
      await rest('DELETE', 'hweb_domains?id=eq.' + eq(row.id) + '&site_id=eq.' + eq(site.id), undefined, { Prefer: 'return=minimal' });
      await logEvt({ user_id: site.user_id, project_id: site.project_id, kind: 'domain_remove', provider: 'edge', detail: row.hostname });
      if (row.billable) await BILL.sync(site.user_id).catch(() => {});   // arrêt de la facturation future ; en cas d'échec, la tâche planifiée réessaie
      return reply(200, { ok: true, billingStopped: !!row.billable });
    }
  }

  /* ---------- gel / dégel (propriétaire ou administration) ---------- */
  async function freezeSite(row, by, reason) {
    if (row.frozen) return { frozen: true };
    if (row.slug && row.status === 'published') await kv.put('site:' + row.slug, JSON.stringify({ h: MAINT, b: 0, t: now() }));
    await rest('PATCH', 'hweb_sites?id=eq.' + eq(row.id) + '&user_id=eq.' + eq(row.user_id), { frozen: true, frozen_at: iso(now()), frozen_by: by, frozen_reason: String(reason || '').replace(/[<>]/g, '').slice(0, 200) || null }, { Prefer: 'return=minimal' });
    await logEvt({ user_id: row.user_id, project_id: row.project_id, kind: 'freeze', provider: 'edge', detail: by });
    if (by !== 'owner') await notifyOwner(row.user_id, 'site_frozen');
    return { frozen: true };
  }
  async function unfreezeSite(row, by) {
    if (!row.frozen) return { frozen: false };
    if (row.frozen_by === 'staff' && by !== 'staff') throw new PErr(403, 'Ce site a été suspendu par l’administration de HelpNaud. Contactez le support pour le rétablir.');
    if (row.slug && row.status === 'published') {
      const v = await versionHtml(row, row.published_version_id), s = S.sanitize(v.html); if (s.error) throw new PErr(400, s.error);
      const lim2 = await limitsOf(row.user_id), ts2 = await LIB.trialState(row.user_id, null, lim2, false);
      if (LIB.blocked(ts2)) { await rest('PATCH', 'hweb_sites?id=eq.' + eq(row.id) + '&user_id=eq.' + eq(row.user_id), { status: 'unpublished', suspended_reason: 'trial', live_exp: null }, { Prefer: 'return=minimal' }); await kv.del('site:' + row.slug); }
      else await putLive(row, s.html, row.show_badge !== false, v.id, LIB.expOf(ts2));
    }
    await rest('PATCH', 'hweb_sites?id=eq.' + eq(row.id) + '&user_id=eq.' + eq(row.user_id), { frozen: false, frozen_at: null, frozen_by: null, frozen_reason: null }, { Prefer: 'return=minimal' });
    await logEvt({ user_id: row.user_id, project_id: row.project_id, kind: 'unfreeze', provider: 'edge', detail: by });
    return { frozen: false };
  }
  if (action === 'freeze' || action === 'unfreeze') {
    const site = await mySite(cmd.id); if (cmd.confirmed !== true) throw new PErr(400, 'Confirmez l’opération.');
    return reply(200, action === 'freeze' ? await freezeSite(site, 'owner', cmd.reason) : await unfreezeSite(site, 'owner'));
  }

  /* ---------- administration HelpNaud (rôle + double authentification validée) ---------- */
  if (/^(staff|quotas|userLimit|planMap|trial|billing)/.test(action)) {
    await requireStaff();
    if (action === 'staffList') {
      const rows = (await g('hweb_sites', 'select=*&order=created_at.desc&limit=500')).filter(isEdge);
      return reply(200, { sites: rows.map(r => Object.assign(pub(r), { userId: r.user_id, provider: 'edge' })) });
    }
    if (action === 'staffFreeze' || action === 'staffUnfreeze') {
      if (typeof cmd.userId !== 'string' || !UUID.test(cmd.userId) || typeof cmd.id !== 'string' || !UUID.test(cmd.id)) throw new PErr(400, 'Site invalide.');
      if (cmd.confirmed !== true) throw new PErr(400, 'Confirmez l’opération.');
      const r = await g('hweb_sites', 'id=eq.' + eq(cmd.id) + '&user_id=eq.' + eq(cmd.userId) + '&select=*&limit=1'); if (!r || !r[0] || !isEdge(r[0])) throw new PErr(404, 'Site introuvable.');
      return reply(200, action === 'staffFreeze' ? await freezeSite(r[0], 'staff', cmd.reason) : await unfreezeSite(r[0], 'staff'));
    }
    if (action === 'quotasGet') return reply(200, { tiers: await g('hweb_quotas', 'select=*&order=max_sites'), planMap: await g('hweb_plan_map', 'select=*&order=hn_plan'), defaults: FALLBACK });
    if (action === 'quotasSet') {
      const tier = String(cmd.tier || ''); if (!/^[a-z]{3,20}$/.test(tier)) throw new PErr(400, 'Formule invalide.');
      const row = { tier, updated_at: iso(now()) };
      for (const k of Object.keys(NUM_KEYS)) { if ((k === 'max_domains' || k === 'max_collaborators') && (!cmd.limits || cmd.limits[k] === undefined)) continue; const v = Number(cmd.limits && cmd.limits[k]); if (!Number.isInteger(v) || v < NUM_KEYS[k][0] || v > NUM_KEYS[k][1]) throw new PErr(400, 'Valeur invalide : ' + k); row[k] = v; }
      for (const k of BOOL_KEYS) row[k] = !!(cmd.limits && cmd.limits[k]);
      await rest('POST', 'hweb_quotas?on_conflict=tier', row, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      await logEvt({ user_id: user.id, project_id: 'admin', kind: 'quota', provider: null, detail: tier });
      return reply(200, { ok: true });
    }
    if (action === 'userLimitSet') {
      if (typeof cmd.userId !== 'string' || !UUID.test(cmd.userId)) throw new PErr(400, 'Compte invalide.');
      const lim = {}; for (const k of Object.keys(NUM_KEYS)) if (cmd.limits && cmd.limits[k] !== undefined && cmd.limits[k] !== null && cmd.limits[k] !== '') { const v = Number(cmd.limits[k]); if (!Number.isInteger(v) || v < NUM_KEYS[k][0] || v > NUM_KEYS[k][1]) throw new PErr(400, 'Valeur invalide : ' + k); lim[k] = v; }
      for (const k of BOOL_KEYS) if (cmd.limits && typeof cmd.limits[k] === 'boolean') lim[k] = cmd.limits[k];
      if (cmd.limits && cmd.limits.free_domains !== undefined && cmd.limits.free_domains !== null && cmd.limits.free_domains !== '') { const fd = Number(cmd.limits.free_domains); if (!Number.isInteger(fd) || fd < 0 || fd > 1000) throw new PErr(400, 'Domaines gratuits : entier de 0 à 1000.'); if (fd > 0) lim.free_domains = fd; }
      if (cmd.limits && cmd.limits.domain_exempt === true) lim.domain_exempt = true;
      if (!Object.keys(lim).length) await rest('DELETE', 'hweb_user_limits?user_id=eq.' + eq(cmd.userId), undefined, { Prefer: 'return=minimal' });
      else await rest('POST', 'hweb_user_limits?on_conflict=user_id', { user_id: cmd.userId, limits: lim, updated_at: iso(now()) }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      await logEvt({ user_id: cmd.userId, project_id: 'admin', kind: 'quota', provider: null, detail: 'dérogation par ' + user.id.slice(0, 8) });
      return reply(200, { ok: true });
    }
    if (action === 'trialSettingsGet') return reply(200, { settings: await LIB.settings(), defaults: T.DEFAULTS });
    if (action === 'trialSettingsSet') {
      const chk = T.checkSetting(String(cmd.key || ''), cmd.value); if (!chk) throw new PErr(400, 'Réglage ou valeur invalide.');
      await rest('POST', 'hweb_settings?on_conflict=key', { key: cmd.key, value: chk.ok, updated_at: iso(now()) }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      await logEvt({ user_id: user.id, project_id: 'admin', kind: 'settings', provider: null, detail: cmd.key + '=' + JSON.stringify(chk.ok) });
      return reply(200, { ok: true, settings: await LIB.settings() });
    }
    if (action === 'trialExtend') {
      if (typeof cmd.userId !== 'string' || !UUID.test(cmd.userId)) throw new PErr(400, 'Compte invalide.');
      const days = Number(cmd.days); if (!Number.isInteger(days) || days < 1 || days > 365) throw new PErr(400, 'Durée invalide (1 à 365 jours).');
      const lim = await limitsOf(cmd.userId), ts = await LIB.trialState(cmd.userId, null, lim, false);
      if (!ts.expiry) throw new PErr(404, 'Aucun essai en cours pour ce compte.');
      const until = Math.max(now(), ts.expiry) + days * T.DAY;
      await rest('PATCH', 'hweb_trial?user_id=eq.' + eq(cmd.userId), { extended_until: iso(until), suspended_at: null, reminders: {} }, { Prefer: 'return=minimal' });
      await logEvt({ user_id: cmd.userId, project_id: 'admin', kind: 'trial_extend', provider: null, detail: days + ' j par ' + user.id.slice(0, 8) });
      const rc = await LIB.reconcile(cmd.userId, null).catch(() => ({}));
      return reply(200, { ok: true, extendedUntil: iso(until), reactivated: rc.reactivated || 0 });
    }
    if (action === 'trialList') {
      const all = (await g('hweb_trial', 'select=user_id,started_at,extended_until,suspended_at&order=started_at.desc&limit=2000')) || [], set = await LIB.settings(), counts = { active: 0, grace: 0, expired: 0 };
      const rowsOut = [];
      for (const r of all) { const st = T.status(now(), Date.parse(r.started_at), r.extended_until ? Date.parse(r.extended_until) : null, set); if (counts[st.phase] !== undefined) counts[st.phase]++; if (rowsOut.length < 100) rowsOut.push({ userId: r.user_id, startedAt: r.started_at, phase: st.phase, daysLeft: st.daysLeft, expiry: st.expiry ? iso(st.expiry) : null, suspended: !!r.suspended_at }); }
      let converted = 0;   // échantillon des 100 plus récents : comptes d'essai passés à une formule payante
      for (const r of rowsOut) { const lim = await limitsOf(r.userId); r.tier = lim.tier; if (lim.tier !== 'gratuit' && lim.tier !== 'proprietaire') converted++; }
      return reply(200, { total: all.length, counts, converted, sampled: rowsOut.length, rows: rowsOut, settings: set });
    }
    if (action === 'billingGet') {
      const cfg = await BILL.readCfg(), led = (await g('hweb_domain_billing', 'select=user_id,unit_cents,quantity,status&quantity=gt.0&limit=500').catch(() => [])) || [];
      const plans = Array.from(new Set(['gratuit', 'essentiel', 'avancee', 'pro', 'affaires', 'institution'].concat(((await g('hweb_plan_map', 'select=hn_plan').catch(() => [])) || []).map(r => r.hn_plan))));
      const total = led.reduce((a, l) => a + l.quantity * l.unit_cents, 0);
      return reply(200, { cfg, plans, live: B.liveStatus(deps.env), ledger: { accounts: new Set(led.map(l => l.user_id)).size, domains: led.reduce((a, l) => a + l.quantity, 0), monthlyCents: total, problems: led.filter(l => l.status === 'error' || l.status === 'unpaid').length } });
    }
    if (action === 'billingSet') {
      const keys = ['domain_billing_enabled', 'domain_paid_max', 'domain_prices'], done = [];
      for (const k of keys) { if (cmd[k] === undefined) continue; const chk = B.checkCfg(k, cmd[k]); if (!chk) throw new PErr(400, 'Valeur invalide : ' + k + '.'); await rest('POST', 'hweb_billing_cfg?on_conflict=key', { key: k, value: chk.ok, updated_at: iso(now()) }, { Prefer: 'resolution=merge-duplicates,return=minimal' }); done.push(k + '=' + JSON.stringify(chk.ok)); }
      if (!done.length) throw new PErr(400, 'Rien à enregistrer.');
      await logEvt({ user_id: user.id, project_id: 'admin', kind: 'domain_billing', provider: null, detail: done.join(' ').slice(0, 300) + ' par ' + user.id.slice(0, 8) });
      return reply(200, { ok: true, cfg: await BILL.readCfg(), live: B.liveStatus(deps.env) });
    }
    if (action === 'planMapSet') {
      const p = String(cmd.hnPlan || ''), t = String(cmd.tier || ''); if (!/^[a-z_]{3,30}$/.test(p) || !/^[a-z]{3,20}$/.test(t)) throw new PErr(400, 'Valeur invalide.');
      await rest('POST', 'hweb_plan_map?on_conflict=hn_plan', { hn_plan: p, tier: t }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      return reply(200, { ok: true });
    }
  }
  throw new PErr(400, 'Action inconnue.');
}
exports.handle = handle; exports.PErr = PErr; exports.kvAdapter = kvAdapter; exports.FALLBACK = FALLBACK; exports.makeLib = makeLib;
exports.handler = async event => {
  try { return await handle(event); }
  catch (e) { return reply(e.status || 500, Object.assign({ error: e.status ? e.message : 'Erreur du serveur.' }, e.extra || {})); }
};
