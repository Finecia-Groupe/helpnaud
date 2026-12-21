# H-Sécurité — Banques et administrations : ce qui est couvert, ce qui manque

> **Ce document n'est pas une certification.** H-Sécurité est une protection technique des comptes HelpNaud. Pour des banques et des administrations, la conformité se prouve par des audits, des contrats et des preuves d'exploitation, que le logiciel seul ne peut pas fournir. Ne pas promettre cette couverture avant d'avoir obtenu ces éléments.

## 1. Ce que H-Sécurité apporte déjà (contrôles techniques)
| Contrôle | État | Preuve exploitable |
|---|---|---|
| Authentification forte (TOTP), obligatoire pour l'administration | en place (activer `HSEC_ADMIN_MFA=1`) | écran de code, journal `mfa_enrolled` |
| Moindre privilège (rôles propriétaire / admin / sécurité / membre) | en place pour les vues H-Sécurité | table `hsec_roles`, journal |
| Verrouillage anti-force brute, alertes, courriels | en place | `hsec_events`, courriels |
| Journal d'audit des changements sensibles | partiel (déclaré par l'application) | `hsec_audit`, rapport CSV/PDF |
| Cloisonnement des données par compte (RLS) + session validée par code | posé, à tester | règles `hn_mfa_aal2` |
| Isolation des sites H-Web (projet dédié par compte, aucun accès croisé) | en place | contrôle SQL de `supabase-hsec3.sql` |
| Gel / dégel d'un site, historique des publications, quotas | en place (à valider sur Cloudflare/Netlify réels) | `hweb_publish_log` |
| Détection de comportements inhabituels (règles fixes) | en place | alertes `anomaly` |
| Récupération sécurisée de l'accès propriétaire | en place | codes + procédure `HSEC-RECUPERATION.md` |

## 2. Exigences supplémentaires typiques (à obtenir hors du logiciel)
| Exigence | Pourquoi | Action |
|---|---|---|
| **Audit de sécurité indépendant / test d'intrusion** | tout acheteur bancaire ou public le demande | mandater un cabinet, corriger, conserver le rapport |
| **Certification ou attestation** : ISO/IEC 27001, SOC 2 Type II (ou équivalent) | preuve d'un système de gestion de la sécurité | cadrer le périmètre, préparer 6–12 mois de preuves |
| **Résidence et hébergement des données** (Canada/Québec, UE, etc.) | Loi 25 (Québec), LPRPDE, RGPD, exigences sectorielles | vérifier la région du projet Supabase, de Netlify et de Cloudflare ; contrats de sous-traitance (DPA) |
| **Gouvernance des données personnelles** | consentement, droits d'accès/suppression, registre des traitements, responsable de la protection | politique de confidentialité à jour, procédures de réponse aux demandes |
| **Déclaration des incidents** | obligation légale de notifier l'autorité et les personnes touchées dans des délais précis | procédure écrite, registre d'incidents (le module Incidents aide), exercices |
| **Conservation et intégrité des journaux** | preuve opposable | durée de conservation fixée, copie hors-ligne, journaux non modifiables |
| **Chiffrement et gestion des clés** | exigence usuelle | politique de rotation des clés (Supabase, Stripe, Cloudflare, Resend), coffre de secrets |
| **Continuité d'activité et sauvegardes testées** | disponibilité exigée par les banques | sauvegardes Supabase (PITR), plan de reprise, test de restauration |
| **Gestion des fournisseurs** | la chaîne compte (Supabase, Netlify, Cloudflare, Resend, Stripe) | évaluer leurs attestations (SOC 2, ISO), clauses contractuelles |
| **Contrôle des accès internes** | revues périodiques | revue trimestrielle des rôles, départ d'un employé = retrait immédiat |
| **Sécurité des paiements** | cartes bancaires | HelpNaud passe par Stripe (PCI DSS côté Stripe) : ne jamais stocker de numéro de carte |
| **Comptes bancaires des clients** | H-Sécurité ne se connecte pas aux banques | hors périmètre : la protection des comptes bancaires reste celle des banques |

## 3. Limites connues (à communiquer honnêtement)
- La protection couvre les comptes HelpNaud et les sites H-Web publiés par HelpNaud ; elle ne couvre pas les systèmes internes d'un client, ni son hébergement ailleurs.
- Le gel d'un site remplace le contenu par une page de suspension et rétablit la version précédente au dégel ; il ne supprime pas l'hébergement.
- Les règles de comportement sont fixes et simples : elles détectent des signaux clairs, pas toutes les attaques.
- Aucune protection n'est absolue : l'objectif est de réduire le risque et de documenter les événements.

## 4. Feuille de route recommandée
1. Finir les tests de production (voir HSEC-TESTS-ET-MISE-EN-PRODUCTION.md) et activer `HSEC_ADMIN_MFA=1`.
2. Documenter : politique de sécurité, registre des traitements, procédure d'incident, politique de sauvegarde.
3. Vérifier la résidence des données et signer les DPA avec les fournisseurs.
4. Faire un test d'intrusion externe, corriger.
5. Lancer la préparation SOC 2 / ISO 27001 si des banques ou des administrations sont ciblées.
