# backend — comment les contrats sont utilisés (ethers)

Backend d'exemple en **TypeScript + [ethers](https://docs.ethers.org/) v6**. Son
but est pédagogique : montrer **comment on appelle les smart contracts** depuis un
serveur / bot Telegram. Ce n'est pas du code de production.

> Vue d'ensemble du projet → [`../README.md`](../README.md)
> Les contrats → [`../smart_contract/`](../smart_contract/)

---

## Architecture

```
Telegram  ──►  src/bot.ts  ──►  src/channelService.ts  ──►  contrats (ethers)
              (commandes)      (1 méthode = 1 commande)     AccessToken / IdentityNFT
                                                            Governance / ChannelFactory
```

| Fichier | Rôle |
|---|---|
| [`src/channelService.ts`](src/channelService.ts) | **Le fichier à lire.** Chaque commande = un appel de contrat (qui signe, quelle fonction). |
| [`src/store.ts`](src/store.ts) | Persistance **SQLite** (3 tables : `wallets`, `usernames`, `channels`). |
| [`src/abis.ts`](src/abis.ts) | Les signatures des fonctions appelées (miroir de [`METHODES.md`](../smart_contract/METHODES.md)). |
| [`src/bot.ts`](src/bot.ts) | Le câblage Telegram (optionnel, nécessite un token de bot). |
| [`demo.ts`](demo.ts) | Un scénario complet **exécutable**, sans Telegram. |

## Modèle multi-groupes

- La **factory est déployée une seule fois** (adresse dans `.env : FACTORY`).
- **Chaque groupe Telegram = un channel** créé via `/create` → `factory.createChannel`.
  Un groupe = un `chatId` = un trio (siège + carte + gouvernance) indépendant.
- Toutes les commandes prennent le `chatId` du groupe : le même bot sert N groupes.
- Le store persiste les wallets, le mapping `@username → userId`, et un cache des
  channels — donc **les wallets survivent à un redémarrage** du bot.

---

## Voir les contrats en action (recommandé)

```bash
# Terminal 1 : chaîne locale
anvil

# Terminal 2 : compiler les contrats puis lancer la démo
cd smart_contract && forge build       # génère smart_contract/out/
cd ../backend && npm install
npm run demo
```

La démo déroule tout le cycle en affichant l'état on-chain à chaque étape :

```
/create → /grant → /init → /delegate → /propose (token en pause) → /vote → /close (dégel)
```

Aucun token Telegram requis : la démo utilise anvil et des wallets générés à la volée.

---

## Le mapping commande → contrat

Chaque commande du bot correspond à une méthode de `ChannelService` :

| Commande | Appel de contrat | Qui signe |
|---|---|---|
| `/start` | — (provisionne le wallet custody) | — |
| `/create` | `ChannelFactory.createChannel()` | l'utilisateur (devient owner) |
| `/grant @user` | `AccessToken.transfer()` | l'owner |
| `/init` | `IdentityNFT.mint()` | le **verifier** (après captcha) |
| `/status` | lectures (poids, sièges, carte…) | — |
| `/delegate @user` | `Governance.delegate()` | l'utilisateur |
| `/revoke` | `Governance.revoke()` | l'utilisateur |
| `/propose <durée> <texte>` | `Governance.createProposal()` | l'owner |
| `/vote <id> oui/non` | `Governance.vote()` | l'utilisateur |
| `/close` | `Governance.close()` | n'importe qui |
| `/quit` | `AccessToken.transfer(owner)` | l'utilisateur |
| `/channels` | — (liste les groupes connus) | — |

Les mentions `@user` de `/grant` et `/delegate` sont résolues via le store
(l'utilisateur doit avoir écrit dans le groupe au moins une fois, ou fait `/start`).

---

## Notions "custody" modélisées

- Chaque utilisateur Telegram a un **wallet provisionné côté serveur** (`walletFor`),
  persisté en SQLite pour survivre aux redémarrages.
- Le **verifier** est un wallet privilégié : lui seul signe `IdentityNFT.mint(...)` (`/init`).
- L'**owner** est celui qui a lancé `/create` ; le contrat impose lui-même les droits owner-only.

> ⚠️ **Sécurité** : le store SQLite contient les **clés privées en clair**. OK pour
> un hackathon sur testnet, PAS pour de la prod. Le fichier `.db` est gitignoré.
> En prod : chiffrement au repos / KMS, ou passage en non-custodial.

---

## Le bot Telegram (optionnel)

```bash
cp .env.example .env    # renseigner BOT_TOKEN, FACTORY, VERIFIER_KEY, FUNDER_KEY
npm run bot
```

`/propose` accepte une durée : `30m`, `12h`, `3d` ou un nombre de secondes
(défaut 24 h, plafond 7 jours côté contrat).

---

## Note technique : nonce sur chaîne locale

Le provider est créé avec `{ cacheTimeout: -1 }`. Sans ça, le cache interne
d'ethers v6 (250 ms) renvoie un nonce `pending` périmé lors d'envois rapprochés
sur une chaîne rapide (anvil), ce qui casse les transactions en série. Bon à
savoir pour tout dev ethers + anvil/hardhat.
