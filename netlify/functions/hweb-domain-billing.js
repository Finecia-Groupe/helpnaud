/* HelpNaud H-Web — domaines personnalisés supplémentaires facturés à l'unité.
 * PRUDENCE : tout est DÉSACTIVÉ par défaut. Rien n'est envoyé à Stripe tant que :
 *   (1) l'interrupteur « domain_billing_enabled » est activé dans l'administration (double authentification) ET
 *   (2) les variables Netlify HWEB_DOMAIN_BILLING_LIVE=1, HWEB_STRIPE_DOMAIN_PRODUCT (id de produit Stripe) et STRIPE_SECRET_KEY existent.
 * Sans cela, un domaine au-delà du quota est simplement refusé, comme avant.
 * Facturation regroupée : un article d'abonnement (subscription item) par prix unitaire, ajouté à l'abonnement existant du client,
 * marqué par la métadonnée hweb_domain=1 (le webhook Stripe l'ignore pour déterminer la formule). */
'use strict';

const DEFAULT_PRICES = { gratuit: null, essentiel: 50, avancee: 50, pro: 40, affaires: 30, institution: 20 };   // centimes de dollar US / mois
const DEFAULTS = { domain_billing_enabled: false, domain_paid_max: 50, domain_prices: DEFAULT_PRICES };
const GRACE_DAYS = 7;
const eq = v => encodeURIComponent(String(v));

class BErr extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }

function checkCfg(key, value) {
  if (key === 'domain_billing_enabled') return typeof value === 'boolean' ? { ok: value } : null;
  if (key === 'domain_paid_max') { const n = Number(value); return Number.isInteger(n) && n >= 0 && n <= 1000 ? { ok: n } : null; }
  if (key === 'domain_prices') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const out = {};
    for (const [p, v] of Object.entries(value)) {
      if (!/^[a-z_]{3,30}$/.test(p)) return null;
      if (v === null || v === '') { out[p] = null; continue; }
      const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 100000) return null; out[p] = n;
    }
    return { ok: out };
  }
  return null;
}

async function readCfg(g) {
  const out = JSON.parse(JSON.stringify(DEFAULTS));
  try { (await g('hweb_billing_cfg', 'select=key,value') || []).forEach(r => { const c = checkCfg(r.key, r.value); if (c) out[r.key] = c.ok; }); } catch (_) {}
  return out;
}

/* Variables requises pour parler à Stripe ; liste des noms manquants (jamais leurs valeurs). */
function liveStatus(env) {
  env = env || process.env;
  const missing = [];
  if (env.HWEB_DOMAIN_BILLING_LIVE !== '1') missing.push('HWEB_DOMAIN_BILLING_LIVE=1');
  if (!env.HWEB_STRIPE_DOMAIN_PRODUCT) missing.push('HWEB_STRIPE_DOMAIN_PRODUCT');
  if (!env.STRIPE_SECRET_KEY) missing.push('STRIPE_SECRET_KEY');
  return { capable: missing.length === 0, missing };
}

const fmtUsd = c => (c / 100).toFixed(2).replace('.', ',') + ' $ US';

