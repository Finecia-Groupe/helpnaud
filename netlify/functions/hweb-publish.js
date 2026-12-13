/* HelpNaud.ai — H-Web : publication sur Netlify (Netlify Function, HTTP POST, JSON). Fichier : netlify/functions/hweb-publish.js
 * Actions : list · publish · status · domain.
 * L'identité vient toujours du jeton Supabase (jamais du navigateur). Chaque site H-Web a son PROJET NETLIFY DÉDIÉ,
 * rattaché au compte dans la table hweb_sites (voir supabase-hweb-publication.sql) ; le projet de production de HelpNaud n'est jamais utilisé.
 * Variables Netlify : HWEB_NETLIFY_TOKEN (jeton d'accès Netlify, côté serveur seulement), SUPABASE_SECRET_KEY (déjà présente).
 * Adapté du kit « H-Web — publication multi-hébergement » ; ici le fichier publié est le site généré par H-Web (index.html autonome). */
'use strict';
const crypto = require('crypto');
const net = require('net');
const url = require('url');
const L = require('./stripe-lib.js');
const { rest, eq } = L;

const MAX_HTML = 4500000;                         // ~4,5 Mo (images intégrées comprises) : limite de corps des fonctions Netlify ≈ 6 Mo
const hits = new Map();
const limited = k => { const n = Date.now(), a = (hits.get(k) || []).filter(t => n - t < 60000); a.push(n); hits.set(k, a); return a.length > 12; };
class PErr extends Error { constructor(status, message) { super(message); this.status = status; } }
const reply = (status, obj) => ({ statusCode: status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) });

function parseDomain(input) {
  const bad = () => new PErr(400, 'Saisissez un nom de domaine public, par exemple vitrine.exemple.ca.');
  if (typeof input !== 'string' || !/^[\p{L}\p{N}\p{M}.-]+$/u.test(input.trim())) throw bad();
  const d = url.domainToASCII(input.trim().toLowerCase().replace(/\.$/, '')), labels = d.split('.');
  if (!d || d.length > 253 || labels.length < 2 || net.isIP(d) || labels.some(l => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) ||
      !/[a-z]/.test(labels[labels.length - 1]) || /(?:^|\.)(?:localhost|local|internal|test|invalid|example|onion|netlify\.app)$/.test(d)) throw bad();
  return d;
}
function validHtml(h) {
  if (typeof h !== 'string' || !h.trim()) throw new PErr(400, 'Générez d’abord un site dans H-Web.');
  if (Buffer.byteLength(h) > MAX_HTML) throw new PErr(413, 'Le site est trop volumineux (4,5 Mo maximum) : réduisez le nombre ou le poids des photos.');
  if (!/^\s*<!doctype html|^\s*<html/i.test(h)) throw new PErr(400, 'Le fichier du site est invalide.');
  return h;
}
function netlify(token, fetchImpl) {
  fetchImpl = fetchImpl || fetch;
  return async (path, o) => {
    o = o || {};
    const headers = { Authorization: 'Bearer ' + token };
    if (o.json !== undefined) headers['Content-Type'] = 'application/json';
    if (o.bytes !== undefined) headers['Content-Type'] = 'application/octet-stream';
    const r = await fetchImpl('https://api.netlify.com/api/v1' + path, { method: o.method || 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(8000), body: o.bytes !== undefined ? o.bytes : (o.json === undefined ? undefined : JSON.stringify(o.json)) });
    if (!r.ok) throw new PErr([404, 409, 422, 429].includes(r.status) ? r.status : 502, 'Netlify a refusé l’opération (HTTP ' + r.status + ').');
    const t = await r.text(); return t ? JSON.parse(t) : null;
  };
}
const siteUrl = s => /^[a-z0-9][a-z0-9-]*$/.test((s && s.name) || '') ? 'https://' + s.name + '.netlify.app' : null;
function coversDomain(c, d, now) {
  if (!(Date.parse(c && c.expires_at) > now) || !Array.isArray(c.domains)) return false;
  return c.domains.some(n => typeof n === 'string' && (n.toLowerCase() === d || (n.startsWith('*.') && n.slice(2).toLowerCase() === d.split('.').slice(1).join('.'))));
}

/* Verrou par projet (PostgreSQL) : prise conditionnelle de 60 s ; libération en fin d'opération. */
async function withProject(userId, projectId, cb) {
  const base = 'hweb_sites?user_id=eq.' + eq(userId) + '&project_id=eq.' + eq(projectId);
  const nowIso = new Date().toISOString();
  const got = await rest('PATCH', base + '&or=(publishing_until.is.null,publishing_until.lt.' + eq(nowIso) + ')', { publishing_until: new Date(Date.now() + 60000).toISOString() }, { Prefer: 'return=representation' });
  if (!got || !got.length) {
    const ex = await rest('GET', base + '&select=id', null);
    if (!ex || !ex.length) return cb(null, null);
    throw new PErr(409, 'Une opération est déjà en cours pour ce site. Patientez quelques secondes.');
  }
  const row = got[0];
  try { return await cb(row, async patch => { await rest('PATCH', base, patch, { Prefer: 'return=minimal' }); }); }
  finally { await rest('PATCH', base, { publishing_until: null }, { Prefer: 'return=minimal' }).catch(() => {}); }
}

