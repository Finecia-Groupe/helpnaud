/* HelpNaud.ai — utilitaires Stripe partagés (aucune dépendance npm). Fichier : netlify/functions/stripe-lib.js */
'use strict';
const SB_URL = (process.env.SUPABASE_URL || 'https://elzdsyfxpeqnrhlxbgbk.supabase.co').replace(/\/+$/, '');
const SB_PUB = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_5ZLQ6FIGJMATE6YslnS_Dw_D9x8TL7P';
const SB_SECRET = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SITE = (process.env.SITE_URL || 'https://helpnaud.ai').replace(/\/+$/, '');

const PLANS = ['essentiel', 'avancee', 'pro', 'affaires'];
const INTERVALS = ['mensuel', 'annuel'];
const PACKS = [100, 200, 500, 1000];
const INSTITUTION_KEY = 'helpnaud_institution_mensuel_base';
const planKey = (plan, interval) => 'helpnaud_' + plan + '_' + interval;
const packKey = credits => 'helpnaud_credits_' + credits;
const ALL_KEYS = [].concat(
  PLANS.reduce((a, p) => a.concat(INTERVALS.map(i => planKey(p, i))), []), PACKS.map(packKey), [INSTITUTION_KEY]);

/* TAISO / iTAF : abonnement par organisation (clés de recherche ops_…) */
const OPS_PLANS = ['taiso', 'itaf', 'suite'];
const opsPlanKey = (plan, interval) => 'ops_' + plan + '_' + interval;
const opsSeatKey = interval => 'ops_utilisateur_' + interval;
/* Agent cybersec : abonnement PROPRE par organisation (99 $ US/mois ou 990 $ US/an), autonome ou ajouté à TAISO / iTAF. */
const opsCyberKey = interval => 'ops_cybersec_' + interval;
const OPS_LOTS = { taiso: { key: 'ops_lot_taiso_100', doc: 100, ai: 0 }, itaf: { key: 'ops_lot_itaf_10', doc: 0, ai: 10 }, suite: { key: 'ops_lot_suite', doc: 100, ai: 10 } };
const OPS_MAX_EXTRA_SEATS = 10;   // 5 inclus + 10 = 15 ; au-delà : Institution sur devis
const OPS_KEYS = [].concat(OPS_PLANS.reduce((a, p) => a.concat(INTERVALS.map(i => opsPlanKey(p, i))), []), INTERVALS.map(opsSeatKey), INTERVALS.map(opsCyberKey), Object.keys(OPS_LOTS).map(k => OPS_LOTS[k].key));

/* Forfait « Base » : montant libre de 1 $ à 20 $ US (paiement unique), 20 crédits par dollar (= 1 crédit par 5 cents). */
const BASE = { MIN_CENTS: 500, MAX_CENTS: 2000, CREDITS_PER_5_CENTS: 1, CURRENCY: 'usd' };
const baseCredits = cents => Math.floor(cents / 5);
/* Montant saisi (dollars, « 12,50 » ou 12.5) → cents entiers, ou null si invalide / hors bornes. */
function baseCents(raw) {
  const t = String(raw == null ? '' : raw).trim().replace(',', '.');
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(t)) return null;
  const c = Math.round(parseFloat(t) * 100);
  return c >= BASE.MIN_CENTS && c <= BASE.MAX_CENTS ? c : null;
}

const reply = (code, o) => ({ statusCode: code, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(o) });

/* Corps « formulaire » de Stripe : { a: { b: 1 }, c: [x, y] } → a[b]=1&c[0]=x&c[1]=y */
function enc(obj, prefix, out) {
  out = out || [];
  Object.keys(obj).forEach(k => {
    const v = obj[k]; if (v === undefined || v === null) return;
    const key = prefix ? prefix + '[' + k + ']' : k;
    if (Array.isArray(v)) v.forEach((x, i) => (x && typeof x === 'object') ? enc(x, key + '[' + i + ']', out) : out.push(encodeURIComponent(key + '[' + i + ']') + '=' + encodeURIComponent(x)));
    else if (typeof v === 'object') enc(v, key, out);
    else out.push(encodeURIComponent(key) + '=' + encodeURIComponent(v));
  });
  return out;
}
async function stripe(method, path, params, extraHeaders) {
  const sk = process.env.STRIPE_SECRET_KEY || '';
  if (!sk) { const e = new Error('STRIPE_SECRET_KEY manquante'); e.code = 'not_configured'; throw e; }
  const qs = params ? enc(params).join('&') : '';
  const isGet = method === 'GET';
  const r = await fetch('https://api.stripe.com/v1/' + path + (isGet && qs ? (path.includes('?') ? '&' : '?') + qs : ''), {
    method, headers: Object.assign({ Authorization: 'Bearer ' + sk }, isGet ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' }, extraHeaders || {}),
    body: isGet ? undefined : qs });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error((j.error && j.error.message) || ('stripe ' + r.status)); e.status = r.status; e.stripe = j.error; throw e; }
  return j;
}

