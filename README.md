# Course de motos — Solo & Multijoueur (2 à 4 joueurs)

Jeu de course de motos en français, aux couleurs JP Digital Solutions
(bleu marine `#0e2a47`, vert `#22b573`, blanc).

## Ce que fait le jeu

- **Solo** : route à 3 voies, trafic à esquiver (voitures, camions, motos
  adverses). Points : +10 dépassement, +25 frôlement, +50 bidon d'essence
  avec coup d'accélérateur. Niveau tous les 500 m, vitesse et trafic qui
  augmentent. Écran d'accident avec score, distance et meilleur score,
  bouton Rejouer. Commandes : flèches du clavier, gros boutons tactiles
  Gauche / Droite / FREIN / GAZ, glissement du doigt, pause, son moteur
  (activable / coupable).
- **Multijoueur, 2 à 4 joueurs** : accueil Solo / Créer une course /
  Rejoindre. Créer : pseudo + nombre de joueurs (2, 3 ou 4) → un code
  d'invitation à 4 caractères à partager. Rejoindre : pseudo + code.
  Salon d'attente avec la liste des pilotes, l'hôte lance la course pour
  tout le monde en même temps. Course de 2 000 m, classement et barres de
  progression en direct. Un accident en multijoueur fait perdre du temps
  mais la course continue jusqu'à l'arrivée. Podium final, bouton Revanche
  (hôte).
- **Signature** : photo de Geek, toute petite et complètement ronde, en
  haut à gauche, sur la même ligne que le titre centré « Course de motos »,
  avec « JP Digital Solutions » juste en dessous (`public/signature.jpg`).

## Technique

- `server.js` : Node.js, Express (fichiers statiques dans `public/`) +
  `ws` (WebSocket). Salles en mémoire : `createRoom`, `joinRoom`,
  `startRace`, `progress`, `rematch`, `leaveRoom`. Aucune base de données,
  aucun build.
- `public/index.html` : tout le jeu (HTML + CSS + JS, canvas).
- `render.yaml` : service Web Render, offre gratuite, Node.

## Tester en local

```bash
npm install
npm start
# puis ouvrir http://localhost:3000
# santé : curl http://localhost:3000/health
```

## Déployer sur Render

1. Crée un dépôt GitHub, par exemple `Jacques-Geek/course-de-motos-multi`,
   **public**, vide, puis pousse ce dossier dedans (branche `main`).
2. Sur [render.com](https://render.com) : **New → Web Service** →
   **Build and deploy from a GitHub repository** → choisis le dépôt.
   Render détecte `render.yaml` (Blueprint) : offre **Free**, Node,
   `npm install` puis `npm start`.
   Sinon, en manuel : Runtime **Node**, Build Command `npm install`,
   Start Command `npm start`.
3. Attends le déploiement (le premier démarrage sur l'offre gratuite peut
   prendre ~1 minute, et le service s'endort après inactivité : la première
   ouverture peut prendre ~45 secondes).
4. Le lien sera du type `https://course-de-motos-multi.onrender.com`
   — c'est ce lien qu'on envoie aux amis. Chacun ouvre le lien, crée ou
   rejoint une course avec le code, et joue sur son propre téléphone.

## Limites connues

- Les salles sont en mémoire : un redémarrage du serveur efface les
  courses en cours. Les salles en attente de plus de 2 h sont nettoyées.
- L'offre gratuite Render s'endort après inactivité.
