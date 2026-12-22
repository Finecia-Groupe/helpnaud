/* HelpNaud H-Web — suivi des domaines personnalisés (fonction planifiée Netlify, toutes les 15 minutes ; voir netlify.toml).
 * Vérifie auprès de Cloudflare les domaines « en attente » (validation DNS + certificat HTTPS) et les active automatiquement ;
 * revérifie une fois par jour les domaines actifs. Variables : SUPABASE_SECRET_KEY, HWEB_CF_*, HWEB_CNAME_TARGET. */
'use strict';
const L = require('./stripe-lib.js');
const M = require('./hweb-sites.js');
const D = require('./hweb-domains.js');
const B = require('./hweb-domain-billing.js');
const iso = ms => new Date(ms).toISOString();

async function sweep(deps) {
  deps = deps || {};
  const rest = deps.rest || L.rest, now = deps.now || Date.now, kv = deps.kv || M.kvAdapter(), budget = deps.budgetMs || 20000, t0 = now();
  const dom = deps.domains || D.adapter(deps.fetch);
  const logEvt = deps.logEvent || (async row => { try { await rest('POST', 'hweb_publish_log', row, { Prefer: 'return=minimal' }); } catch (_) {} });
  const bl = B.make({ rest, now, stripe: deps.stripe || L.stripe, env: deps.env, logEvt, exemptOf: async uid => { const l = await LIB.limitsOf(uid); return !!l.domain_exempt; } });
  const LIB = M.makeLib({ rest, kv, rpc: deps.rpc || ((n, a) => rest('POST', 'rpc/' + n, a)), now, planOf: deps.planOf, logEvt, onDomainActive: uid => bl.sync(uid) });
  const day = iso(now() - 86400000);
  const pending = (await rest('GET', 'hweb_domains?status=eq.pending&select=*&order=checked_at.asc.nullsfirst&limit=40', null)) || [];
  const active = (await rest('GET', 'hweb_domains?status=eq.active&checked_at=lt.' + encodeURIComponent(day) + '&select=*&order=checked_at.asc&limit=20', null)) || [];
  const res = { checked: 0, activated: 0, deactivated: 0, errors: 0 };
  for (const row of pending.concat(active)) {
    if (now() - t0 > budget) break;
    try { const o = await LIB.refreshDomain(row, dom); res.checked++; if (row.status !== 'active' && o.status === 'active') res.activated++; if (row.status === 'active' && o.status !== 'active') res.deactivated++; }
    catch (e) { res.errors++; console.error('hweb-domains-cron', row.hostname, e && e.message); try { await rest('PATCH', 'hweb_domains?id=eq.' + row.id, { checked_at: iso(now()) }, { Prefer: 'return=minimal' }); } catch (_) {} }
  }
  try { res.billing = await bl.sweep(kv); } catch (e) { res.errors++; console.error('hweb-domains-cron facturation', e && e.message); }
  return res;
}
exports.sweep = sweep;
exports.handler = async () => {
  try { const r = await sweep(); console.log('hweb-domains-cron', JSON.stringify(r)); return { statusCode: 200, body: JSON.stringify(r) }; }
  catch (e) { console.error('hweb-domains-cron', e && e.message); return { statusCode: 500, body: '{}' }; }
};
