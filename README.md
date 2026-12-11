# Ma boîte à souvenirs

Mon scrapbook numérique personnel : photos, catégories, collections et chronologie.
Toutes les photos sont stockées **uniquement sur l'appareil** (IndexedDB). Rien n'est envoyé sur un serveur.
GitHub Pages sert seulement le code de l'application.

---

## 1. Mettre l'application en ligne avec GitHub Pages (une seule fois, environ 10 minutes)

1. Crée un compte gratuit sur **github.com**, si tu n'en as pas déjà un.
2. En haut à droite, touche **+** puis **New repository**.
   - Nom : par exemple `souvenirs` (cette adresse ne devra plus changer).
   - Visibilité : **Public** (obligatoire pour GitHub Pages gratuit). Seul le code est public : tes photos ne sont jamais sur GitHub.
   - Touche **Create repository**.
3. Sur la page du dépôt, touche **uploading an existing file** (ou **Add file › Upload files**).
4. Dézippe `ma-boite-a-souvenirs.zip` sur un ordinateur, puis glisse **tout le contenu** du dossier (pas le dossier lui-même) :
   `index.html`, `manifest.webmanifest`, `sw.js`, `.nojekyll`, `README.md`, et les dossiers `css`, `js` et `icons`.
   Ensuite, touche **Commit changes**.
   > Depuis un iPhone, l'envoi de dossiers est difficile : un ordinateur est plus simple pour cette étape.
5. Va dans **Settings › Pages**.
   - *Source* : **Deploy from a branch**
   - *Branch* : **main**, puis **/ (root)**, puis **Save**.
6. Après 1 à 2 minutes, l'adresse s'affiche : `https://TON-NOM.github.io/souvenirs/`

## 2. Installer sur l'iPhone

1. Ouvre l'adresse dans **Safari**.
2. Touche **Partager**, puis **Sur l'écran d'accueil**, puis **Ajouter**.
3. Ouvre l'app **depuis l'icône**, et ajoute toujours tes photos depuis cette icône.

## 3. Règles d'or pour ne jamais perdre tes souvenirs

- **Ne supprime pas l'icône** de l'écran d'accueil : cela efface les photos qu'elle contient.
- **Fais une sauvegarde régulièrement** : Réglages › Créer une sauvegarde, puis « Enregistrer dans Fichiers ».
  Copie ensuite le fichier sur un ordinateur ou une clé USB.
- **Garde la même adresse.** Si tu renommes le dépôt, l'app sera vide à la nouvelle adresse. Tu pourras restaurer une sauvegarde, mais autant l'éviter.
- Dans Réglages › Safari, **« Effacer historique et données de sites »** peut effacer aussi les données de l'app.

## 4. Nouvel iPhone ou réinstallation

Installe l'app (étape 2), puis va dans **Réglages › Restaurer une sauvegarde** et choisis le fichier `.zip`.
Si la sauvegarde contient plusieurs parties, sélectionne-les **toutes**.
Les photos originales sont aussi lisibles sans l'app : il suffit d'ouvrir le dossier `originals` du zip.

## 5. Mettre à jour l'application plus tard

1. Remplace les fichiers modifiés dans GitHub (Add file › Upload files).
2. Dans `sw.js`, augmente le numéro `VERSION` (par exemple `souvenirs-v1.0.1`), sinon l'iPhone garde l'ancienne version en cache.
3. À la prochaine ouverture, l'app affiche « Une nouvelle version est disponible ». Tes photos ne sont pas touchées.

## Structure

```
index.html            page principale
manifest.webmanifest  description PWA (nom, icônes, couleurs)
sw.js                 service worker (fonctionnement hors connexion)
css/styles.css        apparence
js/app.js             interface et navigation
js/db.js              stockage IndexedDB
js/images.js          miniatures et date de prise de vue (EXIF)
js/zip.js             lecture et écriture des sauvegardes .zip (sans bibliothèque externe)
js/backup.js          sauvegarde complète et restauration
icons/                icônes de l'application
```

Aucune dépendance externe : pas de CDN, pas de police téléchargée, pas de traceur.
