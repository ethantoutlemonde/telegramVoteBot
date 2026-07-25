# Setup userbot — à faire côté toi (10 min, gratuit)

Le **userbot** est un compte utilisateur Telegram piloté par le backend (via GramJS).
C'est lui qui **crée les groupes de vote** quand tu fais `/create` (un bot ne peut pas
créer de groupe, un compte utilisateur si).

Pendant que tu fais ces étapes, je branche le code. Coche au fur et à mesure.

---

## ☐ 1. Un compte Telegram pour le userbot

- Utilise un compte **dédié** de préférence (pas ton perso), car c'est lui qui créera
  les groupes et en sera membre.
- Il faut un **numéro de téléphone** (pour le SMS de connexion). Un numéro que tu as
  déjà suffit ; un 2ᵉ numéro si tu veux le séparer.
- ⚠️ Ne fais rien d'abusif (spam, création massive) : les userbots sont tolérés mais
  pas officiels.

## ☐ 2. Obtenir API_ID et API_HASH

1. Va sur **https://my.telegram.org** → connecte-toi avec le numéro du compte userbot.
2. Clique **API development tools**.
3. Crée une app (n'importe quel titre, ex. « vote-factory », platform « Other »).
4. Note les deux valeurs affichées :
   - **`api_id`** (un nombre)
   - **`api_hash`** (une chaîne hex)

## ☐ 3. Régler ton bot factory dans @BotFather

Pour que le bot puisse être ajouté aux groupes et y lire les commandes :

1. @BotFather → `/setjoingroups` → choisis ton bot → **Enable**.
2. @BotFather → `/setprivacy` → ton bot → **Disable** _(recommandé : il verra les
   commandes dans les groupes)_.
3. Récupère le **@username** de ton bot (ex. `@ma_vote_factory_bot`).

## ☐ 4. Remplir le `.env`

Ajoute (garde ton `BOT_TOKEN` existant) :

```
BOT_TOKEN=...              # déjà rempli
BOT_USERNAME=@ton_bot      # le @username exact de ton bot factory (étape 3)

# userbot (GramJS)
API_ID=1234567            # étape 2
API_HASH=abcdef0123...    # étape 2
TELEGRAM_SESSION=         # ← on le remplit à l'étape 5
```

## ☐ 5. Générer la session du userbot (une seule fois)

Une fois `API_ID` / `API_HASH` remplis :

```bash
cd backend
npm run userbot:login
```

Le script va te demander :
- ton **numéro** (format international, ex. `+33612345678`),
- le **code** reçu dans Telegram,
- ton **mot de passe 2FA** si tu en as un (sinon laisse vide).

À la fin il affiche une longue chaîne **`TELEGRAM_SESSION=...`**.
👉 Copie-la dans ton `.env` (champ `TELEGRAM_SESSION`).

> Cette chaîne = ta session connectée. **Ne la partage pas, ne la commit pas**
> (le `.env` est déjà gitignoré). Elle évite de se reconnecter par SMS à chaque fois.

## ☐ 6. Lancer

```bash
npm run bot
```

Au démarrage tu dois voir `Userbot connecté.` en plus de `Bot démarré.`

---

## Ce que ça change à l'usage

- **En DM avec le bot** : `/create Seat SEAT 100` → le userbot crée un **nouveau
  groupe** « Seat », y ajoute le bot, et te renvoie un **lien d'invitation**.
- Tu **rejoins le groupe** via le lien → c'est là qu'on fait `/init`, `/propose`,
  qu'on vote, etc.
- Le `chatId` du nouveau groupe est **stocké et rattaché** au smart contract.

## Si le userbot n'est pas configuré

Le bot fonctionne quand même (mode mock / dev) : `/create` sans userbot te dira
simplement de créer un groupe et d'ajouter le bot manuellement (auto-bind). Tu peux
donc développer sans faire ce setup tout de suite.
