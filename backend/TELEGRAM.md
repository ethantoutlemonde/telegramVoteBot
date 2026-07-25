# Bot Telegram — fonctions nécessaires & mapping route → smart contract

Doc de référence pour le backend du bot. Deux parties :

1. **Ce dont on a besoin dans l'API Telegram Bot** (côté telegraf).
2. **Quelle commande appelle quelle fonction de quel contrat** (côté ethers).

> ⚠️ Le code actuel (`src/abis.ts`, `src/channelService.ts`, `src/bot.ts`) est encore
> écrit contre l'**ancienne** API des contrats. Les tableaux ci-dessous décrivent la
> **cible** (contrats actuels). Le décalage à corriger est listé en fin de doc (§5).

---

## 0. Rappel d'architecture

Le backend n'est pas un serveur : c'est un **client** qui interroge Telegram en
long polling (`bot.launch()`), et un **client** du nœud RPC (via ethers).

```
User  ──►  Serveurs Telegram  ──►  bot.ts (commandes/boutons)  ──►  channelService.ts  ──►  contrats
                                    (telegraf)                      (1 route = 1 appel)     (ethers)
```

Deux règles transverses :
- **Qui signe ?** Chaque route choisit le signer : l'**utilisateur** (custody wallet),
  l'**owner** du channel, ou le **verifier** (backend).
- **Quel channel ?** `ctx.chat.id` (le `chatId` du groupe) → `factory.byChatId()` →
  les 3 adresses (siège + carte + gouvernance).

---

## 1. Fonctions de l'API Telegram Bot dont on a besoin

| Besoin | API telegraf / Telegram | Sert à |
|---|---|---|
| Commandes slash | `bot.command("vote", …)` | Router `/create`, `/vote`, `/propose`… |
| Menu de commandes | `bot.telegram.setMyCommands([...])` | Afficher la liste des commandes dans l'UI Telegram |
| Contexte du message | `ctx.chat.id`, `ctx.from.id`, `ctx.from.username` | `chatId` = le channel, `from.id` = l'électeur (fiable, signé par Telegram) |
| Mentions d'utilisateur | entités `text_mention` + `@username` | Cibler `/grant @bob`, `/delegate @alice` |
| Middleware username→id | `bot.use(...)` + store | Mémoriser `@username → userId` pour résoudre les mentions plus tard |
| **Claviers inline** | `reply_markup: { inline_keyboard: [[…]] }` | Boutons de vote (1 bouton = 1 option) |
| **Callback queries** | `bot.on("callback_query", …)` + `ctx.answerCbQuery()` | Recevoir le clic sur un bouton de vote |
| Édition de message | `ctx.editMessageText(...)` / `editMessageReplyMarkup` | Rafraîchir le dépouillement en direct sous la proposition |
| Réponses | `ctx.reply(...)` | Confirmations / erreurs |
| Gestion d'erreurs | `bot.catch(...)` | Traduire les `revert` (ex. token en pause) en message clair |
| Démarrage / arrêt | `bot.launch()`, `bot.stop()` | Long polling + arrêt propre (SIGINT/SIGTERM) |

> Pas de webhook, pas de port ouvert, rien à exposer : uniquement des connexions **sortantes**.

---

## 2. Mapping commande → smart contract

Légende signer : 👤 = utilisateur appelant · 👑 = owner du channel · 🔐 = verifier (backend) · 🌐 = n'importe qui.

| Commande | Args | Signer | Contrat.fonction (actuel) | Type |
|---|---|---|---|---|
| `/start` | — | — | *(aucun)* — provisionne le custody wallet côté backend | — |
| `/create` | `<nom> <symbole> <supply>` | 👤 → devient 👑 | `ChannelFactory.createChannel(name, symbol, supply, chatId)` | write |
| `/grant` | `@user` | 👑 | `AccessToken.transfer(dest, 1)` | write |
| `/init` | — | 🔐 | `IdentityNFT.mint(user)` | write |
| `/status` | — | 🌐 (lecture) | voir bloc lectures ci-dessous | read |
| `/delegate` | `@user` | 👤 | `Governance.delegate(dest)` | write |
| `/propose` | `<durée> <question> [; opt1 ; opt2 …]` | 👑 | `Governance.createProposal(text, options[], duration)` | write |
| **(bouton)** vote | `callback_data = vote:<id>:<option>` | 👤 | `Governance.vote(id, option)` | write |
| `/vote` | `<id> <option>` *(fallback texte)* | 👤 | `Governance.vote(id, option)` | write |
| `/result` | `<id>` | 🌐 (lecture) | `Governance.getOptions(id)` + `getTotalOfVotesForOptions(id)` + `winningOption(id)` | read |
| `/close` | — | 🌐 | `Governance.close()` | write |
| `/quit` | — | 👤 | `AccessToken.transfer(owner, solde)` | write |
| `/channels` | — | — | *(store local, debug)* | — |