function make(ctx) {
  const { rest, now } = ctx, g = (t, q) => rest('GET', t + '?' + q, null);
  const stripe = ctx.stripe || (() => { throw new BErr(503, 'Stripe non configuré.'); });
  const env = ctx.env || process.env, iso = ms => new Date(ms).toISOString();
  const logEvt = ctx.logEvt || (async () => {});

  async function subscriptionOf(uid) {
    const r = await g('stripe_customers', 'user_id=eq.' + eq(uid) + '&select=subscription_id,status,plan&limit=1').catch(() => []);
    const row = r && r[0]; if (!row || !row.subscription_id || ['active', 'trialing'].indexOf(row.status) < 0) return null;
    return row;
  }

  /* Le client peut-il ajouter un domaine payant ? Retourne { available, reason?, unitCents?, interval?, chargeCents? } */
  async function quote(uid, lim, usedPaid) {
    const cfg = await readCfg(g);
    if (lim.verified === false) return { available: false, reason: 'Vérification de votre formule impossible pour le moment. Réessayez plus tard.' };
    if (lim.domain_exempt) return { available: false, reason: 'Compte exempté : aucun domaine payant.' };
    if (!cfg.domain_billing_enabled) return { available: false, reason: 'off' };
    const live = liveStatus(env); if (!live.capable) return { available: false, reason: 'off' };
    if (usedPaid >= cfg.domain_paid_max) return { available: false, reason: 'Nombre maximal de domaines payants atteint pour ce compte.' };
    const unit = cfg.domain_prices[lim.plan || 'gratuit'];
    if (!unit || unit < 1) return { available: false, reason: 'Les domaines supplémentaires ne sont pas offerts avec votre formule.' };
    const row = await subscriptionOf(uid); if (!row) return { available: false, reason: 'Un abonnement payant actif est nécessaire pour ajouter un domaine supplémentaire.' };
    let sub; try { sub = await stripe('GET', 'subscriptions/' + row.subscription_id); } catch (_) { return { available: false, reason: 'Facturation momentanément indisponible. Réessayez plus tard.' }; }
    const price = sub && sub.items && sub.items.data && sub.items.data.filter(i => !(i.metadata && i.metadata.hweb_domain))[0], rec = price && price.price && price.price.recurring;
    const cur = String((price && price.price && price.price.currency) || '').toLowerCase();
    if (!rec || cur !== 'usd') return { available: false, reason: 'Votre abonnement n’est pas facturable en dollars US : contactez le support.' };
    const interval = rec.interval === 'year' ? 'year' : 'month';
    return { available: true, unitCents: unit, interval, chargeCents: interval === 'year' ? unit * 12 : unit };
  }

  /* Aligne l'abonnement sur les domaines payants du compte (idempotent). Lève une erreur si Stripe refuse. */
  /* Une seule synchronisation à la fois par compte dans ce processus (anti double facturation) ; le reste est protégé par la clé d'idempotence et la déduplication. */
  const chain = new Map(), LOCK_MS = 60000, holder = 'h' + Math.random().toString(36).slice(2, 10);
  /* Verrou en base (hweb_billing_locks) : une seule instance du serveur synchronise un compte à la fois. Si le verrou ne peut pas être pris (ou si la table manque), on NE facture PAS. */
  async function withLock(uid, fn) {
    const until = () => iso(now() + LOCK_MS);
    let got = false;
    try { await rest('POST', 'hweb_billing_locks', { user_id: uid, until: until(), holder }, { Prefer: 'return=minimal' }); got = true; }
    catch (e) {
      if (!/409|23505|duplicate/i.test(String(e && e.message))) throw new BErr(503, 'Verrou de facturation indisponible : aucune facturation effectuée.');
      const r = await rest('PATCH', 'hweb_billing_locks?user_id=eq.' + eq(uid) + '&until=lt.' + eq(iso(now())), { until: until(), holder }, { Prefer: 'return=representation' });   // reprise d'un verrou expiré
      got = !!(r && r.length);
    }
    if (!got) throw new BErr(409, 'Une synchronisation de facturation est déjà en cours pour ce compte.');
    try { return await fn(); }
    finally { await rest('DELETE', 'hweb_billing_locks?user_id=eq.' + eq(uid) + '&holder=eq.' + eq(holder), undefined, { Prefer: 'return=minimal' }).catch(() => {}); }
  }
  function sync(uid) {
    const prev = chain.get(uid) || Promise.resolve(), run = prev.catch(() => {}).then(() => withLock(uid, () => syncOnce(uid)));
    chain.set(uid, run.catch(() => {})); if (chain.size > 500) chain.clear();
    return run;
  }
  async function syncOnce(uid) {
    const exempt = ctx.exemptOf ? await ctx.exemptOf(uid) : false;   // propriétaire / comptes exemptés : jamais facturés ; si la vérification échoue, l'erreur interrompt TOUT (aucun appel Stripe)
    const cfg = await readCfg(g), enabled = !!cfg.domain_billing_enabled;   // interrupteur administratif : lu à chaque synchronisation
    // seuls les domaines ACTIFS (DNS validé + HTTPS) sont facturés : un domaine en attente ou suspendu ne coûte rien au client
    const rows = exempt ? [] : ((await g('hweb_domains', 'user_id=eq.' + eq(uid) + '&billable=eq.true&status=eq.active&select=id,price_cents,status')) || []);
    const want = new Map(); rows.forEach(r => { const c = Number(r.price_cents) || 0; if (c > 0) want.set(c, (want.get(c) || 0) + 1); });
    const led = (await g('hweb_domain_billing', 'user_id=eq.' + eq(uid) + '&select=*')) || [];
    const upsert = (cents, body) => rest('POST', 'hweb_domain_billing?on_conflict=user_id,unit_cents', Object.assign({ user_id: uid, unit_cents: cents }, body), { Prefer: 'resolution=merge-duplicates,return=minimal' });
    const live = liveStatus(env);
    if (!live.capable) {   // mode essai à blanc : on enregistre seulement ce qui serait facturé
      for (const [c, q] of want) await upsert(c, { quantity: q, status: 'dry', error: null, synced_at: iso(now()) });
      for (const l of led) if (!want.has(l.unit_cents) && l.quantity !== 0) await upsert(l.unit_cents, { quantity: 0, status: 'dry', synced_at: iso(now()) });
      return { live: false, verifiedActive: false, wanted: Array.from(want) };
    }
    const subRow = await subscriptionOf(uid);
    if (!subRow) {
      if (!want.size) { for (const l of led) await upsert(l.unit_cents, { quantity: 0, status: 'ok', error: null, synced_at: iso(now()) }); return { live: true, none: true, verifiedActive: false }; }
      for (const [c, q] of want) { const old = led.find(l => l.unit_cents === c); await upsert(c, { quantity: q, status: 'unpaid', error: 'abonnement inactif', unpaid_since: (old && old.unpaid_since) || iso(now()) }); }
      throw new BErr(402, 'Aucun abonnement actif pour facturer les domaines supplémentaires.');
    }
    const sub = await stripe('GET', 'subscriptions/' + subRow.subscription_id);
    const subActive = !!sub && ['active', 'trialing'].indexOf(sub.status) >= 0;
    if (!subActive && want.size) { for (const [c, q] of want) { const old = led.find(l => l.unit_cents === c); await upsert(c, { quantity: q, status: 'unpaid', error: 'abonnement inactif', unpaid_since: (old && old.unpaid_since) || iso(now()) }); } throw new BErr(402, 'Abonnement inactif.'); }
    const items = (sub.items && sub.items.data) || [], base = items.filter(i => !(i.metadata && i.metadata.hweb_domain))[0];
    const rec = base && base.price && base.price.recurring, cur = String((base && base.price && base.price.currency) || '').toLowerCase();
    if (want.size && (!rec || cur !== 'usd')) throw new BErr(409, 'Abonnement non facturable en dollars US.');
    const interval = rec && rec.interval === 'year' ? 'year' : 'month', mult = interval === 'year' ? 12 : 1;
    let mine = items.filter(i => i.metadata && i.metadata.hweb_domain);
    try {
      // déduplication : s'il existe plusieurs articles « domaine » au même prix (accident ou course), on n'en garde qu'un
      const seen = new Set();
      for (const it of mine.slice()) { const u = String(it.metadata.hweb_unit); if (seen.has(u)) { await stripe('DELETE', 'subscription_items/' + it.id, { proration_behavior: 'create_prorations' }); mine = mine.filter(x => x.id !== it.id); } else seen.add(u); }
      for (const [c, q] of want) {
        const it = mine.find(i => String(i.metadata.hweb_unit) === String(c));
        if (!enabled && (!it || Number(it.quantity) < q)) { await upsert(c, { quantity: it ? Number(it.quantity) : 0, stripe_item_id: it ? it.id : null, status: 'dry', error: 'interrupteur éteint : aucune nouvelle facturation', synced_at: iso(now()) }); continue; }   // éteint : on ne crée ni n'augmente rien (les baisses restent permises)
        if (it) { let cur = it; if (Number(it.quantity) !== q) cur = await stripe('POST', 'subscription_items/' + it.id, { quantity: q, proration_behavior: 'create_prorations' }); if (cur && cur.quantity !== undefined && Number(cur.quantity) !== q) throw new BErr(502, 'Quantité facturée inattendue.'); await upsert(c, { quantity: q, stripe_item_id: it.id, status: 'ok', error: null, unpaid_since: null, synced_at: iso(now()) }); }
        else {
          const made = await stripe('POST', 'subscription_items', { subscription: subRow.subscription_id, quantity: q, proration_behavior: 'create_prorations', metadata: { hweb_domain: '1', hweb_unit: String(c) },
            price_data: { currency: 'usd', product: env.HWEB_STRIPE_DOMAIN_PRODUCT, unit_amount: c * mult, recurring: { interval } } },
            { 'Idempotency-Key': 'hweb-dom-' + uid + '-' + c + '-' + q + '-' + Math.floor(now() / 30000) });   // deux demandes simultanées identiques ne créent qu'un article
          // concordance : le montant réellement créé chez Stripe doit être celui que le client a confirmé
          const got = made && made.price && made.price.unit_amount;
          if (got !== undefined && Number(got) !== c * mult) { await stripe('DELETE', 'subscription_items/' + made.id, { proration_behavior: 'none' }).catch(() => {}); throw new BErr(502, 'Montant facturé différent du montant confirmé : article annulé.'); }
          await upsert(c, { quantity: q, stripe_item_id: made.id, status: 'ok', error: null, unpaid_since: null, synced_at: iso(now()) });
        }
      }
      for (const it of mine) if (!want.has(Number(it.metadata.hweb_unit))) {
        await stripe('DELETE', 'subscription_items/' + it.id, { proration_behavior: 'create_prorations' });
        await upsert(Number(it.metadata.hweb_unit), { quantity: 0, stripe_item_id: null, status: 'ok', error: null, unpaid_since: null, synced_at: iso(now()) });
      }
    } catch (e) {
      const keys = new Set(Array.from(want.keys()).concat(led.map(l => l.unit_cents)));
      for (const c of keys) await upsert(c, { quantity: want.get(c) || 0, status: 'error', error: String(e.message || e).slice(0, 200) }).catch(() => {});
      throw e;
    }
    return { live: true, verifiedActive: subActive, enabled, wanted: Array.from(want) };
  }

  /* Tâche planifiée : réessaie les synchronisations en erreur, signale les abonnements inactifs, suspend après délai, rétablit au retour de l'abonnement. */
  async function sweep(kv) {
    const out = { retried: 0, unpaid: 0, suspended: 0, restored: 0, errors: 0 };
    const bad = (await g('hweb_domain_billing', 'status=in.(error,unpaid)&select=user_id&limit=100').catch(() => [])) || [];
    const users = Array.from(new Set(bad.map(b => b.user_id)));
    for (const uid of users) {
      try {
        const r = await sync(uid).then(v => ({ ok: true, v }), e => ({ ok: false, e }));
        const led = (await g('hweb_domain_billing', 'user_id=eq.' + eq(uid) + '&select=*')) || [];
        const unpaid = led.filter(l => l.status === 'unpaid');
        if (r.ok) {
          out.retried++;
          // un domaine suspendu ne revient JAMAIS sur la base d'une simulation : il faut une vraie vérification Stripe (abonnement actif)
          if (!(r.v && r.v.live && r.v.verifiedActive)) continue;
          const susp = (await g('hweb_domains', 'user_id=eq.' + eq(uid) + '&status=eq.suspended&billable=eq.true&select=id')) || [];
          for (const d of susp) { await rest('PATCH', 'hweb_domains?id=eq.' + eq(d.id), { status: 'pending', checked_at: null }, { Prefer: 'return=minimal' }); out.restored++; }
        } else if (unpaid.length) {
          out.unpaid++;
          const since = Math.min.apply(null, unpaid.map(l => Date.parse(l.unpaid_since) || now()));
          if (now() - since > GRACE_DAYS * 86400000) {
            const ds = (await g('hweb_domains', 'user_id=eq.' + eq(uid) + '&billable=eq.true&status=in.(active,pending)&select=id,hostname')) || [];
            for (const d of ds) { await rest('PATCH', 'hweb_domains?id=eq.' + eq(d.id), { status: 'suspended' }, { Prefer: 'return=minimal' }); if (kv) await kv.del('host:' + d.hostname); out.suspended++; await logEvt({ user_id: uid, project_id: 'domain', kind: 'domain_suspend', provider: 'edge', detail: d.hostname }); }
          }
        }
      } catch (_) { out.errors++; }
    }
    return out;
  }
  return { quote, sync, sweep, readCfg: () => readCfg(g) };
}

module.exports = { make, readCfg, checkCfg, liveStatus, fmtUsd, DEFAULTS, DEFAULT_PRICES, GRACE_DAYS, BErr };
