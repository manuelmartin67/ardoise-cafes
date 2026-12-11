# L'Ardoise des cafés ☕

Qui paie les cafés ce midi ? Appli web installable (Android, iPhone, PC), **sans serveur et sans compte**.

- **Appli** : https://manuelmartin67.github.io/ardoise-cafes/ (GitHub Pages ne sert qu'à télécharger l'appli, aucune donnée n'y passe)
- **Données** : sur chaque téléphone. Elles se synchronisent automatiquement entre les membres du groupe
  par le réseau public décentralisé **Nostr** (6 relais indépendants), **chiffrées** avec la clé du groupe.

## Comment ça marche

- Chaque saisie (présence, tournée, annulation, membre) est une opération datée, enregistrée sur le téléphone
  puis envoyée, chiffrée, aux relais. Les autres téléphones la reçoivent en quelques secondes.
- Fusion sans conflit : une tournée est unique ; pour les présences et les membres, la saisie la plus récente gagne.
- Sans réseau, tout reste enregistré sur le téléphone et part dès le retour du réseau.
- Si les relais oublient des données, chaque téléphone les renvoie automatiquement (il garde l'historique complet).

## Groupes

- **Créer un groupe** : nom + participants. L'appli affiche un **QR code et un lien d'invitation**.
- **Rejoindre** : dans l'appli, « Rejoindre un groupe » → scanner le QR code (ou coller le lien).
  Sur iPhone, rejoindre **depuis l'appli installée sur l'écran d'accueil** (Safari et l'appli installée ne partagent pas leurs données).
- Une appli peut suivre plusieurs groupes (menu « Groupe ▾ »).
- Toute personne qui a le lien d'invitation peut voir et modifier l'ardoise du groupe.

## Boissons et commande

- « Boissons… » (sous « Qui est là ce midi ? ») : choisir la **boisson habituelle** de chacun et modifier la **liste des boissons** du groupe.
- Dès qu'une boisson est choisie, la section **« La commande »** affiche, selon les présents cochés, les boissons regroupées
  (ex. 2 Expresso, 1 Déca) avec les prénoms, prête à être lue au comptoir. Bouton « Copier » pour la recopier.
- Partagé avec tout le groupe comme le reste. Facultatif : un groupe qui ne s'en sert pas ne voit rien de changé.

## Sauvegarde

« Groupes et sauvegarde » → **Exporter une sauvegarde** (fichier JSON avec les clés et tout l'historique) / **Restaurer**.

## Reprise de l'ancienne ardoise Google

À la création d'un groupe, la case « Reprendre l'historique de l'ancienne ardoise Google » importe les membres et les
tournées depuis le script indiqué dans `config.js`. Une fois le groupe repris, le script Google n'est plus utilisé.

## Fichiers

- `index.html` : l'écran ; `app.js` : la logique (journal d'opérations, chiffrement, synchro Nostr)
- `lib/ardoise-lib.js` : nostr-tools 2.26, qrcode-generator et jsQR, regroupés (fonctionne hors ligne)
- `sw.js` : cache hors ligne ; `config.js` : adresse de l'ancien script Google (import uniquement)

## Règle de calcul

Solde = cafés offerts − cafés bus. Parmi les présents, le solde le plus bas paie ; en cas d'égalité,
celui qui a payé il y a le plus longtemps.
