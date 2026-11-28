# GlassLinks (PWA Windows 10+ & Android)

Application web progressive (**PWA**) de gestion de liens internet au style **Liquid Glass**, fonctionnant sans compilation sur **Windows 10/11** (Edge / Chrome) et **Android** (Chrome).

## Fonctionnalités principales

- **Liens & Catégories** : ajouter, modifier (nom, URL, catégorie, aperçu, image), supprimer, filtrer par catégorie, créer/renommer/supprimer des catégories.
- **MRU (Most Recently Used)** : bandeau des 6 liens utilisés le plus récemment, mis à jour automatiquement à chaque clic.
- **3 modes d'affichage** :
  - **Vignettes** avec aperçu visuel (OpenGraph automatique ou repli verre dépoli + favicon)
  - **Liste** détaillée
  - **Compacte** (grille dense)
- **Recherche instantanée** avec bouton `✕` pour vider la saisie.
- **Design Liquid Glass** : 6 fonds d'écran intégrés + import d'une image personnalisée.
- **Multilingue (i18n)** : Français et Anglais avec détection automatique de la langue du navigateur. Architecture extensible dans `src/i18n/`.
- **Authentification & Identité** :
  - **Windows Hello** (Windows 10+) et **Empreinte digitale** (Android) via **WebAuthn**.
  - **Code PIN de secours** (4 à 8 chiffres, hachage SHA-256 salé côté client).
  - **Vérification du compte attendu** lors de la connexion Google Drive / OneDrive (email autorisé).
- **Stockage au choix** :
  - Navigateur uniquement (**IndexedDB**, fonctionne hors-ligne)
  - **Fichier `.json` local** sur l'appareil (**File System Access API** — pratique aussi sur Windows pour pointer vers un dossier synchronisé par **Infomaniak kDrive**) + Export / Import `.json`
  - **Google Drive** (dossier privé `appDataFolder`, OAuth 2.0)
  - **Microsoft OneDrive** (dossier privé `approot`, OAuth 2.0 PKCE)

---

## Tester localement sur Windows

> Les fonctionnalités PWA, Service Worker et **WebAuthn (Windows Hello)** nécessitent `http://localhost` ou `https://` (pas `file://`).

Avec PowerShell (sans rien installer) ou Python :

```powershell
# Option 1 : avec Python si installé
python -m http.server 8080

# Option 2 : avec npx si Node.js est installé
npx serve . -l 8080
```

Ouvrez ensuite `http://localhost:8080` dans **Edge** ou **Chrome**, puis cliquez sur **Installer l’appli** dans la barre d’adresse ou dans l’en-tête.

---

## Déployer gratuitement sur GitHub Pages (pour Windows & Android)

1. Créez un dépôt sur votre compte **GitHub** (ex. `glasslinks`) et poussez tous les fichiers de ce dossier à la racine du dépôt.
2. Sur GitHub : **Settings → Pages → Source : Deploy from a branch** (`main` / `root`).
3. Votre application sera accessible en HTTPS à l’adresse :
   `https://<votre-pseudo>.github.io/glasslinks/`
4. Ouvrez cette URL sur **Windows** (Edge/Chrome) et sur **Android** (Chrome) pour l’installer comme application autonome.

---

## Configurer Google Drive & OneDrive (optionnel)

Dans **Paramètres → Stockage & Drive**, renseignez votre propre **Client ID** (gratuit) :

- **Google Drive** (Google Cloud Console → API Google Drive activée → Identifiants OAuth *Application Web*) :
  - Origine JavaScript autorisée : `https://<votre-pseudo>.github.io` (et `http://localhost:8080` pour les tests)
  - URI de redirection autorisée : `https://<votre-pseudo>.github.io/glasslinks/`
- **OneDrive** (Microsoft Entra / Azure App Registrations → Plateforme *Application monopage / SPA*) :
  - URI de redirection SPA : `https://<votre-pseudo>.github.io/glasslinks/`
  - Permissions Graph API : `Files.ReadWrite.AppFolder`, `User.Read`

---

## Ajouter une nouvelle langue

1. Dupliquez `src/i18n/en.js` vers par exemple `src/i18n/es.js` et traduisez les libellés (`code: 'es'`, `label: 'Español'`).
2. Importez et enregistrez la langue dans `src/i18n/index.js` dans l'objet `LOCALES`.
