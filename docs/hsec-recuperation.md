# H-Sécurité — Procédure de récupération du propriétaire

Objectif : le propriétaire de HelpNaud ne doit jamais perdre définitivement l'accès à son administration.

## Niveau 1 — Codes de récupération (préventif, à faire dès le premier jour)
1. Connectez-vous, ouvrez **H-Sécurité › Centre de sécurité › Récupération et gel**.
2. Cliquez **Générer mes 10 codes**. Ils ne sont affichés **qu'une seule fois** (le serveur ne garde que leur empreinte).
3. Téléchargez/imprimez-les et rangez-les **hors ligne** et en **deux endroits séparés** (coffre + proche de confiance). Jamais dans le téléphone qui sert à la double authentification.
4. Chaque code est à usage unique. Régénérer annule tous les anciens codes.

## Niveau 2 — Déblocage par code
Compte verrouillé (trop d'essais), gelé, ou téléphone 2FA perdu :
1. Ouvrir `https://<votre-site>/recuperation.html`.
2. Saisir courriel + un code. Cocher « j'ai perdu mon application d'authentification » si besoin (la double authentification est alors réinitialisée).
3. Se connecter, changer le mot de passe, réactiver la 2FA, régénérer de nouveaux codes.
Protections : 5 essais/min/IP, 5 échecs/heure/compte, message d'erreur identique (pas d'énumération), chaque tentative est journalisée, une alerte + un courriel sont envoyés au compte.

## Niveau 3 — Propriétaire par variable d'environnement (secours serveur)
`HSEC_OWNER_EMAIL` (Netlify › Site settings › Environment variables) désigne le courriel du propriétaire **indépendamment de la base de données** : même si la table des rôles est vide ou corrompue, ce compte reste propriétaire. Ne mettez que votre courriel.

## Niveau 4 — « Bris de glace » dans le tableau de bord Supabase (plus de codes)
Authentication › Users › votre utilisateur :
- **Unban** (si le compte est gelé) ;
- **Delete factor** dans la section MFA (si la 2FA est perdue) ;
- **Send password recovery** (mot de passe oublié).
Puis, dans l'éditeur SQL, pour lever un gel/verrou :
```sql
update public.hsec_settings set frozen=false where user_id='<UUID>';
insert into public.hsec_events(user_id,email_hash,kind,detail) values ('<UUID>',(select email_hash from public.hsec_settings where user_id='<UUID>'),'unlocked','Déblocage manuel');
```
Seules les personnes ayant accès au projet Supabase peuvent le faire : protégez ce compte (2FA, mot de passe unique) et prévoyez **un second administrateur Supabase** de confiance.

## Bonnes pratiques
- Au moins 2 propriétaires (rôles) en plus de `HSEC_OWNER_EMAIL`.
- Tester la procédure **une fois à blanc** avec un compte de test avant la production.
- Ne jamais mettre `HSEC_SALT` ni les clés dans un fichier du dépôt.
