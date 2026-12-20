/* HelpNaud.ai — H-Sécurité : analyse des comportements inhabituels (règles fixes, sans IA, sans données personnelles).
 * Fonction pure : reçoit les événements déjà enregistrés du compte et retourne les anomalies détectées.
 * Fichier : netlify/functions/hsec-behavior.js (aucun point d'entrée HTTP). */
'use strict';
const H = 3600000;
const ts = x => { const t = Date.parse(x); return Number.isFinite(t) ? t : null; };

/* o = { now, events:[{kind,country,created_at}], devices:[{first_seen}], publishes:[{kind,detail,created_at}] } → [{ rule, sev, text }] */
function analyse(o) {
  o = o || {}; const now = o.now || Date.now(), out = [];
  const ev = (o.events || []).map(e => ({ kind: e.kind, country: String(e.country || ''), t: ts(e.created_at) })).filter(e => e.t !== null).sort((a, b) => a.t - b.t);
  const oks = ev.filter(e => e.kind === 'login_ok'), fails = ev.filter(e => e.kind === 'login_fail');

  /* 1) Déplacement impossible : deux connexions réussies depuis deux pays différents à moins de 3 h d'intervalle. */
  for (let i = oks.length - 1; i > 0; i--) {
    const a = oks[i - 1], b = oks[i];
    if (now - b.t > 24 * H) break;
    if (a.country && b.country && a.country.toLowerCase() !== b.country.toLowerCase() && b.t - a.t < 3 * H) {
      out.push({ rule: 'travel', sev: 'high', text: 'Deux connexions réussies depuis des pays différents (' + a.country + ' puis ' + b.country + ') à moins de 3 heures d’intervalle.' }); break;
    }
  }

  /* 2) Connexion réussie juste après une série d'échecs : mot de passe peut-être deviné. */
  for (let i = oks.length - 1; i >= 0; i--) {
    const k = oks[i]; if (now - k.t > 24 * H) break;
    const before = fails.filter(f => f.t < k.t && k.t - f.t < H).length;
    if (before >= 4) { out.push({ rule: 'afterfails', sev: 'high', text: 'Une connexion a réussi juste après ' + before + ' échecs en moins d’une heure : le mot de passe a peut-être été deviné.' }); break; }
  }

  /* 3) Heure inhabituelle par rapport aux habitudes du compte (au moins 20 connexions connues ; heures UTC). */
  if (oks.length >= 21) {
    const last = oks[oks.length - 1];
    if (now - last.t < 6 * H) {
      const hist = new Array(24).fill(0), hr = t => new Date(t).getUTCHours();
      oks.slice(0, -1).forEach(e => { hist[hr(e.t)]++; });
      const h = hr(last.t), near = hist[h] + hist[(h + 23) % 24] + hist[(h + 1) % 24];
      if (near / (oks.length - 1) < 0.03) out.push({ rule: 'hour', sev: 'medium', text: 'Connexion à une heure où ce compte ne se connecte presque jamais.' });
    }
  }

  /* 4) Rafale de nouveaux appareils. */
  const newDev = (o.devices || []).map(d => ts(d.first_seen)).filter(t => t !== null && now - t < 24 * H).length;
  if (newDev >= 3) out.push({ rule: 'devices', sev: newDev >= 5 ? 'high' : 'medium', text: newDev + ' nouveaux appareils sont apparus en 24 heures.' });

  /* 5) Pic d'échecs sans verrouillage. */
  const f24 = fails.filter(f => now - f.t < 24 * H).length;
  if (f24 >= 10) out.push({ rule: 'failspike', sev: 'medium', text: f24 + ' mots de passe refusés en 24 heures.' });

  /* 6) Publications H-Web anormales (rafale ou limite quotidienne atteinte). */
  const pubs = (o.publishes || []).map(p => ({ kind: p.kind, detail: p.detail, t: ts(p.created_at) })).filter(p => p.t !== null);
  const p1 = pubs.filter(p => p.kind === 'publish' && now - p.t < H).length;
  if (p1 >= 15) out.push({ rule: 'pubburst', sev: 'medium', text: p1 + ' publications de sites en moins d’une heure.' });
  if (pubs.some(p => p.kind === 'refused' && p.detail === 'quota' && now - p.t < 24 * H)) out.push({ rule: 'pubquota', sev: 'low', text: 'La limite quotidienne de publications a été atteinte.' });
  return out;
}
const PENALTY = { high: 15, medium: 8, low: 3 };
module.exports = { analyse, PENALTY };
