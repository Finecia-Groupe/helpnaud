/* HelpNaud H-Web — assainissement du HTML d'un site client avant stockage/publication (plateforme multiclient).
 * Retire : scripts, cadres/objets intégrés, gestionnaires d'événements, URL dangereuses, champs mot de passe, actions de formulaire.
 * Défense en profondeur : le Worker applique en plus une politique CSP qui interdit tout script. Fichier : netlify/functions/hweb-sanitize.js */
'use strict';
const MAX_HTML = 4.5 * 1024 * 1024;
const URL_ATTRS = 'href|src|action|formaction|xlink:href|poster|background|data|srcset|ping|codebase|cite|longdesc|manifest';

function normUrl(v) {   // décode les entités et retire espaces/contrôles avant de tester le schéma
  let s = String(v || '');
  s = s.replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
       .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
       .replace(/&(colon|tab|newline);?/gi, m => (/colon/i.test(m) ? ':' : ''));
  return s.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g, '').toLowerCase();
}
const bad = s => /^(javascript|vbscript|livescript|mocha):/.test(s) || /^data:(?!image\/(png|jpe?g|gif|webp|avif|svg\+xml);base64,)/.test(s);

function sanitize(input, opts) {
  opts = opts || {}; const notes = new Set();
  if (typeof input !== 'string' || !input.trim()) return { error: 'Le site est vide.' };
  if (Buffer.byteLength(input) > MAX_HTML) return { error: 'Le site est trop volumineux (4,5 Mo maximum) : réduisez le nombre ou le poids des photos.' };
  let h = input.replace(/\u0000/g, '');
  if (!/^\s*<!doctype html|^\s*<html/i.test(h)) {
    if (!opts.wrap) return { error: 'Le fichier du site est invalide : il doit commencer par <!doctype html> ou <html>.' };
    h = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' + h + '</body></html>';
  }
  const strip = (re, note, repl) => { const n = h.replace(re, repl || ''); if (n !== h) notes.add(note); h = n; };
  strip(/<!--[\s\S]*?-->/g, 'commentaires');
  strip(/<script\b[\s\S]*?<\/script\s*>/gi, 'scripts'); strip(/<script\b[\s\S]*$/i, 'scripts'); strip(/<\/?script\b[^>]*>/gi, 'scripts');
  strip(/<(iframe|frame|frameset|object|embed|applet|portal)\b[\s\S]*?<\/\1\s*>/gi, 'contenus intégrés'); strip(/<\/?(iframe|frame|frameset|object|embed|applet|portal|base)\b[^>]*>/gi, 'contenus intégrés');
  strip(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*(refresh|set-cookie|content-security-policy)[^>]*>/gi, 'redirections automatiques');
  strip(/<link\b[^>]*rel\s*=\s*["']?\s*(import|prefetch|prerender|preload|modulepreload)[^>]*>/gi, 'liens de préchargement');
  strip(/<input\b[^>]*type\s*=\s*["']?\s*password[^>]*>/gi, 'champs de mot de passe');
  for (let i = 0; i < 4; i++) strip(/(<[a-z][^>]*?)\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, 'gestionnaires d’événements', '$1');
  strip(/(<[a-z][^>]*?)\s+(srcdoc|formaction|action)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, 'actions de formulaire', '$1');
  h = h.replace(new RegExp('(\\s)(' + URL_ATTRS + ')\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'gi'), (m, sp, name, val, a, b2, c) => {
    const v = a != null ? a : b2 != null ? b2 : c; if (/^(src|srcset)$/i.test(name) && /,/.test(v) === false && !bad(normUrl(v))) return m;
    const parts = /^srcset$/i.test(name) ? v.split(',').map(x => x.trim().split(/\s+/)[0]) : [v];
    if (parts.some(u => bad(normUrl(u)))) { notes.add('liens dangereux'); return sp + name + '="#"'; }
    return m;
  });
  strip(/(expression\s*\(|behaviou?r\s*:|-moz-binding\s*:)/gi, 'styles dangereux');
  strip(/url\(\s*["']?\s*(javascript|vbscript):[^)]*\)/gi, 'styles dangereux', 'url(#)');
  if (!/<meta[^>]+charset/i.test(h) && /<head\b[^>]*>/i.test(h)) h = h.replace(/<head\b[^>]*>/i, m => m + '<meta charset="utf-8">');
  if (Buffer.byteLength(h) > MAX_HTML) return { error: 'Le site est trop volumineux (4,5 Mo maximum).' };
  return { html: h, notes: Array.from(notes) };
}

/* Nom de site (sous-domaine) : validation, mots réservés, marques sensibles (anti-hameçonnage). */
const RESERVED = ['www', 'app', 'api', 'admin', 'administrator', 'root', 'support', 'help', 'aide', 'mail', 'email', 'smtp', 'login', 'signin', 'signup', 'auth', 'account', 'compte', 'sites', 'site', 'web', 'cdn', 'static', 'assets', 'status', 'docs', 'blog', 'secure', 'security', 'securite', 'billing', 'pay', 'payment', 'paiement', 'checkout', 'dashboard', 'test', 'demo', 'staging', 'dev', 'prod', 'ftp', 'ns1', 'ns2', 'dns', 'vpn', 'webmail', 'cpanel', 'manager', 'console', 'hsec', 'hweb', 'taiso', 'itaf'];
const SENS_LONG = /(helpnaud|aidenaud|aidenaud|gofes|fineciagroup|groupefinecia|finecia|stripe|paypal|supabase|cloudflare|netlify|google|gmail|microsoft|outlook|office365|icloud|amazon|facebook|instagram|whatsapp|linkedin|twitter|youtube|netflix|mastercard|desjardins|scotiabank|banquenationale|banquelaurentienne|wellsfargo|bankofamerica|revenuquebec|agencerevenu|impotsgouv|canadagouv|bitcoin|crypto|motdepasse|updateaccount|verifyaccount)/;
const SENS_TOKEN = new Set(['naud', 'apple', 'visa', 'amex', 'interac', 'rbc', 'td', 'bmo', 'cibc', 'hsbc', 'chase', 'irs', 'cra', 'arc', 'gouv', 'bank', 'banque', 'bancaire', 'wallet', 'verify', 'verification', 'password', 'login', 'signin']);
function normSlug(raw) {
  let s = String(raw == null ? '' : raw).trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return s;
}
function slugProblem(slug, staff) {
  if (!/^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/.test(slug || '')) return 'Le nom doit contenir 3 à 40 caractères : lettres, chiffres et tirets.';
  if (/--/.test(slug) && /^xn--/.test(slug)) return 'Nom non autorisé.';
  if (RESERVED.includes(slug)) return 'Ce nom est réservé.';
  if (!staff && (SENS_LONG.test(slug.replace(/-/g, '')) || slug.split('-').some(t => SENS_TOKEN.has(t)))) return 'Ce nom évoque une marque, une banque ou un organisme : choisissez un nom propre à votre activité.';
  return null;
}
/* Vrai si le texte évoque une marque protégée (HelpNaud, FINECIA, GoFES…), une banque ou un organisme. */
function brandHit(text) { const t = String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); return SENS_LONG.test(t.replace(/[^a-z0-9]/g, '')) || t.split(/[^a-z0-9]+/).some(x => SENS_TOKEN.has(x)); }
module.exports = { sanitize, normSlug, slugProblem, brandHit, RESERVED, MAX_HTML };
