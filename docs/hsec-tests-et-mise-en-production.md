# H-Sécurité — Migrations, variables, tests avant production

## 1. Base de données (dans cet ordre, éditeur SQL Supabase)
1. `supabase-hsec.sql` (déjà fait ? relancez-le, il est idempotent)
2. `supabase-hsec2.sql` (nouveau : gel, appareils, journal, rôles, incidents, codes de récupération)

## 2. Supabase Auth
Authentication › Sign In / Providers › **Multi-Factor (TOTP) : activé** (Enroll + Verify).

## 3. Variables Netlify (noms uniquement ici, valeurs chez vous)
`HSEC_SALT` (obligatoire, long et aléatoire, ne jamais changer ensuite), `HSEC_LOGIN_PROXY=1`, `HSEC_OWNER_EMAIL`, `SUPABASE_SECRET_KEY`, `SITE_URL`, `RESEND_API_KEY`, `INVITE_FROM`.

## 4. Fichiers à déployer
`index.html`, `recuperation.html`, `netlify/functions/hsec-guard.js`, `netlify/functions/hsec-center.js`, `i18n/source.json` (puis `node scripts/build-i18n.js <langue>`).

## 5. Tests automatiques (sans réseau, dans le dépôt de test)
`node hg.test.js` (verrouillage) · `node gs.test.js` (connexion gardée) · `node hc.test.js` (centre de sécurité). Les trois doivent afficher « OK ».

## 6. Tests manuels sur un déploiement de prévisualisation, avec un compte de TEST
| # | Action | Résultat attendu |
|---|--------|------------------|
| 1 | Centre de sécurité › Tableau de bord | score + niveau + recommandations |
| 2 | Double authentification › Activer, scanner, valider | facteur « actif », ligne dans le Journal |
| 3 | Recharger, ouvrir Rapports | demande de valider le code (aal2) avant l'export |
| 4 | Récupération › Générer 10 codes | codes affichés une fois ; compteur = 10 |
| 5 | 5 mauvais mots de passe | compte verrouillé, incident auto, courriel |
| 6 | /recuperation.html avec un code | déblocage ; code réutilisé = refusé |
| 7 | Gel du compte | déconnexion ; connexion refusée (423) ; sans code généré, le gel est refusé |
| 8 | Dégel via /recuperation.html | connexion à nouveau possible |
| 9 | 2e navigateur → Appareils › Révoquer | ce navigateur est déconnecté à son prochain chargement |
| 10 | Rôles : donner « sécurité » à un 2e compte | vue organisation limitée, sans gestion de rôles |
| 11 | Changer de mot de passe | ligne « Mot de passe modifié » au Journal + courriel |
| 12 | Rapports CSV et PDF | fichiers corrects, courriel masqué, pas d'IP |
| 13 | RLS : avec la clé publique, tenter un `insert`/`update` sur hsec_* | refusé |
| 14 | Changer de langue (1 langue RTL, 1 CJK) | le Centre de sécurité reste lisible |

## 7. Limites à connaître
- Gel : ferme les sessions et bloque les connexions Supabase ; un jeton déjà émis peut vivre jusqu'à ~1 h. Le gel des sites H-Web n'est pas encore branché.
- Modifications sensibles : déclarées par l'application (pas interceptées côté serveur).
- Rôles : commandent les vues d'administration de H-Sécurité, pas toute l'application.
- Les scènes animées restent une simulation pédagogique ; seul le « Centre de sécurité » et la « Protection réelle » sont réels.
- Non testé ici contre un vrai Supabase/Netlify/Resend : testez sur prévisualisation d'abord.
