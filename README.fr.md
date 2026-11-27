# sentinelle

Savoir qu'une app a un problème avant ses utilisateurs. sentinelle surveille vos projets en production et **ne parle que s'il y a du nouveau** : une faille, une techno qui arrive en fin de vie, une dépendance en retard d'une version majeure, une erreur en production, un site qui tombe. Quand tout va bien, elle se tait.

Gratuit à faire tourner : uniquement des offres gratuites (Cloudflare Workers, UptimeRobot, Telegram), sans minutes de CI.

## Ce qu'elle surveille

| Contrôle | Source | Quand |
|---|---|---|
| Dépendances vulnérables | `npm audit`, `composer audit` sur le lockfile de la branche déployée | chaque jour |
| PR de correctif | `npm audit fix` / `composer update`, lockfile seul, dans vos plages de versions | chaque jour, quand une nouvelle faille a un correctif compatible |
| Fins de vie | [endoflife.date](https://endoflife.date), relié automatiquement à vos dépendances (Next.js, React, Laravel, Symfony…) et runtimes (Node depuis `engines` ou `.nvmrc`, PHP depuis `composer.json`) | chaque jour |
| Versions majeures en retard | registre npm, Packagist (dépendances directes) | chaque jour |
| Actualité sécurité | [stackalarm](https://github.com/yoanbernabeu/stackalarm), optionnel, avec un `.stackalarm.yaml` dans le projet | chaque jour |
| Erreurs en production | le collecteur (navigateur et serveur) | alerte Telegram immédiate, consignée chaque heure |
| Disponibilité | sondes UptimeRobot, réglage guidé | toutes les 5 à 15 minutes |

Les alertes vont dans une issue GitHub par repo (les nouveautés en commentaire), en notification du bureau, sur Telegram ou vers n'importe quel webhook (Slack, Discord, ntfy). Rien de déjà signalé ne revient, sauf s'il disparaît puis réapparaît.

## Installer

Node 20 ou plus, `git`, et [`gh`](https://cli.github.com) connecté pour les issues et les PR.

```sh
npm i -g github:stanislasbreguet-lang/sentinelle#v0.1.1
sentinelle init --language fr
sentinelle add ~/code/mon-app --url https://mon-app.example
sentinelle run mon-app --dry-run    # ce qui serait signalé, rien n'est envoyé
sentinelle run mon-app --baseline   # facultatif : l'existant devient connu, seules les nouveautés suivantes alertent
sentinelle schedule install         # launchd sur macOS, systemd ou cron sous Linux
sentinelle doctor
```

Pas de machine allumée tous les jours ? Voir [templates/github-actions.yml](templates/github-actions.yml).

## Configuration

Un fichier par utilisateur, la seule liste des projets surveillés : `~/.config/sentinelle/config.json` (`SENTINELLE_CONFIG` pour en changer). On n'y met que ce qu'on change ; le reste a une valeur par défaut (voir `src/config.js` et l'exemple du [README anglais](README.md#config)).

- `roots` et `exclude` décident de ce qui peut être surveillé ; un projet exclu est ignoré même s'il est dans la liste.
- `language: "fr"` met les alertes en français.
- Les issues ne vont que dans des repos **privés**, sauf `alerts.github.publicRepos: true` : une liste de failles non corrigées se garde privée.

**Secrets** : jamais dans la configuration, seulement leur nom. Ils sont lus dans les variables `SENTINELLE_SECRET_<NOM>`, sinon dans le Trousseau macOS ou `secret-tool` (Linux).

**État** (ce qui a déjà été signalé) : `~/.local/state/sentinelle`. Un contrôle qui échoue garde son état, une alerte qui ne part pas aussi : tout est retenté à la passe suivante.

## Erreurs en production

```sh
sentinelle add ~/code/mon-app --url https://mon-app.example --errors
sentinelle telegram            # facultatif : alertes immédiates sur le téléphone
sentinelle collector deploy    # wrangler doit être connecté
```

Puis copier deux fichiers dans l'app : [`collector/client.js`](collector/client.js) (erreurs du navigateur) et [`collector/server.js`](collector/server.js) (erreurs serveur). Le [README anglais](README.md#production-errors) détaille le branchement Next.js et Cloudflare Worker.

Le collecteur garde le message, la pile, le chemin de la page (sans paramètres), la version et le nombre d'occurrences. Ni IP, ni cookie, rien de la personne.

## Plugin Claude Code

```
/plugin marketplace add stanislasbreguet-lang/sentinelle
/plugin install sentinelle@sentinelle
```

## Licence

MIT
