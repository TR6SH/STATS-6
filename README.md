# TRASHSTATS V4

Version web/PWA de TRASHSTATS, basée sur la V3.1.

## Nouveautés V4
- Scrobbles séparés pour chaque artiste crédité dans les tracklists MusicBrainz.
- Identifiant commun `playGroupId` pour relier les artistes d'une même écoute.
- Les statistiques par artiste restent séparées ; le temps d'écoute et les totaux d'albums comptent une seule écoute réelle.
- Pagination de la discographie MusicBrainz (jusqu'à 500 sorties).
- Recherche de photos d'artistes via Wikimedia Commons, avec image de remplacement si aucune photo n'est trouvée.
- Tracklists affichées uniquement lorsqu'une édition officielle vérifiable est disponible.
- Conservation des clés localStorage `trashstats_v2_scrobbles` et `trashstats_v2_favs`.

## Installation
Remplacer les fichiers du dépôt GitHub par ceux de cette archive, puis attendre le redéploiement GitHub Pages.
Sur iPhone/iPad, fermer puis rouvrir le site ; si l'ancienne version reste affichée, recharger le site ou vider les données du site dans Safari.

## Sauvegarde
Exporter une sauvegarde JSON depuis TRASHSTATS avant de remplacer les fichiers. Importer ensuite ce JSON dans la V4.
L'import fusionne les scrobbles et favoris et évite les doublons connus.

## Sources et limites
- MusicBrainz fournit les métadonnées de discographie et les crédits d'artistes des enregistrements.
- Cover Art Archive fournit les pochettes liées aux identifiants MusicBrainz.
- Wikimedia Commons est utilisé pour rechercher des portraits ; une photo peut manquer ou ne pas être la meilleure correspondance.
- Les catalogues communautaires peuvent être incomplets. Une tracklist non vérifiable n'est pas inventée.
- Cette PWA ne peut pas intégrer ShazamKit natif ni reconnaître la musique en arrière-plan.
- Les fonctions Firebase de compte/amis/synchronisation restent dépendantes de la configuration Firebase.

## Fichiers
`index.html`, `style.css`, `app.js`, `firebase-config.js`, `manifest.webmanifest`, `sw.js`, `README.md`.


## Import groupé de captures Deezer
- Depuis l'accueil, ouvrir « Importer mes captures » et sélectionner plusieurs images.
- OCR dans le navigateur via Tesseract.js (chargé depuis jsDelivr) ; aucune capture n'est téléversée par TRASHSTATS.
- Corriger titre, artiste, album, date et heure dans le récapitulatif avant validation.
- Les captures identiques sont décochées automatiquement lorsqu'une empreinte SHA-256 est disponible.
- L'OCR peut se tromper : vérifier chaque ligne. Les collaborations peuvent être séparées en saisissant les artistes séparés par des virgules.
- iOS ne permet pas à une PWA de surveiller automatiquement chaque capture d'écran ; l'import groupé depuis Photos reste nécessaire.
