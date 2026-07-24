# Référence des méthodes appelables

Vue d'ensemble des contrats et de leurs fonctions publiques (à quoi elles servent,
et qui a le droit de les appeler). Le code des méthodes n'est **pas** repris ici.

Ordre de lecture conseillé : `IERC5192` → `AccessToken` → `IdentityNFT` → `Governance` → `ChannelFactory`.

```
IERC5192 ────┐
             ▼
AccessToken ─┬─► IdentityNFT ─┐
             │                ▼
             └──────────────► Governance
                                  ▲
             ChannelFactory ──────┘  (déploie et câble les 3)
```

---

## 1. `IERC5192` — interface soulbound (ERC-5192)

Interface standard signalant qu'un NFT est incessible. Ne contient aucune logique.

| Méthode | Rôle |
|---|---|
| `locked(tokenId) → bool` | Indique si le token est verrouillé (chez nous : toujours `true`). |

*Événements du standard : `Locked(tokenId)`, `Unlocked(tokenId)` (ce dernier jamais émis).*

---

## 2. `AccessToken` — le « siège » (ERC-20 pausable)

Le droit d'accès / d'éligibilité. Supply figée au déploiement, jamais re-mintée.

### Méthodes propres

| Méthode | Rôle | Qui peut l'appeler |
|---|---|---|
| `setGovernance(g)` | Câble l'adresse du contrat Governance. Une seule fois. | La **factory** uniquement |
| `pause()` | Gèle tous les transferts (pendant un scrutin). | Le contrat **Governance** |
| `unpause()` | Dégèle les transferts (fin du scrutin). | Le contrat **Governance** |
| `decimals() → uint8` | Renvoie `0` : un siège est indivisible. | Tout le monde (lecture) |

### Getters publics (variables d'état)

| Getter | Rôle |
|---|---|
| `owner() → address` | L'humain propriétaire du channel (a reçu toute la supply). |
| `governance() → address` | Le contrat de vote câblé (0 tant que non configuré). |

### Hérité du standard ERC-20 (aussi appelable)

`name()`, `symbol()`, `totalSupply()`, `balanceOf(addr)`, `transfer(to, montant)`,
`approve(spender, montant)`, `allowance(owner, spender)`, `transferFrom(from, to, montant)`,
`paused() → bool`.

---

## 3. `IdentityNFT` — la « carte » (ERC-721 soulbound)

L'identité du votant : un NFT incessible, une seule carte par adresse.

### Méthodes propres

| Méthode | Rôle | Qui peut l'appeler |
|---|---|---|
| `mint(a) → uint256` | Crée la carte de `a` (après captcha). Exige qu'`a` ait un siège et pas déjà de carte. | Le **verifier** (backend) uniquement |
| `hasCard(a) → bool` | Indique si `a` possède une carte. | Tout le monde (lecture) |
| `locked(tokenId) → bool` | ERC-5192 : renvoie toujours `true` (carte verrouillée). | Tout le monde (lecture) |
| `supportsInterface(id) → bool` | Déclare le support ERC-721 + ERC-5192. | Tout le monde (lecture) |

### Getters publics (variables d'état)

| Getter | Rôle |
|---|---|
| `accessToken() → address` | Le token de siège associé. |
| `verifier() → address` | Le backend autorisé à minter. |
| `cardOf(a) → uint256` | Id de la carte de `a` (`0` = aucune carte). |

### Hérité du standard ERC-721 (appelable, mais transferts bloqués car soulbound)

`name()`, `symbol()`, `balanceOf(addr)`, `ownerOf(tokenId)`, `approve(...)`, `getApproved(...)`,
`setApprovalForAll(...)`, `isApprovedForAll(...)`, `transferFrom(...)`, `safeTransferFrom(...)`.
→ Tout appel de transfert **revert** (`Soulbound`).

---

## 4. `Governance` — le « vote »

Toute la logique métier : éligibilité, délégations, scrutin, dépouillement.

### Éligibilité & poids (lecture)

| Méthode | Rôle |
|---|---|
| `eligible(a) → bool` | `a` est éligible s'il a une carte **et** au moins un siège. |
| `weight(a) → uint256` | Poids de vote de `a` : `0` si non éligible ou s'il a délégué, sinon `1 + délégations reçues`. |
| `proposalCount() → uint256` | Nombre total de propositions créées. |

### Délégation

| Méthode | Rôle | Qui peut l'appeler |
|---|---|---|
| `delegate(to) → ` | Délègue sa voix à `to`. Interdit si on a déjà voté, déjà délégué, ou si `to` a déjà délégué. Si `to` a déjà voté, la voix lui est ajoutée rétroactivement. | Tout électeur éligible |
| `revoke()` | Annule sa délégation. Retire rétroactivement la voix si le délégué avait déjà voté. | Celui qui a délégué |

### Scrutin

| Méthode | Rôle | Qui peut l'appeler |
|---|---|---|
| `createProposal(texte, durée) → uint256` | Crée une proposition, ouvre le scrutin et met le token en pause. Un seul scrutin à la fois, durée ≤ 7 jours. | L'**owner** du siège uniquement |
| `vote(id, support)` | Vote `pour` (`true`) ou `contre` (`false`) sur la proposition ouverte. Un seul vote par carte. | Tout électeur éligible |
| `close()` | Clôture le scrutin une fois l'échéance passée et dégèle le token. | **N'importe qui** (permissionless) |

### Getters publics (variables d'état)

| Getter | Rôle |
|---|---|
| `accessToken() → address` | Le token de siège. |
| `card() → address` | La carte d'identité. |
| `MAX_DURATION() → uint64` | Durée max d'un scrutin (7 jours). |
| `proposals(i) → (…)` | Détail d'une proposition (texte, ouverture, clôture, pour, contre). |
| `openProposal() → uint256` | Scrutin en cours : `0` = aucun, sinon `id + 1`. |
| `delegation(a) → address` | À qui `a` a délégué (`0` = personne). |
| `received(a) → uint256` | Nombre de délégations reçues par `a`. |
| `hasVoted(propId, carteId) → bool` | Cette carte a-t-elle voté sur cette proposition. |
| `voteChoice(propId, carteId) → bool` | Dans quel sens cette carte a voté (si elle a voté). |

---

## 5. `ChannelFactory` — l'usine

Déploie et câble un channel complet (siège + carte + gouvernance) en une transaction.

### Méthodes propres

| Méthode | Rôle | Qui peut l'appeler |
|---|---|---|
| `createChannel(nom, symbole, supply, chatId) → uint256` | Déploie les 3 contrats, les câble, enregistre le channel. L'appelant devient l'`owner`. | N'importe qui (un par `chatId`) |
| `byChatId(chatId) → Channel` | Retrouve les adresses d'un channel via son id de groupe Telegram. | Tout le monde (lecture) |
| `channelCount() → uint256` | Nombre total de channels créés. | Tout le monde (lecture) |

### Getters publics (variables d'état)

| Getter | Rôle |
|---|---|
| `verifier() → address` | Le backend commun à tous les channels. |
| `channels(i) → (…)` | Détail d'un channel par index (siège, carte, gouvernance, owner, chatId). |
