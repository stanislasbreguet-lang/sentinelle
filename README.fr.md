# sentinelle

Savoir qu'une app a un problème avant ses utilisateurs. sentinelle surveille vos projets en production et **ne parle que s'il y a du nouveau** : une faille, une techno qui arrive en fin de vie, une dépendance en retard d'une version majeure, une erreur en production, un site qui tombe. Quand tout va bien, elle se tait.

Gratuit à faire tourner : uniquement des offres gratuites, sans carte bancaire ni minutes de CI (voir [Coûts](#coûts)).

[English version](README.md)

## Ce qu'elle surveille

| Contrôle | Source | Quand |
|---|---|---|
| Dépendances vulnérables | `npm audit`, `composer audit` sur le lockfile de la branche déployée ; lockfiles pnpm, yarn et bun lus directement et confrontés aux avis du registre npm, sans que l'outil soit installé (workspaces compris) | chaque jour |
| PR de correctif | `npm audit fix` / `composer update`, lockfile seul, dans vos plages de versions (npm et Composer ; pour pnpm, yarn et bun, chaque faille indique comment la corriger) | chaque jour, quand une nouvelle faille a un correctif compatible |
| Fins de vie | [endoflife.date](https://endoflife.date), relié automatiquement à vos dépendances (Next.js, React, Laravel, Symfony…) et runtimes (Node depuis `engines` ou `.nvmrc`, PHP depuis `composer.json`) | chaque jour |
| Versions majeures en retard | registre npm, Packagist (dépendances directes) | chaque jour |
| Actualité sécurité | [stackalarm](https://github.com/yoanbernabeu/stackalarm), optionnel, avec un `.stackalarm.yaml` dans le projet | chaque jour |
| Erreurs en production | le collecteur (navigateur et serveur) | alerte Telegram immédiate, consignée chaque heure |
| Disponibilité | sondes UptimeRobot, réglage guidé | toutes les 5 à 15 minutes |

Les alertes vont dans une issue GitHub par repo (les nouveautés en commentaire), en notification du bureau, sur Telegram ou vers n'importe quel webhook (Slack, Discord, ntfy). Rien de déjà signalé ne revient, sauf s'il disparaît puis réapparaît. Le rapport complet de la dernière alerte est toujours écrit dans `~/.local/state/sentinelle/projects/<nom>/last-report.md`, même quand un canal n'en porte que le résumé.

## Installer

Node 20 ou plus, `git`, et [`gh`](https://cli.github.com) connecté pour les issues et les PR.

```sh
npm i -g sentinelle-cli            # la commande s'appelle `sentinelle`
sentinelle init --language fr
sentinelle add ~/code/mon-app --url https://mon-app.example
sentinelle run mon-app --dry-run    # ce qui serait signalé, rien n'est envoyé
sentinelle run mon-app --baseline   # facultatif : l'existant devient connu, seules les nouveautés suivantes alertent
sentinelle schedule install         # launchd sur macOS, systemd ou cron sous Linux
sentinelle doctor
```

Pas de machine allumée tous les jours ? Voir [templates/github-actions.yml](templates/github-actions.yml).

**Pris en charge** : macOS et Linux (Windows : dans WSL, ou avec le template GitHub Actions). Projets npm, pnpm, yarn (1 et 2+), bun et Composer. L'ancien lockfile binaire de bun, `bun.lockb`, n'est pas lu (chaque passe le rappelle, avec la commande qui le convertit en `bun.lock`). Un monorepo : ajouter le dossier de l'app (`sentinelle add ~/code/repo/apps/web`).

**Linux** : les timers systemd utilisateur s'arrêtent à la déconnexion, sauf après `loginctl enable-linger $USER` ; `schedule install` le rappelle.

**Mettre à jour** : `npm i -g sentinelle-cli@latest` (voir [CHANGELOG.md](CHANGELOG.md)), puis `sentinelle run --dry-run`. Il doit répondre « nothing new » pour chaque projet ; si une nouvelle version signale quelque chose qu'elle ne voyait pas avant et qu'on veut l'ignorer, lancer une fois `sentinelle run --baseline`. Puis relancer `sentinelle schedule install` (il enregistre le node utilisé).

## Configuration

Un fichier par utilisateur, la seule liste des projets surveillés : `~/.config/sentinelle/config.json` (`SENTINELLE_CONFIG` pour en changer). On n'y met que ce qu'on change ; le reste a une valeur par défaut (voir `src/config.js`).

```json
{
  "language": "fr",
  "roots": ["~/code/perso"],
  "exclude": ["~/code/clients", "projet-secret"],
  "alerts": { "github": { "label": "sentinelle" }, "telegram": { "enabled": false } },
  "checks": { "npm": { "minSeverity": "moderate" }, "eol": { "warnDays": 180 } },
  "schedule": { "daily": "08:37", "errorsEveryMinutes": 60 },
  "projects": [
    { "name": "mon-app", "path": "~/code/perso/mon-app", "repo": "moi/mon-app", "branch": "main",
      "url": "https://mon-app.example", "errors": true, "probes": [], "stack": [{ "product": "nodejs", "version": "22" }] }
  ]
}
```

- `roots` et `exclude` décident de ce qui peut être surveillé ; un projet exclu est ignoré même s'il est dans la liste.
- `language: "fr"` met les alertes en français.
- `branch` est la branche déployée, lue sur le remote. `add` la devine ; pour la corriger : `sentinelle add <dossier> --branch <nom>`. Une branche sans `package.json` ni `composer.json` déclenche un avertissement à chaque passe.
- `stack` ajoute les runtimes que sentinelle ne peut pas lire dans le lockfile (noms de produits d'endoflife.date).
- Les issues ne vont que dans des repos **privés**, sauf `alerts.github.publicRepos: true` : une liste de failles non corrigées se garde privée.
- Webhook : `"alerts": { "webhook": { "enabled": true, "url": "https://…" } }` envoie `{ project, text, content, url, items }` en JSON (`content` pour Discord, `text` pour Slack et ntfy).

**Secrets** : jamais dans la configuration, seulement leur nom. Ils sont lus dans les variables `SENTINELLE_SECRET_<NOM>`, sinon dans le Trousseau macOS ou `secret-tool` (Linux), sinon dans `~/.config/sentinelle/secrets.env` (lignes `nom=valeur`, `chmod 600`, `SENTINELLE_SECRETS_FILE` pour le déplacer). Ce fichier sert aux machines sans trousseau (serveur, WSL) : les tâches planifiées ne voient pas les variables du shell, et sentinelle y écrit quand aucun trousseau n'est disponible.

**État** (ce qui a déjà été signalé) : `~/.local/state/sentinelle`. Un contrôle qui échoue garde son état, une alerte qui ne part pas aussi : rien n'est perdu, tout est retenté à la passe suivante. Un contrôle qui échoue depuis plus de 48 heures (`git fetch`, `npm audit`, endoflife.date, stackalarm, collecteur) devient lui-même une alerte.

## Erreurs en production

Le collecteur est un Worker Cloudflare avec une base D1, sur l'offre gratuite.

```sh
sentinelle add ~/code/mon-app --url https://mon-app.example --errors
sentinelle telegram            # facultatif : alertes immédiates sur le téléphone
sentinelle collector deploy    # wrangler doit être connecté
```

Puis copier deux fichiers dans l'app :

- [`collector/client.js`](collector/client.js) pour les erreurs du navigateur : `watchErrors({ url: '<collecteur>/report', release })` une fois au démarrage, en production seulement (Next.js : `instrumentation-client.ts`).
- [`collector/server.js`](collector/server.js) pour les erreurs serveur : `reportServerError({ url: '<collecteur>/report/server', token, project, release }, err, route)` (Next.js : `onRequestError` dans `instrumentation.ts` ; Worker Cloudflare : par un service binding, car un Worker ne peut pas appeler un autre `*.workers.dev` du même compte). `token` est le jeton d'écriture que `collector deploy` a rangé dans le trousseau : `security find-generic-password -s sentinelle-collector-write -w` (macOS) ou `secret-tool lookup sentinelle sentinelle-collector-write` (Linux), ou dans `secrets.env`, à mettre dans une variable d'environnement côté serveur seulement.

Ce que garde le collecteur : message, pile, chemin de la page (sans paramètres), version, nombre d'occurrences. Ni IP, ni cookie, rien de la personne. Les occurrences d'un même bug sont regroupées d'un build à l'autre. Il n'accepte les rapports du navigateur que depuis les origines de vos projets (et leur jumelle en `www.`), limite le débit par IP, plafonne chaque projet à 500 erreurs distinctes et oublie celles qui n'ont pas été revues depuis 90 jours. L'en-tête `Origin` se falsifie hors d'un navigateur : les erreurs navigateur sont donc limitées à 400 par projet ; une fois plein, une erreur non revue depuis 24 heures (donc déjà relevée par `sentinelle run`) laisse sa place, sinon la nouvelle est ignorée, et les erreurs serveur (qui demandent le jeton d'écriture) ne sont jamais évincées. Une erreur jamais vue envoie un message Telegram : au plus 10 par heure pour le navigateur et 30 pour le serveur.

## Disponibilité

`sentinelle uptime [nom]` guide le réglage d'UptimeRobot (offre gratuite) pour l'`url` et les `probes` du projet.

## Coûts

sentinelle est un logiciel libre qui tourne sur votre machine. Tous les services qu'elle utilise sont gratuits, sans carte bancaire, les facultatifs aussi :

| Service | Pour | Offre gratuite | Au-delà |
|---|---|---|---|
| Registre npm, Packagist, endoflife.date | failles, majeures, fins de vie | API publiques, sans compte | rien |
| GitHub (`gh`) | issues, PR de correctif | gratuit | rien |
| Cloudflare Workers + D1 (facultatif) | erreurs en production | 100 000 requêtes par jour ; D1 : 5 Go, 5 millions de lignes lues et 100 000 écrites par jour | sur le plan gratuit, refusé jusqu'à minuit UTC, jamais facturé. `collector deploy` dit si le compte a un plan payant |
| Telegram (facultatif) | alertes immédiates | gratuit | rien |
| UptimeRobot (facultatif) | disponibilité | 50 sondes, toutes les 5 minutes | reste gratuit sauf passage à une offre payante ; vérifier ses conditions pour un usage commercial |
| GitHub Actions (template facultatif) | pas de machine allumée tous les jours | gratuit sur un repo public ; privé : 2 000 minutes par mois avec GitHub Free, une passe en prend une ou deux | GitHub s'arrête à votre plafond de dépenses, 0 $ par défaut |

Le collecteur reste très en dessous de ces quotas : 30 rapports par minute et par adresse IP, 500 erreurs par projet, au plus 10 messages Telegram par heure pour le navigateur et 30 pour le serveur, erreurs oubliées après 90 jours.

## Plugin Claude Code

```
/plugin marketplace add stanislasbreguet-lang/sentinelle
/plugin install sentinelle@sentinelle
```

Un skill : installer sentinelle, surveiller un projet, brancher ses erreurs de production, trier une alerte.

## Développer

```sh
npm test            # tests unitaires, CLI et collecteur
npm run test:e2e    # projets jetables (npm, Composer, pnpm, monorepo) avec de vraies failles, un remote local et un faux gh (réseau nécessaire)
```

## Contribuer

Voir [CONTRIBUTING.md](CONTRIBUTING.md) ; failles de sécurité : [SECURITY.md](SECURITY.md).

## Licence

MIT
