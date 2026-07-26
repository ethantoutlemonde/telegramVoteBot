# Smart contracts — gouvernance de channel

Contrats Solidity (Foundry) pour une **gouvernance à choix multiples par channel** :
un token de siège (ERC-20), une carte d'identité soulbound (ERC-721), un contrat
de vote, et une factory qui déploie et câble les trois pour chaque channel.

> Vue d'ensemble du projet → [`../README.md`](../README.md)
> Backend qui les appelle → [`../backend/`](../backend/)

---

## Déploiement actuel (Ethereum Sepolia)

| | |
|---|---|
| Réseau | Sepolia (chain id `11155111`) |
| `ChannelFactory` | [`0x6301F91Da91354F84034Ec6135354Fe815238897`](https://sepolia.etherscan.io/address/0x6301f91da91354f84034ec6135354fe815238897#code) — **vérifié** |

Chaque appel à `createChannel(...)` déploie un nouveau trio de contrats
(`AccessToken` + `IdentityNFT` + `Governance`) pour un channel donné.

## Architecture

```
IERC5192 (interface soulbound)
    ▲
    │
AccessToken ──┬──► IdentityNFT ──┐
 (siège,      │                  ▼
  ERC-20      └────────────► Governance
  pausable)                  (vote multi-options,
                               délégation, dépouillement)

ChannelFactory ──► déploie et câble les 3 contrats ci-dessus, par channel
```

| Contrat | Rôle |
|---|---|
| [`src/AccessToken.sol`](src/AccessToken.sol) | Le "siège" — ERC-20 indivisible (`decimals() == 0`), pausable pendant un scrutin. |
| [`src/IdentityNFT.sol`](src/IdentityNFT.sol) | La "carte" — ERC-721 **soulbound** (ERC-5192), une seule par adresse, mintée par le `verifier`. |
| [`src/Governance.sol`](src/Governance.sol) | Le vote : éligibilité, délégation, propositions à choix multiples, dépouillement. |
| [`src/ChannelFactory.sol`](src/ChannelFactory.sol) | Déploie et câble les 3 contrats d'un channel, indexé par un `chatId` Telegram. |
| [`src/IERC5192.sol`](src/IERC5192.sol) | Interface standard "soulbound token" (aucune logique). |

## Règles clés de `Governance`

- **Éligibilité** = avoir une carte **et** au moins 1 siège.
- **Poids de vote** = `1 + délégations reçues` (un siège = une voix, pas de vote au capital).
- **Un seul scrutin ouvert à la fois** par channel ; le token est **mis en pause**
  pendant toute sa durée (le corps électoral est figé).
- **Propositions à choix multiples** (≥ 2 options, ex. `["Rouge", "Bleu", "Vert"]`) ;
  un vote oui/non est simplement `["Pour", "Contre"]`.
- **Délégation définitive** : une fois délégué, impossible de révoquer. Si le
  délégué a déjà voté au moment de la délégation, la voix est ajoutée
  rétroactivement à son choix (cas B) ; si le délégant a déjà voté lui-même, la
  délégation est refusée (cas C).
- **Anti double-vote** indexé sur la **carte** (pas l'adresse) : transférer son
  siège à un autre wallet ne permet pas de revoter.
- **Clôture permissionless** (`close()`), pour ne jamais bloquer un channel si
  l'owner disparaît.

## Référence rapide des méthodes

| Contrat | Méthodes clés | Qui peut appeler |
|---|---|---|
| `AccessToken` | `balanceOf`, `transfer`, `pause()`/`unpause()` *(Governance only)*, `ownerOfTheChannel()`, `governanceOfTheChannel()` | ERC-20 standard + restrictions ci-dessus |
| `IdentityNFT` | `mint(to)` *(backend/verifier only)*, `hasIdentityNFT(a)`, `addressOfTheUserToIdOfTheNFT(a)` | mint réservé au verifier ; le reste en lecture libre |
| `Governance` | `eligible(a)`, `weight(a)`, `delegate(to)`, `createProposal(text, options[], durée)` *(owner only)*, `vote(id, option)`, `close()` *(permissionless)*, `getOptions(id)`, `getTotalOfVotesForOptions(id)`, `winningOption(id)` | voir description ci-dessus par méthode |
| `ChannelFactory` | `createChannel(nom, symbole, supply, chatId)`, `byChatId(chatId)`, `channelCount()` | `createChannel` ouvert à tous (1 par `chatId`) ; lectures libres |

## Développer

```bash
forge install          # dépendances (forge-std, openzeppelin-contracts)
forge build --sizes
forge test -vvv
forge fmt               # formatage (vérifié en CI via `forge fmt --check`)
```

## Déployer

```bash
cp .env.example .env    # RPC_URL, PRIVATE_KEY (déployeur), VERIFIER, ETHERSCAN_KEY
forge script script/Deploy.s.sol --rpc-url "$RPC_URL" --broadcast --verify
```

`VERIFIER` doit être l'**adresse** (pas la clé) du wallet qui mintera les cartes
— sa clé privée correspondante ira dans `backend/.env` (`VERIFIER_KEY`).

## Tests

```
test/AccessToken.t.sol         — pause, transferts, decimals
test/IdentityNFT.t.sol         — mint, soulbound, unicité de la carte
test/Governance.t.sol          — éligibilité, poids, scrutin, dépouillement
test/GovernanceDelegation.t.sol — délégation (chaîne interdite, double réception…)
test/DelegationTiming.t.sol    — cas A/B/C (timing délégation vs vote)
test/ChannelFactory.t.sol      — déploiement, câblage, byChatId
test/helpers/ChannelFixture.sol — fixture commune (owner + membres + channel prêt)
```

## CI

`.github/workflows/test.yml` exécute `forge fmt --check`, `forge build --sizes`
et `forge test -vvv` à chaque push/PR (job `Foundry project`), en parallèle des
tests du backend.
