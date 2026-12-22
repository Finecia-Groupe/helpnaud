/* HelpNaud H-Web — domaines personnalisés (Cloudflare for SaaS « Custom Hostnames »).
 * Fichier : netlify/functions/hweb-domains.js. Variables Netlify (NOMS seulement) :
 *   HWEB_CF_ZONE_ID      identifiant de la zone helpnaud.ai (où Cloudflare for SaaS est activé)
 *   HWEB_CF_SAAS_TOKEN   jeton API limité à « SSL et certificats : Modifier » sur cette zone (rien d'autre)
 *   HWEB_CNAME_TARGET    nom de l'origine de repli (ex. domains.helpnaud.ai) vers lequel le client pointe son CNAME
 * Aucune clé n'est jamais envoyée au navigateur. */
'use strict';
const url = require('url');
const S = require('./hweb-sanitize.js');

class DErr extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra || {}; } }
const SHARED = ['pages.dev', 'workers.dev', 'netlify.app', 'vercel.app', 'github.io', 'herokuapp.com', 'fly.dev', 'onrender.com', 'web.app', 'firebaseapp.com', 'azurewebsites.net', 'blogspot.com', 'wordpress.com', 'wixsite.com', 'myshopify.com'];

function parseHostname(input, opts) {
  opts = opts || {}; const base = String(opts.baseDomain || 'sites.helpnaud.ai').toLowerCase(), bad = m => new DErr(400, m);
  let h = String(input == null ? '' : input).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\.$/, '');
  if (!h || /[\s\/:?#@*_]/.test(h)) throw bad('Saisissez un nom de domaine seul, sans « https:// », sans chemin et sans « * », par exemple www.boutiquemarie.com.');
  h = url.domainToASCII(h); if (!h) throw bad('Nom de domaine invalide.');
  const labels = h.split('.');
  if (h.length > 253 || labels.length < 2 || !labels.every(l => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) throw bad('Nom de domaine invalide.');
  const tld = labels[labels.length - 1]; if (!/^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/.test(tld) || /^\d+$/.test(tld)) throw bad('Nom de domaine invalide.');
  const root = base.split('.').slice(-2).join('.');   // helpnaud.ai
  if (h === root || h.endsWith('.' + root)) throw bad('Les adresses en helpnaud.ai sont gérées automatiquement : indiquez un domaine qui vous appartient.');
  if (SHARED.some(x => h === x || h.endsWith('.' + x))) throw bad('Ce domaine appartient à un hébergeur : indiquez un domaine que vous possédez.');
  if (!opts.staff && S.brandHit(labels.slice(0, -1).join(''))) throw bad('Ce nom évoque une marque protégée, une banque ou un organisme. Contactez le support si ce domaine vous appartient.');
  return h;
}

function cfg(env) {
  env = env || process.env;
  const t = env.HWEB_CF_SAAS_TOKEN, z = env.HWEB_CF_ZONE_ID, c = String(env.HWEB_CNAME_TARGET || '').trim().toLowerCase();
  if (!t || !/^[a-f0-9]{32}$/i.test(z || '') || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(c)) throw new DErr(503, 'Les domaines personnalisés ne sont pas encore configurés sur le serveur.');
  return { t, z, c };
}
/* Convertit une réponse Cloudflare en état simple + enregistrements DNS à créer chez le client. */
function interpret(res, hostname, target) {
  res = res || {}; const ssl = res.ssl || {}, rec = [];
  rec.push({ type: 'CNAME', name: hostname, value: target, why: 'Dirige votre domaine vers HelpNaud' });
  const ov = res.ownership_verification; if (ov && ov.name && ov.value) rec.push({ type: 'TXT', name: ov.name, value: ov.value, why: 'Prouve que le domaine vous appartient' });
  (ssl.validation_records || []).forEach(v => { if (v && v.txt_name && v.txt_value) rec.push({ type: 'TXT', name: v.txt_name, value: v.txt_value, why: 'Permet d’émettre le certificat HTTPS' }); });
  const st = String(res.status || ''), ss = String(ssl.status || '');
  const errs = [].concat(res.verification_errors || [], (ssl.validation_errors || []).map(e => e && e.message)).filter(Boolean).map(String).slice(0, 3);
  let status = 'pending', error = null;
  if (st === 'active' && ss === 'active') status = 'active';   // strict : domaine ET certificat actifs (jamais d'activation si l'état du certificat est absent)
  else if (['moved', 'deleted', 'blocked', 'pending_blocked'].includes(st)) { status = 'error'; error = 'Le domaine est refusé ou n’est plus relié (' + st + ').'; }
  else if (/timed_out|^expired$/.test(ss)) { status = 'error'; error = 'La validation a expiré. Supprimez le domaine puis ajoutez-le de nouveau après avoir créé les enregistrements DNS.'; }
  if (status === 'pending' && errs.length) error = errs.join(' ');
  return { status, ssl_status: ss || null, records: rec, error };
}
function adapter(fetchImpl, env) {
  fetchImpl = fetchImpl || fetch;
  const call = async (method, path, body) => {
    const c = cfg(env), r = await fetchImpl('https://api.cloudflare.com/client/v4/zones/' + c.z + '/custom_hostnames' + path, { method, headers: { Authorization: 'Bearer ' + c.t, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) {
      const m = j.errors && j.errors[0] && (j.errors[0].message || '') || '';
      if (r.status === 404) throw new DErr(404, 'Domaine introuvable chez l’hébergeur.');
      if (/already exists|duplicate|1406/i.test(m) || (j.errors && j.errors[0] && Number(j.errors[0].code) === 1406)) throw new DErr(409, 'Ce domaine est déjà enregistré.');
      if (r.status === 429) throw new DErr(429, 'Trop de demandes : réessayez dans quelques minutes.');
      throw new DErr(502, 'L’hébergeur a refusé l’opération (HTTP ' + r.status + ').');
    }
    return { res: j.result, target: cfg(env).c };
  };
  return {
    async create(hostname) { const x = await call('POST', '', { hostname, ssl: { method: 'txt', type: 'dv', settings: { min_tls_version: '1.2', tls_1_3: 'on', http2: 'on' } } }); return Object.assign({ cf_id: x.res && x.res.id }, interpret(x.res, hostname, x.target)); },
    async get(cfId, hostname) { if (!/^[a-zA-Z0-9-]{10,64}$/.test(cfId || '')) throw new DErr(400, 'Identifiant invalide.'); const x = await call('GET', '/' + cfId); return Object.assign({ cf_id: cfId }, interpret(x.res, hostname, x.target)); },
    async del(cfId) { if (!cfId) return; if (!/^[a-zA-Z0-9-]{10,64}$/.test(cfId)) return; try { await call('DELETE', '/' + cfId); } catch (e) { if (e.status !== 404) throw e; } }
  };
}
module.exports = { parseHostname, interpret, adapter, cfg, DErr, SHARED };