async function handle(event, deps) {
  deps = deps || {};
  const userFromToken = deps.userFromToken || L.userFromToken, request = deps.request, withProj = deps.withProject || withProject, listRows = deps.listRows;
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Méthode non autorisée.' });
  if (!process.env.HWEB_NETLIFY_TOKEN && !request) return reply(503, { error: 'La publication Netlify n’est pas encore configurée sur le serveur.' });
  const auth = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  const token = /^Bearer\s+(.+)$/i.exec(auth) ? RegExp.$1.trim() : '';
  if (!token) return reply(401, { error: 'Connectez-vous pour continuer.' });
  const user = await userFromToken(token);
  if (!user) return reply(401, { error: 'Session expirée : reconnectez-vous.' });
  if (limited(user.id)) return reply(429, { error: 'Trop de demandes : patientez une minute.' });
  let cmd; try { cmd = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'Requête JSON invalide.' }); }
  const action = cmd && cmd.action;
  if (action === 'list') {
    const rows = await (listRows || (uid => rest('GET', 'hweb_sites?user_id=eq.' + eq(uid) + '&select=project_id,label,last_deploy&order=created_at', null)))(user.id);
    return reply(200, { projects: (rows || []).map(r => ({ projectId: r.project_id, label: r.label || null, published: !!(r.last_deploy && r.last_deploy.id) })) });
  }
  const projectId = cmd && cmd.projectId;
  if (!['publish', 'status', 'domain'].includes(action) || typeof projectId !== 'string' || !/^[a-z0-9_-]{1,100}$/i.test(projectId)) return reply(400, { error: 'Action ou projet invalide.' });
  const nf = request || netlify(process.env.HWEB_NETLIFY_TOKEN);
  return withProj(user.id, projectId, async (project, checkpoint) => {
    if (!project || !project.netlify_site_id) return reply(404, { error: 'Projet H-Web introuvable ou publication non activée pour ce compte.' });
    const path = '/sites/' + encodeURIComponent(project.netlify_site_id);
    if (action === 'publish') {
      if (cmd.confirmed !== true) return reply(400, { error: 'Confirmez la mise en ligne.' });
      const html = validHtml(cmd.html), bytes = Buffer.from(html), digest = crypto.createHash('sha1').update(bytes).digest('hex');
      const last = project.last_deploy;
      if (last && last.id) {
        const prev = await nf(path + '/deploys/' + encodeURIComponent(last.id));
        if (last.digest === digest && prev.state === 'ready') return reply(200, { publishState: 'ready' });
        if (last.digest !== digest && !['ready', 'error', 'failed', 'canceled'].includes(prev.state)) return reply(409, { error: 'Une publication est déjà en cours.' });
        if (last.digest === digest && !['error', 'failed', 'canceled'].includes(prev.state)) {
          if (Array.isArray(prev.required) && prev.required.includes(digest)) await nf('/deploys/' + encodeURIComponent(last.id) + '/files/index.html', { method: 'PUT', bytes });
          return reply(200, { publishState: prev.state });
        }
      }
      const dep = await nf(path + '/deploys', { method: 'POST', json: { files: { '/index.html': digest } } });
      if (!dep || !dep.id || !Array.isArray(dep.required) || dep.required.some(h => h !== digest)) throw new PErr(502, 'Netlify a retourné un manifeste de publication inattendu.');
      await checkpoint({ last_deploy: { id: dep.id, digest } });
      if (dep.required.includes(digest)) await nf('/deploys/' + encodeURIComponent(dep.id) + '/files/index.html', { method: 'PUT', bytes });
      return reply(200, { publishState: dep.state || 'pending' });
    }
    if (action === 'domain') {
      if (cmd.confirmed !== true) return reply(400, { error: 'Confirmez le changement de domaine.' });
      const d = cmd.domain === null ? null : parseDomain(cmd.domain);
      const s = await nf(path, { method: 'PATCH', json: { custom_domain: d } });
      if (((s && s.custom_domain) || null) !== d) throw new PErr(502, 'Le changement de domaine n’est pas confirmé par Netlify.');
      return reply(200, { domain: d });
    }
    const s = await nf(path), d = s.custom_domain || null;
    let domainState = d ? 'pending_verification' : 'none';
    if (d) { try { const c = await nf(path + '/ssl'); if (coversDomain(c, d, Date.now())) domainState = 'certificate_confirmed'; } catch (e) { if (e.status !== 404) domainState = 'unknown'; } }
    const dep = project.last_deploy && project.last_deploy.id ? await nf(path + '/deploys/' + encodeURIComponent(project.last_deploy.id)) : null;
    return reply(200, { url: siteUrl(s), domain: d, domainState, publishState: dep ? dep.state : 'none' });
  });
}
exports.handle = handle; exports.parseDomain = parseDomain; exports.validHtml = validHtml;
exports.handler = async function (event) {
  try { return await handle(event); }
  catch (e) { return e instanceof PErr ? reply(e.status, { error: e.message }) : reply(502, { error: 'Le service de publication est temporairement indisponible.' }); }
};