### Détail des lectures de `/status`

| Info | Appel |
|---|---|
| A une carte ? | `IdentityNFT.hasIdentityNFT(me)` |
| Sièges détenus | `AccessToken.balanceOf(me)` |
| Éligible ? | `Governance.eligible(me)` |
| Poids de vote | `Governance.weight(me)` |
| Délégations reçues | `Governance.received(me)` |
| A délégué à… | `Governance.delegation(me)` (`address(0)` = personne) |
| Id de sa carte | `IdentityNFT.addressOfTheUserToIdOfTheNFT(me)` |

---

## 3. Le vote à boutons (flux complet)

C'est le cœur du « front » : la proposition s'affiche avec **un bouton par option**.

**a) À l'ouverture** (`/propose`) — on lit les options on-chain et on poste le clavier :

```ts
const options = await gov.getOptions(id);            // ["Pour","Contre",...]
const keyboard = options.map((label, i) => ([        // 1 ligne = 1 bouton
  { text: label, callback_data: `vote:${id}:${i}` }
]));
await ctx.reply(`📊 ${question}`, { reply_markup: { inline_keyboard: keyboard } });
```

**b) Au clic** (`callback_query`) — on résout le votant, on signe `vote()`, on rafraîchit :

```ts
bot.on("callback_query", async (ctx) => {
  const [, id, option] = ctx.callbackQuery.data.split(":");
  await ctx.answerCbQuery("⏳ Vote en cours…");       // répondre < 15 s
  try {
    await backend.vote(String(ctx.from.id), BigInt(ctx.chat.id), BigInt(id), Number(option));
    await refreshTally(ctx, id);                       // editMessageText avec le décompte
  } catch (e) {
    await ctx.answerCbQuery(mapError(e));              // AlreadyVoted, NotEligible…
  }
});
```

**c) Le décompte en direct** — `getTotalOfVotesForOptions(id)` + `getOptions(id)`, puis `editMessageText`.

> `callback_data` ≤ 64 octets → `vote:<id>:<option>` suffit (l'adresse du channel se
> retrouve via `chatId`, pas besoin de la mettre dedans).

---

## 4. Commandes à déclarer dans @BotFather (`setMyCommands`)

```
start     - Créer / récupérer mon wallet
create    - Créer le channel de ce groupe (owner)
grant     - Donner 1 siège à @user (owner)
init      - Émettre ma carte d'identité
status    - Mon état (carte, sièges, poids)
delegate  - Déléguer ma voix à @user
propose   - Ouvrir un vote (owner)
vote      - Voter sur une proposition
result    - Voir le résultat d'une proposition
close     - Clôturer le vote (fin d'échéance)
quit      - Rendre mes sièges
```

---

## 5. ⚠️ Décalage backend actuel → contrats (à corriger)

Le code appelle encore l'ancienne API. À mettre à jour dans `abis.ts`, `channelService.ts`, `bot.ts` :

| Endroit | Ancien (dans le code) | Actuel (contrat) |
|---|---|---|
| Factory (struct `byChatId`) | champ `card` | champ **`identityNFT`** |
| Factory getter | `verifier()` | **`backendAddress()`** |
| AccessToken | `owner()` | **`ownerOfTheChannel()`** |
| AccessToken | `governance()` | **`governanceOfTheChannel()`** |
| IdentityNFT | `hasCard(a)` | **`hasIdentityNFT(a)`** |
| IdentityNFT | `cardOf(a)` | **`addressOfTheUserToIdOfTheNFT(a)`** |
| Governance | `revoke()` | **supprimé** → retirer la commande `/revoke` |
| Governance | `createProposal(text, duration)` | **`createProposal(text, string[] options, duration)`** |
| Governance | `vote(id, bool support)` | **`vote(id, uint256 option)`** |
| Governance | `proposals(id)` → `.forVotes/.againstVotes` | arrays **non exposés** par le getter auto → utiliser **`getOptions(id)`** + **`getTotalOfVotesForOptions(id)`** + **`winningOption(id)`** |
| `channelService.tally()` | `p.forVotes / p.againstVotes` | `getTotalOfVotesForOptions(id)` (tableau) |

**Conséquences côté commandes :**
- `/propose` doit accepter des **options** (ou défaut `["Pour","Contre"]` pour rester binaire).
- `/vote` prend un **index d'option** (plus `oui/non`) → idéalement remplacé par les **boutons inline** (§3).
- `/revoke` **disparaît** (délégation définitive).
- Nouvelle commande `/result <id>` pour lire `winningOption` + le décompte.