/* Niveau d'assurance (aal1 / aal2) lu dans le jeton : le jeton a déjà été validé par Supabase juste avant. */
function aalOf(token) { try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64').toString('utf8')).aal || 'aal1'; } catch (_) { return 'aal1'; } }
const _mfaCache = new Map();   // id → { v: a un facteur vérifié ?, t: horodatage } (60 s)
async function hasVerifiedFactor(id, fresh) {
  const c = _mfaCache.get(id); if (!fresh && c && Date.now() - c.t < 60000) return c.v;
  const r = await fetch(SB_URL + '/auth/v1/admin/users/' + encodeURIComponent(id), { headers: { apikey: SB_SECRET, Authorization: 'Bearer ' + SB_SECRET } });
  if (!r.ok) throw new Error('factors ' + r.status);
  const j = await r.json(), v = ((j && j.factors) || []).some(f => f.status === 'verified');
  _mfaCache.set(id, { v, t: Date.now() }); if (_mfaCache.size > 500) _mfaCache.clear();
  return v;
}
/* Rôle d'administration (propriétaire / administrateur / sécurité) : courriel HSEC_OWNER_EMAIL ou ligne de hsec_roles. Résultat gardé 60 s. */
const _staffCache = new Map();
async function staffRole(u) {
  const env = String(process.env.HSEC_OWNER_EMAIL || '').trim().toLowerCase();
  if (env && String(u.email).toLowerCase() === env) return 'owner';
  const c = _staffCache.get(u.id); if (c && Date.now() - c.t < 60000) return c.v;
  const rows = await rest('GET', 'hsec_roles?user_id=eq.' + eq(u.id) + '&select=role&limit=1', null);
  const v = rows && rows[0] && ['owner', 'admin', 'security'].includes(rows[0].role) ? rows[0].role : null;
  _staffCache.set(u.id, { v, t: Date.now() }); if (_staffCache.size > 500) _staffCache.clear();
  return v;
}
/* HSEC_ENFORCE_MFA=1 : un compte qui a une double authentification vérifiée n'est reconnu que si la session est validée (aal2).
 * HSEC_ADMIN_MFA=1 : en plus, un compte d'administration SANS double authentification n'est pas reconnu (il doit l'activer : écran dédié).
 * opts.allowAal1 : réservé à H-Sécurité (hsec-center / hsec-guard), qui doit répondre « code requis » plutôt que refuser. */
async function userFromToken(token, opts) {
  const r = await fetch(SB_URL + '/auth/v1/user', { headers: { apikey: SB_PUB, Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  const u = await r.json();
  if (!(u && u.id && u.email)) return null;
  const all = process.env.HSEC_ENFORCE_MFA === '1', adm = process.env.HSEC_ADMIN_MFA === '1';
  if ((all || adm) && SB_SECRET && !(opts && opts.allowAal1)) {
    try {
      const isAal2 = aalOf(token) === 'aal2';
      const staff = adm ? await staffRole(u) : null;
      if (!isAal2 || staff) {
        let f = await hasVerifiedFactor(u.id);
        if (!f && staff) f = await hasVerifiedFactor(u.id, true);   // vient peut-être d'activer sa double authentification
        if (f && !isAal2 && (all || staff)) return null;
        if (!f && staff) return null;
      }
    } catch (e) { console.warn('hsec: vérification MFA impossible, accès maintenu', e && e.message); }   // en cas de panne : on ne bloque pas tout le monde
  }
  return { id: u.id, email: u.email, confirmed: !!(u.email_confirmed_at || u.confirmed_at) };
}
async function rest(method, path, body, extra) {
  const r = await fetch(SB_URL + '/rest/v1/' + path, { method, headers: Object.assign({ apikey: SB_SECRET, Authorization: 'Bearer ' + SB_SECRET, 'Content-Type': 'application/json' }, extra || {}), body: body == null ? undefined : JSON.stringify(body) });
  if (!r.ok) { const e = new Error('rest ' + r.status); e.detail = await r.text().catch(() => ''); throw e; }
  return r.status === 204 ? null : r.json().catch(() => null);
}
const rpc = (name, args) => rest('POST', 'rpc/' + name, args);
const eq = v => encodeURIComponent(v);

/* Prix publiés dans Stripe, trouvés par clé de recherche (lookup_key) — 10 clés maximum par requête. */
async function fetchPrices(keys) {
  const out = {};
  for (let i = 0; i < keys.length; i += 10) {
    const j = await stripe('GET', 'prices', { lookup_keys: keys.slice(i, i + 10), active: true, limit: 20 });
    (j.data || []).forEach(p => { out[p.lookup_key] = p; });
  }
  return out;
}
/* Forfait et rythme de facturation à partir d'un abonnement Stripe. */
function planFromSubscription(sub) {
  const item = sub && sub.items && sub.items.data && (sub.items.data.filter(it => !(it.metadata && it.metadata.hweb_domain))[0] || sub.items.data[0]), price = item && item.price, lk = (price && price.lookup_key) || '';
  let plan = null, interval = null, m;
  if (lk === INSTITUTION_KEY) { plan = 'institution'; interval = 'mensuel'; }
  else if ((m = /^helpnaud_([a-z]+)_(mensuel|annuel)$/.exec(lk)) && PLANS.indexOf(m[1]) >= 0) { plan = m[1]; interval = m[2]; }
  const md = (sub && sub.metadata) || {};
  if (!plan && md.plan && (PLANS.indexOf(md.plan) >= 0 || md.plan === 'institution')) plan = md.plan;
  if (!interval) interval = price && price.recurring ? (price.recurring.interval === 'year' ? 'annuel' : 'mensuel') : (md.interval || null);
  return { plan, interval };
}
/* Forfait d'organisation, rythme et sièges supplémentaires à partir d'un abonnement Stripe. */
function opsFromSubscription(sub) {
  const items = (sub && sub.items && sub.items.data) || [];
  let plan = null, interval = null, extra = 0, cyber = null, m;
  items.forEach(it => {
    const lk = (it.price && it.price.lookup_key) || '';
    if ((m = /^ops_(taiso|itaf|suite)_(mensuel|annuel)$/.exec(lk))) { plan = m[1]; interval = m[2]; }
    else if (/^ops_utilisateur_(mensuel|annuel)$/.test(lk)) extra += Number(it.quantity || 0);
    else if ((m = /^ops_cybersec_(mensuel|annuel)$/.exec(lk))) cyber = m[1];
  });
  return { plan, interval, extra, cyber };
}
const isOpsSubscription = sub => !!((sub && sub.metadata && sub.metadata.org_id) || ((sub && sub.items && sub.items.data) || []).some(it => /^ops_/.test((it.price && it.price.lookup_key) || '')));

/* Case obligatoire « J'accepte les conditions d'utilisation » au paiement (URL des conditions à déclarer dans Stripe).
 * Désactivable sans changer le code : variable Netlify STRIPE_REQUIRE_TERMS = 0. */
const CONSENT = process.env.STRIPE_REQUIRE_TERMS === '0' ? {} : { consent_collection: { terms_of_service: 'required' } };

module.exports = { staffRole, hasVerifiedFactor, aalOf, BASE, baseCredits, baseCents, CONSENT, OPS_PLANS, OPS_LOTS, OPS_KEYS, OPS_MAX_EXTRA_SEATS, opsPlanKey, opsSeatKey, opsCyberKey, opsFromSubscription, isOpsSubscription, SB_URL, SB_PUB, SB_SECRET, SITE, PLANS, INTERVALS, PACKS, INSTITUTION_KEY, ALL_KEYS, planKey, packKey, reply, stripe, userFromToken, rest, rpc, eq, fetchPrices, planFromSubscription };
