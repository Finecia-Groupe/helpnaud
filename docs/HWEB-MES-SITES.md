# H‑Web « Mes sites web » — mise en place et vérifications

Chaque client crée, enregistre, publie, met à jour, dépublie, restaure et supprime **ses** sites, sans intervention de FINECIA dans Supabase ou Cloudflare. Adresse : `<nom>.sites.helpnaud.ai`, attribuée à la première publication puis conservée.

## Architecture
- **Hébergement** : un seul Cloudflare Worker (`cloudflare-worker/sites-worker.js`) sert tous les sites depuis Workers KV (`site:<nom>`). Un site = une clé KV, donc **aucune limite de 100 projets**.
- **Serveur** : `netlify/functions/hweb-sites.js` (+ `hweb-sanitize.js`). Vérifie la session, la propriété du site (toujours filtré par `user_id`), le courriel confirmé, les quotas et le gel. Les clés Cloudflare restent côté serveur.
- **Base** : `supabase-hweb-saas.sql` (versions, quotas, formules, dérogations, RLS « select seulement sur ses lignes », politique `hn_mfa_aal2`).
- **Anciens sites** (Netlify / Cloudflare Pages) : inchangés, gérés par « 🚀 Publier », non comptés dans ces quotas.

## Ordre de mise en service
1. **Supabase** : exécuter `supabase-hweb-saas.sql`, **puis `supabase-hweb-rev.sql`** (numéro de révision par site, pour la détection des conflits). Déployer les fichiers seulement après les deux. Puis vérifier où votre formule d’abonnement est stockée : la fonction `hweb_plan_of` essaie `ai_accounts.plan` puis `stripe_customers.plan`, sinon « gratuit ». Si vos formules sont ailleurs, envoyez-moi le nom de la table/colonne (le plus simple : résultat de `select table_name, column_name from information_schema.columns where column_name ilike '%plan%' and table_schema='public';`).
2. **Cloudflare** : *Workers & Pages → KV → Create namespace* (ex. `helpnaud-sites`). Notez son identifiant.
3. **Worker** : créer un Worker, coller `sites-worker.js`, lier le namespace KV avec le nom **SITES**, variable `BASE_DOMAIN` = `sites.helpnaud.ai`. Route : `*.sites.helpnaud.ai/*`.
4. **DNS** : enregistrement `*.sites` (type AAAA `100::`, proxifié/orange) dans la zone `helpnaud.ai`.
5. **HTTPS — point d’attention** : le certificat gratuit de Cloudflare (Universal SSL) couvre `helpnaud.ai` et `*.helpnaud.ai`, **pas** `*.sites.helpnaud.ai` (deux niveaux). Deux options : (a) activer *Advanced Certificate Manager* (payant) avec le nom `*.sites.helpnaud.ai` ; (b) choisir un domaine à un seul niveau (ex. `helpnaud.site` ou `*.helpnaud.ai` si vous acceptez que les sites partagent ce niveau) et régler `HWEB_BASE_DOMAIN` + `BASE_DOMAIN` en conséquence. **Ceci n’a pas pu être testé ici.**
6. **Netlify — variables** (noms seulement) : `HWEB_CF_ACCOUNT_ID`, `HWEB_KV_NAMESPACE_ID`, `HWEB_CF_KV_TOKEN` (jeton API limité à *Workers KV Storage : Edit*), `HWEB_BASE_DOMAIN` (défaut `sites.helpnaud.ai`), `HWEB_MAX_STORAGE_MB` (défaut 200, par compte).
7. **Déployer** sur GitHub (`supabase-hweb-rev.sql` ne se dépose pas, il s'exécute dans Supabase) : `hweb-sites.js`, `hweb-sanitize.js`, `hweb-publish.js`, `stripe-lib.js`, `index.html`, `i18n/source.json`, `cloudflare-worker/sites-worker.js` (dossier à conserver dans le dépôt, il n’est pas exécuté par Netlify). Puis `node scripts/build-i18n.js en` pour les langues.

## Conflits d'édition (un site ouvert sur plusieurs appareils ou onglets)
- Chaque site a une **révision**. Le navigateur envoie la révision qu'il a lue ; le serveur fait un `UPDATE … WHERE rev = <révision lue>` **atomique**. Si deux enregistrements partent de la même révision, un seul réussit, l'autre reçoit **409 « conflit »** : rien n'est écrit, rien n'est écrasé.
- Le même contrôle protège : enregistrer, restaurer une version, renommer, publier (le conflit est détecté **avant** toute mise en ligne) et dépublier.
- En cas de conflit, le texte non enregistré **reste dans l'éditeur** et quatre choix sont proposés : **Comparer** (lignes ajoutées/retirées), **Enregistrer ma version comme copie** (nouveau site, compte dans le quota), **Recharger la dernière version** (confirmation, car les modifications non enregistrées sont perdues) et **Enregistrer par-dessus** (confirmation ; l'autre version reste dans l'historique).
- Le gel/dégel et les actions de l'administration ne changent pas la révision du contenu.

## Isolation du contenu hébergé (en-tête `sandbox`)
Le Worker envoie `Content-Security-Policy: sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; …` sur chaque site client.
- **Effet vérifié dans un vrai navigateur (Chromium, Worker simulé)** : les styles intégrés, les images (`https:` et `data:`), les liens d'ancre et les liens `target=_blank` fonctionnent ; les scripts, les formulaires, `document.cookie` et `localStorage` sont bloqués (origine opaque). Un site client ne peut donc ni lire ni modifier un autre site de `*.sites.helpnaud.ai`, ni `helpnaud.ai`.
- **Aucune autorisation supplémentaire** (`allow-scripts`, `allow-forms`, `allow-same-origin`) n'est accordée. Si un jour des formulaires sont nécessaires, ils passeront par un service HelpNaud dédié, pas par une autorisation du bac à sable.
- **L'interface HelpNaud, H‑Web et H‑Sécurité ne sont pas touchées** : l'en-tête n'est envoyé que par le Worker. L'aperçu de l'éditeur utilise déjà un `iframe sandbox` sans autorisation.
- **Navigation multipage : non prise en charge** — le Worker ne sert que `/` et `/index.html`. Les liens vers d'autres pages affichent « Page introuvable ». Les ancres `#section` fonctionnent.
- Les liens et images pointant vers un autre site restent possibles (`https:`) ; seuls les scripts sont interdits.

## Règles appliquées
| Règle | Où |
|---|---|
| 3 sites, 1 publié, 5 publications/mois, 5 versions (gratuit) ; personnel 5/3/30/20 ; professionnel 10/10/100/50 ; entreprise 25/25/300/100 | table `hweb_quotas`, modifiable dans « Mes sites web » (section Administration, rôle + double authentification) |
| Dérogation par client | `hweb_user_limits` (action `userLimitSet`, journalisée) |
| Publier : compte connecté + courriel confirmé | `hweb-sites.js` |
| Adresse unique, conservée aux mises à jour, libérée à la suppression | index unique sur `slug` |
| Noms réservés, marques, banques, administrations refusés | `hweb-sanitize.js` (`slugProblem`) |
| Mention « Créé avec HelpNaud H‑Web » sur la formule gratuite | Worker (selon `b` dans KV) |
| Aucun script ni formulaire actif dans les sites ; CSP stricte | `sanitize` + en‑têtes du Worker |
| Gel / dégel, gel administratif non levable par le client | `hweb-sites.js`, onglet « Sites H‑Web » de H‑Sécurité |
| Enregistrer / rouvrir ne consomme pas de crédit IA | aucune fonction IA appelée ; l’édition par IA reste à brancher |

## Procédure de vérification (à faire dans l’ordre)
1. **Isolation** : deux comptes A et B. A crée un site ; B ne le voit pas (« Mes sites »). Dans Supabase (SQL Editor, rôle authenticated simulé) : `select count(*) from hweb_sites` ne renvoie que les lignes du compte.
1b. **Conflit** : ouvrir le même site dans deux onglets (A et B). Enregistrer dans A, puis dans B → B affiche « Conflit de modification », son texte est intact ; tester **Comparer**, **Copie**, **Recharger** et **Enregistrer par-dessus**. Dans B, essayer aussi « Publier » après un enregistrement dans A : la mise en ligne doit être refusée.
1c. **Bac à sable** : publier une page contenant une image, un style, un lien d'ancre, un lien externe `target=_blank` et un formulaire : tout s'affiche, le formulaire ne s'envoie pas ; dans la console du navigateur, `document.cookie` lève une erreur de sécurité. Contrôle de l'en-tête : `curl -sI https://<nom>.sites.helpnaud.ai/ | grep -i content-security`.
2. **Quota** : compte gratuit, créer 3 sites → le 4e est refusé ; publier 1 site → un 2e publié est refusé.
3. **Publication** : choisir un nom, « Vérifier », confirmer, publier → l’adresse répond sous ~1 minute (cohérence éventuelle de KV) avec la mention.
4. **Mise à jour** : modifier, enregistrer, republier → même adresse, nouveau contenu.
5. **Dépublier** → l’adresse affiche « Ce site n’est pas publié » ; **republier** → même adresse.
6. **Restaurer** une ancienne version, publier.
7. **Supprimer** → l’adresse est libre.
8. **Nom réservé / marque** : `paypal-boutique`, `www`, `banque-x` sont refusés ; un nom pris propose des variantes.
9. **Gel** : geler depuis H‑Sécurité → page « suspendu » ; dégeler → contenu rétabli. Un gel administratif ne peut pas être levé par le client.
10. **Quotas admin** : modifier une valeur → s’applique à la prochaine action, sans redéploiement ; une ligne apparaît dans `hweb_publish_log` (kind `quota`).
11. **Compte sans courriel confirmé** : la publication est refusée.

## Limites connues
- Sites d’une seule page (`/` et `/index.html`) ; pas de script ni de formulaire actif ; HTML ≤ 4,5 Mo.
- Domaine personnalisé : le Worker lit déjà `host:<domaine>` dans KV, mais l’écran de rattachement (DNS + certificat) n’est **pas encore construit**.
- Testé avec des simulations (base, Cloudflare, KV) : **rien n’a été exécuté contre vos vrais services**.
- Estimation de coûts/ressources et relais d’abus (liste de signalements) : seuls le journal et le gel sont en place.
