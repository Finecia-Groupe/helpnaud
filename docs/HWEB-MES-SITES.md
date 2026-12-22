# H‑Web « Mes sites web » — mise en place et vérifications

Chaque client crée, enregistre, publie, met à jour, dépublie, restaure et supprime **ses** sites, sans intervention de FINECIA dans Supabase ou Cloudflare. Adresse : `<nom>.sites.helpnaud.ai`, attribuée à la première publication puis conservée.

## Architecture
- **Hébergement** : un seul Cloudflare Worker (`cloudflare-worker/sites-worker.js`) sert tous les sites depuis Workers KV (`site:<nom>`). Un site = une clé KV, donc **aucune limite de 100 projets**.
- **Serveur** : `netlify/functions/hweb-sites.js` (+ `hweb-sanitize.js`). Vérifie la session, la propriété du site (toujours filtré par `user_id`), le courriel confirmé, les quotas et le gel. Les clés Cloudflare restent côté serveur.
- **Base** : `supabase-hweb-saas.sql` (versions, quotas, formules, dérogations, RLS « select seulement sur ses lignes », politique `hn_mfa_aal2`).
- **Anciens sites** (Netlify / Cloudflare Pages) : inchangés, gérés par « 🚀 Publier », non comptés dans ces quotas.

## Ordre de mise en service
1. **Supabase** : exécuter `supabase-hweb-saas.sql`, **puis `supabase-hweb-rev.sql`, `supabase-hweb-proprietaire.sql` et `supabase-hweb-trial.sql`** (essai gratuit) (numéro de révision par site, pour la détection des conflits). Déployer les fichiers seulement après les deux. Puis vérifier où votre formule d’abonnement est stockée : la fonction `hweb_plan_of` essaie `ai_accounts.plan` puis `stripe_customers.plan`, sinon « gratuit ». Si vos formules sont ailleurs, envoyez-moi le nom de la table/colonne (le plus simple : résultat de `select table_name, column_name from information_schema.columns where column_name ilike '%plan%' and table_schema='public';`).
2. **Cloudflare** : *Workers & Pages → KV → Create namespace* (ex. `helpnaud-sites`). Notez son identifiant.
3. **Worker** : créer un Worker, coller `sites-worker.js`, lier le namespace KV avec le nom **SITES**, variable `BASE_DOMAIN` = `sites.helpnaud.ai`. Route : `*.sites.helpnaud.ai/*`.
4. **DNS** : enregistrement `*.sites` (type AAAA `100::`, proxifié/orange) dans la zone `helpnaud.ai`.
5. **HTTPS — point d’attention** : le certificat gratuit de Cloudflare (Universal SSL) couvre `helpnaud.ai` et `*.helpnaud.ai`, **pas** `*.sites.helpnaud.ai` (deux niveaux). Deux options : (a) activer *Advanced Certificate Manager* (payant) avec le nom `*.sites.helpnaud.ai` ; (b) choisir un domaine à un seul niveau (ex. `helpnaud.site` ou `*.helpnaud.ai` si vous acceptez que les sites partagent ce niveau) et régler `HWEB_BASE_DOMAIN` + `BASE_DOMAIN` en conséquence. **Ceci n’a pas pu être testé ici.**
6. **Netlify — variables** (noms seulement) : `HWEB_CF_ACCOUNT_ID`, `HWEB_KV_NAMESPACE_ID`, `HWEB_CF_KV_TOKEN` (jeton API limité à *Workers KV Storage : Edit*), `HWEB_BASE_DOMAIN` (défaut `sites.helpnaud.ai`), `HWEB_MAX_STORAGE_MB` (défaut 200, par compte).
7. **Déployer** sur GitHub (`supabase-hweb-rev.sql` ne se dépose pas, il s'exécute dans Supabase) : `hweb-sites.js`, `hweb-sanitize.js`, `hweb-publish.js`, `stripe-lib.js`, `index.html`, `i18n/source.json`, `cloudflare-worker/sites-worker.js` (dossier à conserver dans le dépôt, il n’est pas exécuté par Netlify). Puis `node scripts/build-i18n.js en` pour les langues.

## Essai gratuit « Découverte » (30 jours) puis abonnement
**Calendrier par défaut** (tous les nombres sont modifiables dans « Mes sites web → Administration ») :

| Jour | Ce qui se passe |
|---|---|
| 1 | Début de l'essai à la **première création d'un site** (sans carte bancaire) |
| 16, 23, 29 | Rappels par courriel (J‑14, J‑7, J‑1) |
| 30 | Fin de l'essai : plus de création de site ni de publication ; **les sites restent en ligne** (délai de grâce de 7 jours) ; courriel « essai terminé » |
| 37 | **Dépublication automatique** : brouillons et versions conservés ; courriel « site hors ligne » |
| 37 → 120 | Conservation (90 jours après la fin de l'essai) : modification et **téléchargement** possibles |
| Abonnement | Remise en ligne automatique (au plus tard à la prochaine tâche quotidienne, ou dès que le client ouvre « Mes sites web »), mention retirée si la formule le permet |

- **Aucune suppression automatique** : à la fin de la conservation, rien n'est effacé tout seul. La politique de suppression définitive (avec avertissements préalables) reste à décider.
- **Exemptés** : le propriétaire (`proprietaire`) et toutes les formules payantes. Si un client payant revient à la formule gratuite, l'essai déjà écoulé s'applique (ses sites sont coupés).
- **Tâche quotidienne** `hweb-trial-cron` (netlify.toml, tous les jours à 13 h UTC, environ 8 h à Toronto) : rappels, fin d'essai, dépublication, remise en ligne. Courriels via Resend (`RESEND_API_KEY`, `INVITE_FROM`). Elle traite jusqu'à 300 comptes par passage, les plus anciennement vérifiés d'abord.
- **Filet de sécurité** : la date de coupure est aussi inscrite dans la copie en ligne (`x`) ; le Worker affiche « Site indisponible » après cette date, **même si la tâche quotidienne est en panne**.
- **Administration** : réglages (essai activé/désactivé, durée, grâce, conservation, rappels), prolongation exceptionnelle par compte (1 à 365 jours, journalisée), tableau des essais (en cours, en grâce, terminés, passés à un abonnement — échantillon des 100 plus récents). Rôle administrateur + double authentification exigés.
- **Anti‑renouvellement** : le courriel est normalisé (`a.b+x@gmail.com` = `ab@gmail.com`) ; un second compte avec la même adresse normalisée **ne redémarre pas l'essai**. Limite : une personne qui utilise une adresse réellement différente obtient un nouvel essai ; les protections de H‑Sécurité et la confirmation du courriel limitent seulement l'abus.
- **Facturation** : cette fonction ne prélève rien ; l'abonnement passe par votre processus Stripe existant. Pour qu'une souscription remette les sites en ligne, `ai_accounts.plan` doit changer (c'est déjà le cas via `svc_stripe_set_plan`).
- **Phrase à afficher** (déjà dans l'écran) : « Découvrez H‑Web gratuitement pendant 30 jours… Vous restez libre de télécharger votre site pendant la période de conservation. »

## Niveau interne « proprietaire »
Le compte propriétaire a la formule `proprietaire` dans `ai_accounts.plan`. `supabase-hweb-proprietaire.sql` crée le niveau du même nom : plafonds très élevés (1000 sites, 100 000 publications/mois), 500 versions, domaine personnalisé, sans mention, collaboration. Aucun abonnement ni Stripe. Les limites techniques restent actives (HTML ≤ 4,5 Mo, stockage par compte, débit, courriel confirmé, gel, journal). **Vérifier** (requêtes d'aide dans le fichier SQL) qu'aucun client ne peut écrire lui-même `ai_accounts.plan`.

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

## Noms protégés
Refusés aux clients (le propriétaire/administrateur peut les utiliser) : tout nom qui contient `helpnaud`, `aidenaud`, `gofes` (donc gofes-app, gofesapps…), `fineciagroup`, `groupefinecia` ou `finecia`, avec ou sans tirets (`help-naud`, `groupe-finecia`) ; `naud` seul (ou comme mot isolé : `naud-shop`). Les noms courants qui contiennent « naud » dans un autre mot (`arnaud-plomberie`, `renaud-auto`) restent permis. S'ajoutent les mots réservés (www, admin, api, login…), les marques et les organismes. La liste est dans `hweb-sanitize.js` (`SENS_LONG`, `SENS_TOKEN`, `RESERVED`).

## Où se trouve « Mes sites web »
Sur **helpnaud.ai/Web** (page H‑Web) : bouton « 📁 Mes sites web » dans l'encadré du haut, et à côté de « 🚀 Publier » après une génération. Liens directs : `…/#mes-sites`. Dans l'application complète : même page H‑Web.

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
1d. **Essai** : créer un site avec un compte gratuit → bandeau « Période Découverte : 30 jours restants » ; dans Supabase, `select * from hweb_trial;` montre la ligne. Pour simuler : `update hweb_trial set started_at = now() - interval '31 days' where user_id = '<UUID>';` → bandeau « terminée », création et publication refusées, site encore en ligne ; puis `... interval '38 days'` et attendre la tâche quotidienne (Netlify → Functions → hweb-trial-cron → *Run now* si disponible) : site hors ligne, courriels reçus. Accorder un abonnement (`svc_stripe_set_plan`) → le site revient. **Remettre la date d'origine après le test.**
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

## Domaines personnalisés (Cloudflare for SaaS) — état : programmé + testé sur simulation, PAS en production
**Fonctionnement.** Le client (formule avec domaine, site déjà publié) saisit `www.sondomaine.com` dans « Domaine personnalisé ». Le serveur valide le nom (refuse `helpnaud.ai` et sous-domaines, hôtes partagés comme `pages.dev`/`netlify.app`, adresses IP, jokers, noms de marque), crée un *Custom Hostname* chez Cloudflare (validation TXT, certificat DV, renouvellement automatique par Cloudflare), enregistre la ligne dans `hweb_domains` et affiche les enregistrements DNS à créer. Un domaine = un compte = un site (index unique). Dès que Cloudflare annonce « active », la tâche planifiée `hweb-domains-cron` (toutes les 15 min) ou le bouton « Vérifier » écrit `host:<domaine>` → slug dans KV ; le Worker sert alors le site. Suppression du domaine ou du site : retrait chez Cloudflare + KV.

**Ce que VOUS devez faire (rien n’est souscrit à votre place).**
1. Cloudflare → zone `helpnaud.ai` → SSL/TLS → **Custom Hostnames** : activer le service. Les 100 premiers noms d’hôtes sont gratuits sur les formules Free/Pro/Business, puis ~0,10 $ US par nom supplémentaire (à confirmer sur votre tableau de bord avant d’activer ; vérifiez si une carte de paiement est exigée). **Je n’ai rien activé ni payé.**
2. DNS : créer un enregistrement **proxifié** (nuage orange) `domains.helpnaud.ai` de type `AAAA` valeur `100::` (origine fictive), puis le désigner comme « Fallback Origin » dans Custom Hostnames.
3. Worker : pour que le Worker reçoive les domaines clients, ajouter la route `*/*` (zone helpnaud.ai) → `helpnaud-sites-worker`. Cette route attrape aussi le site principal : le nouveau Worker laisse passer `helpnaud.ai` et `www.helpnaud.ai` (variable optionnelle `PASSTHROUGH_HOSTS`). **Vérifiez immédiatement que https://helpnaud.ai fonctionne après l’ajout de la route**, sinon retirez-la. Ajoutez aussi, par prudence, des routes « Worker : aucun » pour `helpnaud.ai/*` et `www.helpnaud.ai/*`, et toute autre sous-domaine de service (api, mail…) que vous utilisez.
4. Jeton API Cloudflare dédié (permission **SSL et certificats : modifier**, limité à la zone helpnaud.ai). Variables Netlify (noms seulement, jamais dans un fichier) : `HWEB_CF_SAAS_TOKEN`, `HWEB_CF_ZONE_ID` (ID de zone, 32 caractères), `HWEB_CNAME_TARGET` (= `domains.helpnaud.ai`).
5. Sans ces variables, l’ajout d’un domaine répond « service non configuré » (503) et rien d’autre ne casse.

**HTTPS de `nom.sites.helpnaud.ai`.** Le certificat Universal SSL gratuit de Cloudflare ne couvre que `helpnaud.ai` et `*.helpnaud.ai`, **pas** `*.sites.helpnaud.ai` (deux niveaux). `demo.sites.helpnaud.ai` fonctionne selon vos essais, mais testez un second nom (publier un site `essai-https`). Si le navigateur affiche une erreur de certificat, deux solutions : (a) Advanced Certificate Manager (payant, ~10 $/mois — **à votre autorisation seulement**) avec `*.sites.helpnaud.ai`; (b) passer à un seul niveau (`nom-sites.helpnaud.ai` ou domaine dédié), ce qui demande de changer `BASE_DOMAIN`.

## Collaboration — état : programmée + testée sur simulation, PAS en production
Rôles : **lecture seule** (voir), **modification** (enregistrer, restaurer des versions), **publication** (en plus : publier/dépublier). Le **propriétaire** seul gère nom, domaines, invitations, rôles, suppression, gel. Les quotas (formule du propriétaire) s’appliquent : `max_collaborators`, publications, versions. Les versions écrites par un collaborateur restent au nom du propriétaire avec `author_id`. Invitation : lien à jeton (stocké haché), valable 7 jours, à usage unique, **liée au courriel invité** et à un compte au courriel confirmé ; courriel via Resend (sinon le lien est affiché au propriétaire). Révocation immédiate ; un collaborateur peut quitter. Aucun accès aux domaines, facturation (Stripe inchangé) ni à l’administration.

## Hiérarchie des variables et ordre SQL (mise à jour)
SQL dans l’ordre : `supabase-hweb-saas.sql` → `-rev.sql` → `-proprietaire.sql` → `-trial.sql` → `supabase-hweb-collab.sql` → `supabase-hweb-domain-billing.sql` → **`supabase-hweb-billing-hardening.sql`** (correctif de durcissement : journal, verrou de facturation, retrait de TRUNCATE ; à exécuter AVANT d'activer la facturation, sans danger à relancer). Fichiers : fonctions dans `netlify/functions/` (`hweb-sites.js`, `hweb-domains.js`, `hweb-domains-cron.js`, `hweb-sanitize.js`), `netlify.toml`, `cloudflare-worker/sites-worker.js` (à recoller dans Cloudflare), `index.html`, `i18n/source.json` (puis `node scripts/build-i18n.js en`). Tests : `tests/col.test.js`, `tests/msui5.js` (facultatifs).

## Vérifications 12 à 20 (nouveau)
12. **SQL** : après `supabase-hweb-collab.sql`, `select tablename from pg_tables where tablename in ('hweb_site_members','hweb_site_invites','hweb_domains');` → 3 lignes.
13. **Invitation** (compte Pro/Entreprise ou `proprietaire`) : inviter un second compte → courriel reçu → lien → « Partagés avec moi » ; un 3e compte ne voit rien ; un autre courriel est refusé.
14. **Rôles** : lecture seule ne peut pas enregistrer ; modification ne peut pas publier ; publication peut publier mais ne voit ni Domaines ni Collaboration.
15. **Révocation** : retirer l’accès → le site disparaît immédiatement chez le collaborateur.
16. **Quota collaborateurs** : au-delà du plafond de la formule → refus ; formule gratuite → « non inclus ».
17. **Domaine (après activation Cloudflare)** : ajouter `www.<un-domaine-à-vous>`, créer les DNS affichés, « Vérifier » jusqu’à « Actif (HTTPS) » → le site répond sur ce domaine ; vérifier que https://helpnaud.ai fonctionne toujours.
18. **Domaine déjà pris** : le même domaine par un autre compte → refusé ; un domaine `helpnaud.ai`, `x.pages.dev` → refusé.
19. **Suppression** du domaine puis du site → plus d’accès, et le domaine disparaît du tableau Cloudflare Custom Hostnames.
20. **Propriétaire** : aucun abonnement requis (niveau `proprietaire`, plafonds 100 domaines / 50 collaborateurs, modifiables dans l’administration).

## Domaines supplémentaires facturés à l'unité — état : programmé + testé sur simulation ; FACTURATION DÉSACTIVÉE, rien n'a été modifié dans Stripe
**Règle.** Chaque formule inclut un nombre de domaines (`max_domains`, modifiable en administration). Au-delà, si la facturation est activée, le client peut ajouter des domaines payants **à l'unité, par mois**, regroupés avec son abonnement (un article d'abonnement Stripe « domaine » ajouté à l'abonnement existant, un seul article par prix unitaire). Un **nom d'hôte** = une unité (« exemple.com » et « www.exemple.com » = 2). Abonnement annuel : l'article est facturé 12 × le prix mensuel, par an. Tarifs initiaux (cents de dollar US par mois) : Découverte/gratuit non offert, Essentiel 50, Avancée 50, Pro 40, Affaires 30, Institution 20. Propriétaire : exemption permanente. Dérogations : « domaines gratuits » par compte. Plafond de domaines payants par compte (défaut 50).

**Garde-fous.**
- Interrupteur général `domain_billing_enabled` : **faux par défaut** (administration → « domaines supplémentaires facturés », double authentification exigée).
- Même activé, aucun domaine payant n'est accepté tant que les variables Netlify `HWEB_DOMAIN_BILLING_LIVE=1`, `HWEB_STRIPE_DOMAIN_PRODUCT` (id d'un produit Stripe « Domaine supplémentaire » que vous créez) et `STRIPE_SECRET_KEY` ne sont pas toutes présentes. L'écran d'administration affiche lesquelles manquent.
- Confirmation obligatoire du client, avec le coût, avant tout ajout payant (l'abonnement est vérifié à ce moment : actif et en dollars US).
- **La facturation commence à l'activation** du domaine (DNS validé + HTTPS actif). Un domaine en attente, en erreur ou suspendu n'est pas facturé. Si Stripe échoue à ce moment, le domaine reste actif, le registre `hweb_domain_billing` note l'erreur et la tâche planifiée réessaie toutes les 15 minutes (anomalies visibles en administration).
- Anti double facturation : une synchronisation à la fois par compte, clé d'idempotence Stripe sur la création de l'article, déduplication des articles « domaine » au même prix.
- L'interrupteur général ne gouverne que les **nouveaux** domaines payants : l'éteindre n'arrête pas la facturation des domaines déjà confirmés (le client a accepté ce prix) ; seule la suppression du domaine ou une exemption l'arrête.
- **Interrupteur respecté à chaque synchronisation** : lu à chaque passage ; éteint, plus aucun article n'est créé ni augmenté chez Stripe (les baisses et retraits restent appliqués pour ne jamais continuer à facturer un domaine retiré).
- **Aucune décision de facturation sans vérification** : si la formule du compte ou son exemption ne peut pas être vérifiée (erreur de base), la synchronisation s'arrête sans aucun appel Stripe en écriture et aucun domaine payant n'est proposé.
- **Un domaine suspendu ne revient jamais sur une simulation** : il faut une vraie lecture Stripe (variables présentes, abonnement actif). En mode « à blanc », il reste suspendu.
- **Verrou en base** (`hweb_billing_locks`) : une seule instance du serveur synchronise un compte à la fois (60 s, repris s'il expire) ; sans verrou ou sans la table, rien n'est facturé. En plus : clé d'idempotence Stripe et déduplication.
- **Concordance des montants** : le client doit confirmer le montant exact en vigueur ; si le tarif change entre l'affichage et la confirmation, l'ajout est refusé et il doit reconfirmer. Chaque domaine est facturé au prix enregistré à sa confirmation (un changement de tarif ne touche pas les domaines déjà confirmés) ; le montant créé chez Stripe est comparé au montant confirmé et l'article est annulé s'il diffère.
- Exemption du propriétaire (formule `proprietaire` ou dérogation) vérifiée aussi à la synchronisation : un compte exempté n'est jamais facturé et ses articles « domaine » sont retirés.
- Retrait du domaine ou suppression du site : la facturation future diminue puis s'arrête (au prorata, `create_prorations`) ; si Stripe échoue, la tâche planifiée réessaie.
- Abonnement devenu inactif : 7 jours de grâce, puis les domaines payants sont suspendus (le site HelpNaud reste en ligne) ; ils reviennent automatiquement au retour de l'abonnement.
- Le webhook Stripe ignore l'article « domaine » pour déterminer la formule (modification de `stripe-lib.js`, `planFromSubscription`).
- Facturation en dollars US seulement ; abonnement dans une autre devise → refus.

**Mise en service (à votre rythme, rien n'est automatique).**
1. Exécuter `supabase-hweb-domain-billing.sql` (après `-collab.sql`).
2. Déployer `hweb-domain-billing.js`, `hweb-sites.js`, `hweb-domains-cron.js`, `stripe-lib.js`, `index.html`. Tant que l'interrupteur est éteint, le comportement est identique à avant.
3. Essai en mode TEST de Stripe d'abord : créer dans Stripe (mode test) un produit « Domaine supplémentaire », poser les trois variables avec les clés de test, activer l'interrupteur, ajouter un domaine payant avec un compte de test abonné (carte de test), vérifier l'article ajouté sur l'abonnement, retirer le domaine, vérifier que l'article disparaît.
4. Seulement ensuite, passer en production avec vos clés réelles.

**Vérifications 21 à 26.** 21. Interrupteur éteint : un domaine au-delà du quota est refusé. 22. Interrupteur allumé sans variables : refusé aussi, l'administration liste les variables manquantes. 23. Mode test complet (étape 3). 24. Compte propriétaire : jamais de domaine payant. 25. Résilier l'abonnement de test → au bout de 7 jours (ou en avançant la date) les domaines payants sont suspendus ; ré-abonner → rétablis. 26. Changer un tarif en administration : le prochain affichage de coût et les nouveaux domaines utilisent le nouveau prix ; les domaines déjà confirmés gardent le prix confirmé.

## Test de rattachement d'un domaine à vous (sans toucher aux sites existants)
Le test se fait avec un NOUVEAU site de test, jamais un site existant.
1. Dans « Mes sites web », créez « Test domaine » (site vierge), publiez-le une première fois : il reçoit son adresse `….sites.helpnaud.ai`.
2. Dans ce site, « Domaine personnalisé » → saisissez un **sous-domaine inutilisé** d'un domaine à vous (FINECIA GROUPE, HelpNaud, GoFES, Naud, AideNaud, helpers, helpN, FINECIA…), par exemple `test-hweb.votredomaine.com`. N'utilisez ni le domaine nu ni un nom déjà en service. Le compte propriétaire (ou personnel autorisé) peut rattacher un nom de marque ; un client ordinaire ne le peut pas.
3. Chez le registraire ou dans la zone DNS de ce domaine, ajoutez seulement les enregistrements affichés (un CNAME vers la cible HelpNaud et le TXT de validation). N'effacez ni ne modifiez aucun autre enregistrement.
4. Cliquez « Vérifier » (la tâche planifiée le refait toutes les 15 minutes) jusqu'à « Actif (HTTPS) », puis ouvrez `https://test-hweb.votredomaine.com`.
5. Retirez ensuite le domaine (« Supprimer ») et supprimez les deux enregistrements DNS ; vérifiez dans Cloudflare → Custom Hostnames que l'entrée a disparu.
La facturation reste éteinte pendant ce test : ces domaines sont dans le quota inclus du compte propriétaire.

## Limites connues
- Sites d’une seule page (`/` et `/index.html`) ; pas de script ni de formulaire actif ; HTML ≤ 4,5 Mo.
- Domaines personnalisés et collaboration : **programmés et testés sur simulation uniquement** (voir « Domaines » et « Collaboration » ci-dessous). Rien n’est en service tant que Cloudflare for SaaS n’est pas activé par vous et que les vérifications 12 à 20 n’ont pas réussi.
- Testé avec des simulations (base, Cloudflare, KV) : **rien n’a été exécuté contre vos vrais services**.
- Estimation de coûts/ressources et relais d’abus (liste de signalements) : seuls le journal et le gel sont en place.
