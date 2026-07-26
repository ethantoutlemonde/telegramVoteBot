# Telegram Vote Bot

Un bot Telegram qui transforme n'importe quel groupe en **espace de gouvernance
on-chain** : sièges (droit de vote), carte d'identité, délégation et scrutins à
choix multiples, le tout piloté depuis Telegram — sans qu'aucun membre n'ait à
installer un wallet.

```
Owner : /create Seat SEAT 100
   → un nouveau groupe Telegram est créé, avec son propre channel on-chain
   → il invite ses membres, leur attribue des sièges (/grant)
   → chaque membre obtient sa carte (/init) et peut voter
   → /propose ouvre un scrutin à boutons, qui se clôture tout seul à l'échéance
```

## Les deux sous-projets

| | |
|---|---|
| [`smart_contract/`](smart_contract/) | Contrats Solidity (Foundry) : `AccessToken`, `IdentityNFT`, `Governance`, `ChannelFactory`. Déployés sur Sepolia. |
| [`backend/`](backend/) | Bot Telegram (TypeScript + ethers). Modèle custodial : gère les wallets, signe les transactions, anime la conversation. |

## Architecture générale

```
Utilisateur Telegram
       │  (messages, clics de boutons)
       ▼
serveurs Telegram  ◄──── polling ────  backend/src/bot.ts
                                            │
                                            ▼
                                 backend/src/channelService.ts
                                            │
                                            ▼
                                  backend/src/onchainChain.ts (ethers)
                                            │
                                            ▼
                        smart_contract/  ChannelFactory ─► AccessToken
                                                         ─► IdentityNFT
                                                         ─► Governance
                                            │
                                            ▼
                                    Ethereum Sepolia
```

Chaque **groupe Telegram = un channel** : son propre trio de contrats
(siège + carte + gouvernance), déployé une fois via la factory. Un seul bot sert
un nombre illimité de channels.

## Modèle custodial

Les utilisateurs ne détiennent pas de wallet externe. Le backend provisionne une
adresse par utilisateur Telegram (clé **chiffrée** au repos), et signe les
transactions en leur nom :

- **`/wallet`** provisionne un wallet **vide** — personne ne peut le vider en spammant la commande.
- **`/grant`** (owner) attribue un siège **et** avance le gas nécessaire au nouveau membre.
- **Miner une carte** (`/init`) prélève une petite fee sur le wallet du membre, qui
  rembourse le **verifier** — le backend n'avance jamais de gas net.
- Le **verifier** est le seul wallet autorisé à minter des cartes (`IdentityNFT.mint`).

Détails : [`backend/README.md`](backend/README.md#modèle-custodial--self-funding).

## Démarrage rapide

```bash
# 1. Contrats (déjà déployés sur Sepolia, mais pour re-déployer / tester) :
cd smart_contract
forge install && forge test

# 2. Backend / bot :
cd ../backend
npm install
cp .env.example .env    # renseigner BOT_TOKEN, RPC_URLS, FACTORY, VERIFIER_KEY…
npm test                 # logique métier, sans réseau ni contrat déployé
npm run bot               # lance le bot Telegram
```

## Documentation

| Doc | Contenu |
|---|---|
| [`smart_contract/README.md`](smart_contract/README.md) | Contrats, règles de gouvernance, référence des méthodes, déploiement, tests. |
| [`backend/README.md`](backend/README.md) | Architecture du bot, modèle custodial, setup userbot, mapping commande → contrat. |

## CI

`.github/workflows/test.yml` fait tourner en parallèle :
- **Foundry** (`forge fmt --check`, `forge build`, `forge test`) sur `smart_contract/`,
- **Backend** (`npm ci`, `tsc --noEmit`, `npm test`) sur `backend/`.
