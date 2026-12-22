/* HelpNaud H-Web — Worker d'hébergement multiclient (Cloudflare Workers + KV).
 * Un seul Worker sert tous les sites : <nom>.sites.helpnaud.ai → lit « site:<nom> » dans KV.
 * Aucune limite de « 100 projets » : un site = une clé KV. Fichier : cloudflare-worker/sites-worker.js
 * Liaisons (wrangler.toml / tableau de bord) : KV namespace « SITES » ; variable BASE_DOMAIN (défaut sites.helpnaud.ai). */
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;
/* « sandbox » sans allow-same-origin : chaque page reçoit une origine opaque (aucun accès aux cookies/stockage d'un autre site de *.sites.helpnaud.ai, ni de helpnaud.ai) ; scripts, formulaires, fenêtres modales et plugins sont bloqués.
 * allow-popups + allow-popups-to-escape-sandbox : seuls les liens target=_blank peuvent s'ouvrir (la page ouverte n'hérite pas des restrictions). */
const CSP = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src https: data:; style-src 'unsafe-inline' https:; font-src https: data:; media-src https: data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";
const BADGE = '<a href="https://helpnaud.ai" rel="noopener" style="position:fixed;right:10px;bottom:10px;z-index:2147483000;font:12px/1.2 system-ui,sans-serif;background:#1d3b6f;color:#fff;padding:6px 10px;border-radius:999px;text-decoration:none;box-shadow:0 2px 8px #0003">Créé avec HelpNaud H‑Web</a>';
const base = extra => Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()' }, extra || {});
const page = (status, title, msg) => new Response('<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>' + title + '</title><style>body{font:18px system-ui,sans-serif;background:#f3f5f9;color:#1c2330;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}main{max-width:480px;padding:24px}</style></head><body><main><h1>' + title + '</h1><p>' + msg + '</p></main></body></html>', { status, headers: base({ 'Cache-Control': 'no-store' }) });

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Méthode non autorisée', { status: 405, headers: { Allow: 'GET, HEAD' } });
    const url = new URL(request.url), host = url.hostname.toLowerCase(), root = String(env.BASE_DOMAIN || 'sites.helpnaud.ai').toLowerCase();
    // Hôtes du site principal (jamais servis par ce Worker) : on les laisse passer vers leur origine. Utile si la route « */* » est active sur la zone.
    const pass = String(env.PASSTHROUGH_HOSTS || 'helpnaud.ai,www.helpnaud.ai').toLowerCase().split(',').map(x => x.trim());
    if (pass.includes(host)) return fetch(request);
    let slug = null;
    if (host.endsWith('.' + root)) slug = host.slice(0, -(root.length + 1));
    else { const m = await env.SITES.get('host:' + host); if (m && SLUG.test(m)) slug = m; }   // domaines personnalisés : « host:<domaine> » → nom du site
    if (!slug || !SLUG.test(slug)) return page(404, 'Site introuvable', 'Cette adresse ne correspond à aucun site.');
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
    if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (url.pathname !== '/' && url.pathname !== '/index.html') return page(404, 'Page introuvable', 'Cette page n’existe pas.');
    const raw = await env.SITES.get('site:' + slug);
    if (!raw) return page(404, 'Site introuvable', 'Ce site n’est pas publié.');
    let rec; try { rec = JSON.parse(raw); } catch (_) { return page(502, 'Site indisponible', 'Veuillez réessayer plus tard.'); }
    if (rec.x && Date.now() >= rec.x) return page(403, 'Site indisponible', 'La période d’essai de ce site est terminée.');   // coupure inscrite à la publication (essai gratuit) : valable même si la tâche quotidienne n’a pas tourné
    let html = String(rec.h || '');
    if (rec.b) html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, BADGE + '</body>') : html + BADGE;
    return new Response(request.method === 'HEAD' ? null : html, { headers: base({ 'Cache-Control': 'public, max-age=60' }) });
  }
};
