# Backend — bot Telegram de gouvernance on-chain

Bot Telegram en **TypeScript + [ethers](https://docs.ethers.org/) v6** qui pilote
les smart contracts (voir [`../smart_contract/`](../smart_contract/)). Modèle
**custodial** : chaque utilisateur a un wallet géré par le backend, donc aucun
membre n'a besoin d'installer un wallet pour voter.

> Vue d'ensemble du projet → [`../README.md`](../README.md)

---

## Architecture

```
Telegram ──► src/bot.ts ──► src/channelService.ts ──► src/chain.ts (Chain)
             (commandes,        (1 méthode =              │
              wizards,          1 action métier)          ▼
              messages)                            src/onchainChain.ts (ethers)
                                                            │
                                                            ▼
                                              ChannelFactory / AccessToken /
                                              IdentityNFT / Governance (Sepolia)
```

| Fichier | Rôle |
|---|---|
| [`src/bot.ts`](src/bot.ts) | Câblage Telegram : commandes, wizards interactifs, boutons de vote, messages. |
| [`src/channelService.ts`](src/channelService.ts) | `ChannelBackend` — la couche métier appelée par le bot. Ne connaît que l'interface `Chain`. |
| [`src/types.ts`](src/types.ts) | Types partagés + interface `Chain` (contrat entre le service et son implémentation). |
| [`src/chain.ts`](src/chain.ts) | Construit la `Chain` on-chain à partir de l'`.env` (RPC en fallback, clés…). |
| [`src/onchainChain.ts`](src/onchainChain.ts) | Implémentation `Chain` via ethers : signe les transactions, décode les erreurs. |
| [`src/abis.ts`](src/abis.ts) | ABIs "human-readable" des 4 contrats (fonctions + erreurs utilisées). |
| [`src/store.ts`](src/store.ts) | Persistance JSON (wallets custody **chiffrés**, mapping usernames, channels). |
| [`src/userbot.ts`](src/userbot.ts) | Client GramJS (compte utilisateur) : crée les groupes Telegram à la création d'un channel. |
| [`test/`](test/) | `MockChain` (test double en mémoire) + suite de tests (`node:test`). |

## Modèle custodial + self-funding

- Chaque utilisateur Telegram obtient un **wallet custody** (clé générée et
  **chiffrée** côté serveur) au premier contact avec le bot.
- Un wallet démarre **vide** : personne ne peut vider un fonds partagé en spammant
  `/wallet`. C'est l'**owner** qui avance le gas à ses membres via `/grant`
  (`FUND_AMOUNT` ETH, configurable).
- Le **verifier** est le seul wallet autorisé à minter les cartes d'identité
  (`IdentityNFT.mint`). Avant de minter, le membre lui rembourse `MINT_FEE` depuis
  son propre wallet — le backend n'avance jamais de gas net.
- Chaque groupe Telegram = un **channel** (siège + carte + gouvernance déployés
  une fois via `ChannelFactory.createChannel`). Le bot sert un nombre illimité de
  channels simultanément.

## Lancer le bot

```bash
npm install
cp .env.example .env    # voir la description de chaque champ dans le fichier
npm run bot
```

Sans `API_ID`/`API_HASH`/`TELEGRAM_SESSION` (userbot), le bot tourne en mode
**auto-bind** : ajouter le bot à un groupe Telegram y crée le channel
automatiquement. Avec le userbot configuré, `/create` en DM crée le groupe **et**
le channel d'un coup, puis renvoie un lien d'invitation.

### Configurer le userbot (optionnel)

Un bot Telegram ne peut pas créer de groupe — un compte utilisateur, si. Le
userbot (via [GramJS](https://gram.js.org/)) crée le groupe à la place de l'owner
quand celui-ci fait `/create` en DM.

1. Un compte Telegram dédié (numéro de téléphone requis pour le login).
2. Récupérer `API_ID` / `API_HASH` sur https://my.telegram.org (API development tools).
3. Dans @BotFather : `/setjoingroups` → Enable, et noter le `@username` du bot (→ `BOT_USERNAME`).
4. Générer la session (une seule fois) :
   ```bash
   npm run userbot:login
   ```
   Suivre les invites (numéro, code SMS, 2FA éventuel) — le script affiche
   `TELEGRAM_SESSION=...` à coller dans `.env`.
5. Relancer `npm run bot` : `Userbot connecté.` doit s'afficher au démarrage.

Sans ce setup, le bot reste utilisable via le mode auto-bind (moins magique, zéro
compte supplémentaire à gérer).

## Tester (sans réseau, sans contrat déployé)

```bash
npm test
```

Fait tourner la logique métier (`ChannelBackend`) contre `MockChain`, un test
double en mémoire qui reproduit fidèlement les règles des contrats (délégation
cas A/B/C, anti double-vote, pause pendant un scrutin, échéance, multi-options…).
Aucun réseau, aucune clé, aucun ETH nécessaire.

## Le mapping commande → contrat

| Commande | Appel de contrat | Qui signe |
|---|---|---|
| `/wallet` | — (provisionne/affiche le wallet custody) | — |
| `/create` | `ChannelFactory.createChannel()` | l'utilisateur (devient owner) |
| `/grant @user` | `AccessToken.transfer()` + sponsor de gas | l'owner |
| `/transfer` | `AccessToken.transfer()` vers un membre ou une adresse | l'utilisateur |
| `/init` | `IdentityNFT.mint()` (après remboursement du `MINT_FEE`) | le **verifier** |
| `/status` | lectures (poids, sièges, carte, délégations…) | — |
| `/delegate @user` | `Governance.delegate()` (définitif) | l'utilisateur |
| `/propose` | `Governance.createProposal()` | l'owner |
| bouton / `/vote` | `Governance.vote()` | l'utilisateur |
| `/result` | lectures (`getOptions`, `getTotalOfVotesForOptions`, `winningOption`) | — |
| `/close` (auto ou manuel) | `Governance.close()` (permissionless) | n'importe qui |
| `/quit` | `AccessToken.transfer()` vers l'owner | l'utilisateur |

## Sécurité du store custody

- Les clés privées sont **chiffrées au repos** (AES-256-GCM, clé dérivée de
  `STORE_SECRET` via scrypt) dans `data/data.json`.
- `data/` est gitignoré — ne jamais committer ce dossier.
- `STORE_SECRET` doit rester stable : le perdre rend les wallets indéchiffrables.

## CI

Le workflow GitHub Actions (`.github/workflows/test.yml`) exécute `npm ci` +
`tsc --noEmit` + `npm test` en parallèle des tests Foundry du contrat.
