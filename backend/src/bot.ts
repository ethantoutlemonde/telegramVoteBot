/**
 * Bot Telegram — MOCK (aucun contrat déployé, tout est simulé en mémoire).
 *
 * Seule variable d'env requise : BOT_TOKEN (le reste sera utile quand on branchera
 * les vrais contrats). Lancement : `BOT_TOKEN=xxx npm run bot`.
 *
 * 1 commande = 1 méthode de ChannelBackend = (demain) 1 appel de contrat.
 * Le vote se fait via des BOUTONS inline (1 bouton = 1 option).
 */
import "dotenv/config";
import { Telegraf, Context, Markup } from "telegraf";
import { formatEther, parseEther } from "ethers";
import { ChannelBackend } from "./channelService.js";
import { createUserbot } from "./userbot.js";
import { ChainError } from "./types.js";

const { BOT_TOKEN, BOT_USERNAME } = process.env;
if (!BOT_TOKEN) throw new Error("Renseigne BOT_TOKEN dans .env (token @BotFather)");

const backend = new ChannelBackend();
const bot = new Telegraf(BOT_TOKEN);
// userbot = null si non configuré (mode auto-bind). Voir USERBOT.md.
const userbot = createUserbot();

const chatId = (ctx: Context) => BigInt(ctx.chat!.id);
const userId = (ctx: Context) => String(ctx.from!.id);

// Traduit les erreurs "métier" (mêmes codes que les custom errors Solidity) en FR.
const ERRORS: Record<string, string> = {
  ChannelUnknown: "Aucun channel ici. Fais /create d'abord.",
  ChannelAlreadyExists: "Un channel existe déjà pour ce groupe.",
  NotOwner: "Réservé à l'owner du channel.",
  NotEligible: "Non éligible (il faut une carte ET un siège).",
  VoteInProgress: "Un scrutin est déjà en cours.",
  VoteNotOpen: "Aucun scrutin ouvert.",
  NoVoteInProgress: "Aucun scrutin à clôturer.",
  WrongProposal: "Ce n'est pas le scrutin en cours.",
  NotYetClosed: "L'échéance n'est pas encore passée.",
  DurationTooLong: "Durée max : 7 jours.",
  TooFewOptions: "Il faut au moins 2 options.",
  InvalidOption: "Option invalide.",
  AlreadyVoted: "Tu as déjà voté sur ce scrutin.",
  VoteWeightZero: "Ton poids de vote est nul (carte + siège requis).",
  AlreadyDelegated: "Tu as déjà délégué ta voix.",
  ReceivesDelegations: "Tu reçois des délégations : tu ne peux pas déléguer.",
  ChainForbidden: "Impossible de déléguer à quelqu'un qui a déjà délégué.",
  AlreadyVotedThisBallot: "Tu as déjà voté sur ce scrutin : délégation impossible.",
  TokenPaused: "Transferts gelés pendant un scrutin.",
  EnforcedPause: "Transferts gelés pendant un scrutin.",
  InsufficientBalance: "Pas assez de sièges.",
  ERC20InsufficientBalance: "Pas assez de sièges.",
  NoAccessToken: "Il faut un siège avant de recevoir une carte.",
  NoAccessTokenFoundOnTheHolder: "Il faut un siège avant de recevoir une carte.",
  HolderAlreadyHasIdentityNFT: "Tu as déjà une carte.",
  UnhautorizedToMintTheNFT: "Mint réservé au backend.",
  Soulbound: "Carte incessible (soulbound).",
  UnknownWallet: "Wallet introuvable — fais /wallet.",
  TxFailed: "Transaction échouée on-chain.",
  // NB: "FeedWallet" n'est PAS mappé ici : on laisse passer son message (qui contient l'adresse).
};
const explain = (e: unknown) => (e instanceof ChainError && ERRORS[e.code]) || (e as Error).message;

// Résout la cible d'une commande (@mention) en userId Telegram.
function resolveTargetUserId(ctx: Context, token?: string): string {
  const msg: any = ctx.message;
  const entities = msg?.entities ?? [];
  const textMention = entities.find((e: any) => e.type === "text_mention");
  if (textMention?.user) return String(textMention.user.id);
  const mention = entities.find((e: any) => e.type === "mention");
  if (mention && typeof msg?.text === "string") {
    const username = msg.text.slice(mention.offset, mention.offset + mention.length);
    const id = backend.userIdByUsername(username);
    if (id) return id;
  }
  if (token?.startsWith("@")) {
    const id = backend.userIdByUsername(token);
    if (id) return id;
    throw new Error(`${token} inconnu : il doit d'abord écrire dans le groupe ou faire /wallet.`);
  }
  throw new Error("Précise un @utilisateur.");
}

// Mémorise @username -> userId de chaque message (pour résoudre les mentions).
bot.use(async (ctx, next) => {
  if (ctx.from?.username) backend.recordUsername(ctx.from.username, String(ctx.from.id));
  return next();
});

const UNKNOWN_COMMAND_REPLY = "😑 <b>Commande inconnue</b>\n\n📋 Listes des commandes disponibles ❔ /help";
const PRIVATE_COMMANDS = new Set(["help", "wallet", "create", "channels", "cancel", "id"]);
const GROUP_COMMANDS = new Set([
  "help",
  "wallet",
  "create",
  "channels",
  "cancel",
  "id",
  "grant",
  "init",
  "status",
  "delegate",
  "propose",
  "vote",
  "result",
  "close",
  "quit",
  "transfer",
]);

// Slash-commands : inconnue ou pas disponible dans le bon salon => même retour.
bot.use(async (ctx, next) => {
  const text = (ctx.message as any)?.text;
  if (typeof text === "string" && text.startsWith("/")) {
    const cmd = text.slice(1).split(/[@\s]/)[0].toLowerCase();
    const allowed = ctx.chat?.type === "private" ? PRIVATE_COMMANDS : GROUP_COMMANDS;
    if (!allowed.has(cmd)) {
      await ctx.reply(UNKNOWN_COMMAND_REPLY, html());
      return; // on n'exécute pas la commande
    }
  }
  return next();
});

const mentionOf = (u: { username?: string; first_name?: string; id: number }) =>
  u.username ? `@${u.username}` : u.first_name ?? String(u.id);

// AUTO-CRÉATION : quand le bot est ajouté à un groupe, on crée le channel on-chain
// et on rattache le chatId. Actif SEULEMENT sans userbot (sinon c'est /create qui
// crée le groupe ET le channel, et l'invitation du bot déclencherait un doublon).
bot.on("my_chat_member", async (ctx) => {
  if (userbot) return; // en mode userbot, /create gère la création
  const upd = ctx.myChatMember;
  const chat = upd.chat;
  if (chat.type !== "group" && chat.type !== "supergroup") return;

  const status = upd.new_chat_member.status;
  const joined = status === "member" || status === "administrator";
  if (!joined) return;

  const cid = BigInt(chat.id);
  if (await backend.hasChannel(cid)) return; // déjà rattaché

  const adder = upd.from;
  if (adder.username) backend.recordUsername(adder.username, String(adder.id));
  await backend.walletFor(String(adder.id));

  const title = (chat as any).title ?? "Channel";
  try {
    await backend.createChannel(String(adder.id), title, "SEAT", 100n, cid);
    await ctx.telegram.sendMessage(
      chat.id,
      `✅ <b>Espace de vote créé</b> pour « ${esc(title)} ».\n👑 Owner : ${esc(mentionOf(adder))} · 100 sièges.\n\n❔ /help pour les commandes.`,
      html()
    );
  } catch (e) {
    await ctx.telegram.sendMessage(chat.id, `⚠️ Création du channel impossible : ${explain(e)}`);
  }
});

// --- construction du message de vote (texte + boutons) -----------------------

// --- helpers de style (parse_mode: HTML partout) -----------------------------

/** Échappe le texte dynamique pour l'HTML Telegram (< > &). */
const esc = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Explorer on-chain (Etherscan Sepolia par défaut ; surchargeable via EXPLORER_URL). */
const EXPLORER = process.env.EXPLORER_URL || "https://sepolia.etherscan.io";
const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
/** Adresse -> lien cliquable vers l'explorer (s'ouvre dans le navigateur). */
const addrLink = (a: string) => `<a href="${EXPLORER}/address/${a}">${shortAddr(a)}</a>`;
/** chatId de supergroupe -> lien Telegram (ouvre le groupe pour ses membres). */
const chatLink = (chatId: string, label?: string) => `<a href="https://t.me/c/${chatId.replace(/^-100/, "")}">${esc(label ?? chatId)}</a>`;
const KEYCAPS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"];
const numEmoji = (i: number) => KEYCAPS[i] ?? `${i + 1}.`;
/** Petite barre de progression (▰▱). */
function bar(part: bigint, total: bigint, width = 10): string {
  const filled = total > 0n ? Number((part * BigInt(width)) / total) : 0;
  return "▰".repeat(filled) + "▱".repeat(width - filled);
}
/** Extra HTML + éventuel clavier inline. */
const html = (kb?: ReturnType<typeof voteKeyboard>) => ({ parse_mode: "HTML" as const, ...(kb ?? {}) });
const humanityBadge = (hasHumanity: boolean) => (hasHumanity ? "🪪 Humanity : ✅" : "🪪 Humanity : ❌");

function voteKeyboard(id: bigint, options: string[]) {
  const buttons = options.map((label, i) => Markup.button.callback(`${numEmoji(i)} ${label}`, `vote:${id}:${i}`));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2)); // 2 boutons par ligne
  return Markup.inlineKeyboard(rows);
}

type HumanityChallenge = {
  challengeId: number;
  chatId: bigint;
  messageId: number;
  correctIndex: number;
  expiresAt: number;
  text: string;
  options: string[];
};

const humanityPending = new Map<string, HumanityChallenge>();
let humanityChallengeSeq = 0;

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function buildHumanityChallenge(): Omit<HumanityChallenge, "challengeId" | "chatId" | "expiresAt" | "messageId"> {
  const variants = [
    () => {
      const correct = "🍎";
      const options = shuffle(["🍎", "🚗", "🐶", "⚽"]);
      return {
        text: `🤖 <b>Vérification anti-robot</b>\nClique sur la <b>pomme</b>`,
        options,
        correctIndex: options.indexOf(correct),
      };
    },
    () => {
      const correct = "🐱";
      const options = shuffle(["🐱", "🚲", "🍕", "⭐"]);
      return {
        text: `🤖 <b>Vérification anti-robot</b>\nClique sur le <b>chat</b>`,
        options,
        correctIndex: options.indexOf(correct),
      };
    },
    () => {
      const correct = "🚀";
      const options = shuffle(["🚀", "🌵", "🎧", "🍩"]);
      return {
        text: `🤖 <b>Vérification anti-robot</b>\nClique sur la <b>fusée</b>`,
        options,
        correctIndex: options.indexOf(correct),
      };
    },
  ];
  return variants[Math.floor(Math.random() * variants.length)]();
}

function humanityKeyboard(challengeId: number, options: string[]) {
  return Markup.inlineKeyboard([
    options.map((label, i) => Markup.button.callback(label, `humanity:${challengeId}:${i}`)),
  ]);
}

/** Formate une durée en secondes -> "2j 3h", "5m 30s"… */
function fmtDuration(sec: number): string {
  if (sec <= 0) return "0s";
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const parts = [d && `${d}j`, h && `${h}h`, m && `${m}m`, !d && !h && s && `${s}s`].filter(Boolean);
  return parts.slice(0, 2).join(" ") || "0s";
}

function tallyText(id: bigint, text: string, options: string[], tally: bigint[], deadline?: bigint) {
  const total = tally.reduce((a, b) => a + b, 0n);
  const lines = options
    .map((o, i) => {
      const v = tally[i];
      const pct = total > 0n ? Number((v * 100n) / total) : 0;
      return `${numEmoji(i)} <b>${esc(o)}</b>\n     <code>${bar(v, total)}</code>  ${v} · ${pct}%`;
    })
    .join("\n");
  let timeLine = "";
  if (deadline !== undefined) {
    const remaining = Number(deadline) - Math.floor(Date.now() / 1000);
    timeLine = remaining > 0 ? `⏳ <i>Clôture dans ${fmtDuration(remaining)}</i>\n` : `🏁 <i>Clôturé</i>\n`;
  }
  return `🗳️ <b>Proposition #${id}</b>\n<b>${esc(text)}</b>\n\n${lines}\n\n👥 Total : <b>${total}</b> voix\n${timeLine}📊 Résultat : /result ${id}`;
}

// --- commandes ---------------------------------------------------------------

// Channel factory
const HELP_FACTORY = `🏭 <b>Channel Factory</b>

👋 Bienvenue,

🔗 Ce programme permet de créer et gérer des <b>espaces de vote</b> on-chain, directement depuis <b>Telegram</b>.

➕ Pour cela tu devras te créer un <b>custody wallet</b> basé sur Ethereum et le provisionner <code>(~0.03 ETH)</code> pour payer les frais de création de channels.


📋 <u>Commandes disponibles:</u>

₿ /wallet — Créer un custody wallet ou afficher ton adresse et solde si wallet existant.
💬 /create — Créer un nouveau channel de vote.
🗳️ /channels — Lister les channels de votes crées avec ton adresse.
💡 /help — cette aide
`;

// (2) Groupe SANS channel = à configurer.
const HELP_SETUP = `🆕 <b>Groupe non configuré</b>

Ce groupe n'est pas encore un espace de vote.

👑 L'owner peut le créer : /create
   <i>ex : /create Seat SEAT 100</i>

❔ /help — cette aide`;

// (3) Groupe AVEC channel = commandes de vote.
const HELP_CHANNEL = `🗳️ <b>Salon de vote</b>

👋 Bienvenue,

🔗 Ce salon permet de créer et participer à des <b>votes</b> enregistrés on-chain, directement depuis <b>Telegram</b>.

➕ Pour cela tu devras te créer un wallet (/wallet), possèder un token d'accès sur ce wallet, et avoir une proof of humanity (/init)


📋 <u>Commandes disponibles:</u>

<b>🙋🏻‍♂️ Membres</b>
🆔 /id — infos du channel de discussion
₿ /wallet — Créer un custody wallet ou afficher ton adresse et solde si wallet existant.
🪪 /init — Valider ma proof of humanity
🟢 /status — l'état de mon compte (carte, sièges, poids, etc)
🗳️ Clique les <b>boutons</b> du scrutin, ou /vote
🤝 /delegate @user — déléguer ma voix <i>(définitif pour ce vote)</i>
📊 /result — voir le résultat d'un vote
↗️ /transfer — transférer des tokens d'accès à un autre membre ou adresse Ethereum (Irreversible !)
🚪 /quit — rendre tout mes tokens d'accès à l'owner (Irreversible !)
💡 /help — cette aide

<b>😎 Owner</b>
➕ /grant - donner 1 token d'accès a un membre ou une adresse Ethereum
🗳️ /propose — lancer un vote

<i>⏱️ Les votes se clôturent automatiquement à l'échéance.</i>`;

bot.command("help", async (ctx) => {
  let help: string;
  if (ctx.chat?.type === "private") help = HELP_FACTORY;
  else if (await backend.hasChannel(chatId(ctx))) help = HELP_CHANNEL;
  else help = HELP_SETUP;
  await ctx.reply(help, html());
});

bot.command("wallet", async (ctx) => {
  const addr = await backend.walletFor(userId(ctx));
  const bal = await backend.gasBalance(userId(ctx));
  const balStr = bal === 0n ? "vide" : `${formatEther(bal)} ETH`;
  const inGroup = ctx.chat?.type !== "private";

  let guidance = `💬 Pour <b>créer un espace</b> : finance cette adresse <i>(~0.03 ETH)</i>, puis <code>/create</code>.`;

  if (inGroup && (await backend.hasChannel(chatId(ctx)))) {
    const status = await backend.status(userId(ctx), chatId(ctx));
    const channel = await backend.channelFor(chatId(ctx));
    const isOwner = channel.owner.toLowerCase() === addr.toLowerCase();
    const zero = "0x0000000000000000000000000000000000000000";

    if (isOwner) {
      guidance = status.eligible
        ? `😎 Tu es <b>owner</b> de ce salon.
🗳️ Tu peux lancer un vote avec /propose`
        : !status.hasCard
          ? `😎 Tu es <b>owner</b> de ce salon, mais il te manque encore la carte de votant.
🪪 Fais /init puis /propose`
          : `😎 Tu es <b>owner</b> de ce salon, mais il te manque encore des sièges.
🐒 Transfère des tokens d'accès à ton adresse avant de lancer /propose.`;
    } else if (status.delegatedTo !== zero) {
      guidance = `🤝 Ta voix est <b>déléguée</b> à <code>${status.delegatedTo}</code>.
🗳️ Tu ne votes plus directement pour ce vote`;
    } else if (status.eligible) {
      guidance = `✅ Tu es <b>prêt à voter</b>.
🗳️ Utilise /vote ou les boutons du vote en cours.`;
    } else if (!status.hasCard) {
      guidance = (status.seats > 0n)
        ? `🪪 Tu as déjà des sièges, mais il te manque encore la carte.
👉 Fais /init`
        : ` ❌ Vote impossible
👉 Token d'accès nécessaire`;
    } else {
      guidance = `❌ Tu as la carte, mais aucun access token.
👉 Transfère des tokens d'accès à ton adresse.`;
    }
  }

  await ctx.reply(
    `👋 <b>Content de te revoir !</b>\n\n🏠 Ton adresse de wallet:\n<code>${addr}</code>\n\n💰 Solde en ETH: <code>${balStr}</code>\n\n${guidance}\n\n❔ /help pour les commandes.`,
    html()
  );
});

// ============================================================================
// Wizard générique : toute commande à params peut être remplie EN CONVERSATION
// (le bot demande chaque paramètre) OU en une ligne (args directs).
// ============================================================================
const ckey = (ctx: Context) => `${ctx.chat!.id}:${ctx.from!.id}`;

/** Crée réellement le channel (fin du flow "create"). */
async function doCreate(ctx: Context, name: string, symbol: string, supplyStr: string) {
  let supply: bigint;
  try {
    supply = BigInt(supplyStr);
  } catch {
    return ctx.reply(`Supply invalide : "${supplyStr}" (mets un nombre, ex: 100).`);
  }

  // Mode userbot : le userbot fabrique le groupe, puis on rattache le channel.
  if (userbot) {
    if (!BOT_USERNAME) return ctx.reply("⚙️ Configure BOT_USERNAME dans .env (voir USERBOT.md).");
    const owner = await backend.walletFor(userId(ctx));
    const bal = await backend.gasBalance(userId(ctx));
    if (bal < parseEther("0.02")) {
      return ctx.reply(
        `😑 <b>Fonds insuffisants !</b>\n\nFinance ton wallet<code>(~0.03 ETH)</code> pour créer un espace et permettre aux users de pouvoir voter:\n\nTon addresse:\n<code>${owner}</code>\n\nSolde actuel:\n <code>${formatEther(bal)} ETH</code>`,
        html()
      );
    }
    await ctx.reply(`🛠️ Création du groupe « ${name} »…`);
    const g = await userbot!.createVoteGroup(name, BOT_USERNAME);
    try {
      await backend.createChannel(userId(ctx), name, symbol, supply, g.chatId);
    } catch (e) {
      await userbot!.deleteGroup(g.chatId);
      throw e;
    }
    return ctx.reply(`✅ <b>Espace « ${esc(name)} » créé</b> — ${esc(supplyStr)} sièges. Tu en es l'owner 👑\n\n🔗 Lien d'invitation: <code>${g.inviteLink}</code>`, html());
  }

  // Mode sans userbot : /create doit se faire DANS le groupe cible.
  if (ctx.chat?.type === "private") {
    return ctx.reply("👉 Sans userbot, crée un groupe et ajoute-moi : le channel se crée tout seul.");
  }
  await backend.createChannel(userId(ctx), name, symbol, supply, chatId(ctx));
  await ctx.reply(`✅ <b>Espace créé</b> — ${esc(supplyStr)} sièges. Tu en es l'owner 👑`, html());
}

/** Planifie l'auto-clôture d'un scrutin à son échéance + poste le résultat dans le groupe. */
function scheduleAutoClose(chatIdNum: number, cid: bigint, id: bigint, deadline: bigint) {
  const firstDelay = (Number(deadline) - Math.floor(Date.now() / 1000)) * 1000 + 4000; // +4s de marge
  if (firstDelay > 2_000_000_000) return; // hors bornes setTimeout
  let tries = 0;
  const attempt = async () => {
    let closed = false;
    try {
      closed = await backend.autoClose(cid);
    } catch {
      return; // erreur réelle -> on arrête (le /close manuel reste possible)
    }
    if (closed) {
      try {
        const r = await backend.result(cid, id);
        await bot.telegram.sendMessage(
          chatIdNum,
          `🏁 <b>Scrutin #${id} clôturé</b>\n${tallyText(id, r.text, r.options, r.tally, r.deadline)}\n\n🏆 Gagnant : <b>${esc(r.options[r.winner])}</b> (${r.winnerVotes} voix)`,
          html()
        );
      } catch {
        /* résultat non posté, mais le scrutin est bien clôturé */
      }
      return;
    }
    // pas encore clôturable (temps chaîne en retard) -> on réessaie
    if (tries++ < 6) setTimeout(attempt, 12_000);
  };
  setTimeout(attempt, Math.max(firstDelay, 0));
}

/** Rafraîchit le message de vote pour faire décompter le temps restant (jusqu'à l'échéance). */
function scheduleCountdown(chatIdNum: number, messageId: number, cid: bigint, id: bigint, deadline: bigint) {
  const nextDelay = () => Math.min(300_000, Math.max(15_000, ((Number(deadline) - Math.floor(Date.now() / 1000)) * 1000) / 10));
  const tick = async () => {
    if (Number(deadline) - Math.floor(Date.now() / 1000) <= 0) return; // fini : l'auto-close poste le résultat
    try {
      const r = await backend.result(cid, id);
      if (r.closed) return;
      await bot.telegram.editMessageText(chatIdNum, messageId, undefined, tallyText(id, r.text, r.options, r.tally, r.deadline), html(voteKeyboard(id, r.options)));
    } catch {
      /* message inchangé / supprimé / rate-limit -> on ignore */
    }
    setTimeout(tick, nextDelay());
  };
  setTimeout(tick, nextDelay());
}

/** Résout un id de proposition : "last"/"lst"/vide -> scrutin en cours, sinon le numéro. */
async function pid(ctx: Context, s?: string): Promise<bigint> {
  if (!s || /^(last|lst|l)$/i.test(s.trim())) return backend.lastProposalId(chatId(ctx));
  return BigInt(s.trim());
}

type Flow = { steps: { key: string; prompt: string }[]; run: (ctx: Context, d: Record<string, string>) => Promise<unknown> };

// 1 flow = les questions à poser + l'action finale. Réutilisé par la commande
// (args directs) ET par le wizard (réponses successives).
const flows: Record<string, Flow> = {
  create: {
    steps: [
      { key: "name", prompt: "🗳️ <b>Création d'un espace de vote</b>\n\n💬 Quel <b>nom</b> souhaitez vous lui donner ? <i>(ex : Lending Protocol Governance)</i>" },
      { key: "symbol", prompt: "🔤 Quel <b>symbole</b> souhaitez vous lui donner (max 5 caractères) ? <i>(ex : LPG)</i>" },
      { key: "supply", prompt: "🙋🏻‍♂️ Combien de <b>votants</b> au maximum ? <i>(ex : 100)</i>" },
    ],
    run: (ctx, d) => doCreate(ctx, d.name, d.symbol, d.supply),
  },
  grant: {
    steps: [{ key: "target", prompt: "➕ À qui donner <b>1 droit de vote</b> (+ frais réseau) ? <i>(@user)</i>" }],
    run: async (ctx, d) => {
      const targetId = resolveTargetUserId(ctx, d.target);
      await backend.walletFor(targetId);
      await backend.grant(userId(ctx), chatId(ctx), targetId, 1n);
      await ctx.reply(`✅ 1 token d'accès + gas attribués à <code>${esc(d.target)}</code>.\nIl peut faire /init puis voter. 🗳️`, html());
    },
  },
  transfer: {
    steps: [
      { key: "target", prompt: "🙋🏻‍♂️ Vers qui ? <i>(@user)</i> ou <i>0x...</i>" },
      { key: "amount", prompt: "🪙 Combien de access tokens ?" },
    ],
    run: async (ctx, d) => {
      const toAddr =
        d.target.startsWith("0x") && d.target.length === 42
          ? d.target
          : await backend.walletFor(resolveTargetUserId(ctx, d.target));
      await backend.sendSeats(userId(ctx), chatId(ctx), toAddr, BigInt(d.amount));
      await ctx.reply(`✅ <b>${esc(d.amount)}</b> siège(s) envoyé(s) à <b>${esc(d.target)}</b>.`, html());
    },
  },
  delegate: {
    steps: [{ key: "target", prompt: "🤝 Déléguer ta voix à qui ? <i>(@user — définitif)</i>" }],
    run: async (ctx, d) => {
      const targetId = resolveTargetUserId(ctx, d.target);
      await backend.walletFor(targetId);
      await backend.delegate(userId(ctx), chatId(ctx), targetId);
      await ctx.reply(`🤝 Voix déléguée à <b>${esc(d.target)}</b>.`, html());
    },
  },
  propose: {
    steps: [
      { key: "duration", prompt: "⏱️ <b>Durée</b> du vote ? <i>(ex : 1m, 1h, 3d)</i>" },
      { key: "question", prompt: "❓ Quelle est la <b>question</b> ?" },
      { key: "options", prompt: "📝 <b>Options</b> séparées par <code>;</code>\n<i>tape <code>-</code> pour Pour / Contre</i>" },
    ],
    run: async (ctx, d) => {
      const duration = parseDuration(d.duration);
      const parts = d.options.split(";").map((s) => s.trim()).filter(Boolean);
      const options = d.options.trim() === "" || parts.length < 2 ? ["Pour", "Contre"] : parts;
      const { id, deadline } = await backend.propose(userId(ctx), chatId(ctx), d.question, options, duration);
      const sent = await ctx.reply(tallyText(id, d.question, options, options.map(() => 0n), deadline), html(voteKeyboard(id, options)));
      scheduleAutoClose(ctx.chat!.id, chatId(ctx), id, deadline); // clôture auto à l'échéance
      scheduleCountdown(ctx.chat!.id, sent.message_id, chatId(ctx), id, deadline); // décompte live
    },
  },
  vote: {
    steps: [
      { key: "id", prompt: "🔢 Numéro de la proposition ? <i>(ou <code>last</code>)</i>" },
      { key: "option", prompt: "🔢 Numéro de l'option ? <i>(0 = la 1ʳᵉ)</i>" },
    ],
    run: async (ctx, d) => {
      const id = await pid(ctx, d.id);
      await backend.vote(userId(ctx), chatId(ctx), id, Number(d.option));
      await ctx.reply(`✅ Vote enregistré sur la proposition #${id}.`, html());
    },
  },
  result: {
    steps: [{ key: "id", prompt: "🔢 Numéro de la proposition ? <i>(ou <code>last</code> pour le scrutin en cours)</i>" }],
    run: async (ctx, d) => {
      const id = await pid(ctx, d.id);
      const r = await backend.result(chatId(ctx), id);
      const head = r.closed ? "🏁 <b>Résultat final</b>" : "⏳ <b>Résultat provisoire</b>";
      await ctx.reply(`${head}\n${tallyText(id, r.text, r.options, r.tally, r.deadline)}\n\n🏆 En tête : <b>${esc(r.options[r.winner])}</b> (${r.winnerVotes} voix)`, html());
    },
  },
};

const pending = new Map<string, { flow: string; step: number; data: Record<string, string> }>();

/** Fabrique un handler : args directs si fournis, sinon lance le wizard. */
function cmd(name: string) {
  return async (ctx: Context) => {
    const flow = flows[name];
    const args = (ctx.message as any).text.split(" ").slice(1).filter(Boolean);
    if (name === "vote" && args.length === 0) {
      const openProposalId = await backend.openProposalId(chatId(ctx));
      if (openProposalId === 0n) {
        return ctx.reply("❌ Aucun vote ouvert.", html());
      }
      const vote = await backend.result(chatId(ctx), openProposalId);
      const optionLines = vote.options.map((option, index) => `🔸 <b>${index}</b> — ${esc(option)}`).join("\n");
      pending.set(ckey(ctx), { flow: name, step: 1, data: { id: openProposalId.toString() } });
      return ctx.reply(
        `🗳️ <b>Vote ouvert #${openProposalId}</b>\n<b>${esc(vote.text)}</b>\n\n${optionLines}\n\n${flow.steps[1].prompt}\n\n<i>/cancel pour annuler</i>`,
        html()
      );
    }
    if (args.length >= flow.steps.length) {
      const d: Record<string, string> = {};
      // le dernier paramètre absorbe le reste (questions/options avec espaces)
      flow.steps.forEach((s, i) => (d[s.key] = i === flow.steps.length - 1 ? args.slice(i).join(" ") : args[i]));
      return flow.run(ctx, d);
    }
    pending.set(ckey(ctx), { flow: name, step: 0, data: {} });
    return ctx.reply(`${flow.steps[0].prompt}\n\n<i>/cancel pour annuler</i>`, html());
  };
}

// Réponses successives du wizard (texte hors commande).
bot.on("text", async (ctx, next) => {
  const p = pending.get(ckey(ctx));
  const text = (ctx.message as any).text as string;
  if (!p || text.startsWith("/")) return next();
  const flow = flows[p.flow];
  p.data[flow.steps[p.step].key] = text.trim();
  p.step++;
  if (p.step < flow.steps.length) return ctx.reply(flow.steps[p.step].prompt, html());
  pending.delete(ckey(ctx));
  return flow.run(ctx, p.data);
});

bot.command("create", cmd("create"));
bot.command("grant", cmd("grant"));
bot.command("transfer", cmd("transfer"));
bot.command("delegate", cmd("delegate"));
bot.command("propose", cmd("propose"));
bot.command("vote", cmd("vote"));
bot.command("result", cmd("result"));
bot.command("cancel", async (ctx) => {
  if (pending.delete(ckey(ctx))) await ctx.reply("❌ Annulé.");
});

// /init
bot.command("init", async (ctx) => {
  const current = await backend.status(userId(ctx), chatId(ctx));
  if (current.hasCard) {
    await ctx.reply("🪪 <b>Humanity déjà vérifiée !</b> Tu peux voter. 🗳️", html());
    return;
  }

  const challengeId = ++humanityChallengeSeq;
  const challenge = buildHumanityChallenge();
  const expiresAt = Date.now() + 30_000;
  const sent = await ctx.reply(
    `${challenge.text}\n\n<i>Tu as 30 secondes et une seule tentative.</i>`,
    html(humanityKeyboard(challengeId, challenge.options))
  );
  humanityPending.set(ckey(ctx), {
    challengeId,
    chatId: chatId(ctx),
    messageId: sent.message_id,
    correctIndex: challenge.correctIndex,
    expiresAt,
    text: challenge.text,
    options: challenge.options,
  });

  setTimeout(async () => {
    const pendingChallenge = humanityPending.get(ckey(ctx));
    if (!pendingChallenge || pendingChallenge.challengeId !== challengeId) return;
    humanityPending.delete(ckey(ctx));
    try {
      await bot.telegram.editMessageText(
        Number(pendingChallenge.chatId),
        pendingChallenge.messageId,
        undefined,
        `⏰ <b>Défi expiré.</b> Refais /init pour réessayer.`,
        html()
      );
    } catch {
      await ctx.reply("⏰ <b>Défi expiré.</b> Refais /init pour réessayer.", html());
    }
  }, 30_000);
});

bot.action(/^humanity:(\d+):(\d+)$/, async (ctx) => {
  const challengeId = Number(ctx.match[1]);
  const selectedIndex = Number(ctx.match[2]);
  const pendingChallenge = humanityPending.get(ckey(ctx));
  await ctx.answerCbQuery().catch(() => {});

  if (!pendingChallenge || pendingChallenge.challengeId !== challengeId) {
    await ctx.reply("⏰ <b>Défi expiré.</b> Refais /init.", html()).catch(() => {});
    return;
  }

  humanityPending.delete(ckey(ctx));

  if (selectedIndex !== pendingChallenge.correctIndex) {
    try {
      await ctx.editMessageText("❌ <b>Raté.</b> Refais /init.", html());
    } catch {
      await ctx.reply("❌ <b>Raté.</b> Refais /init.", html());
    }
    return;
  }

  try {
    await backend.init(userId(ctx), chatId(ctx));
    await ctx.editMessageText("🪪 <b>Humanity vérifiée !</b> Tu peux voter. 🗳️", html());
  } catch (e) {
    const message = `⚠️ ${explain(e)}`;
    try {
      await ctx.editMessageText(message, html());
    } catch {
      await ctx.reply(message, html());
    }
  }
});

// /status
bot.command("status", async (ctx) => {
  const s = await backend.status(userId(ctx), chatId(ctx));
  const accessTokenDisplay = s.seats === 0n ? "0 ❌" : `${s.seats} ✅`;
  await ctx.reply(
    `🙋🏻‍♂️ <b>Ton profil</b>\n\n🏠 Adresse: \n<code>${s.address}</code>\n\n${humanityBadge(s.hasCard)}\n🪙 Access tokens: <b>${accessTokenDisplay}</b>\n` +
      `🗳️ Éligible : ${s.eligible ? "oui ✅" : "non ❌"}\n⚖️ Poids de vote : <b>${s.weight}</b>\n🤝 Délégations reçues : ${s.received}`,
    html()
  );
});

// clic sur un bouton de vote : callback_data = "vote:<id>:<option>"
bot.action(/^vote:(\d+):(\d+)$/, async (ctx) => {
  const id = BigInt(ctx.match[1]);
  const option = Number(ctx.match[2]);
  await ctx.answerCbQuery("⏳ Vote en cours…").catch(() => {}); // répond TOUT DE SUITE (< 15s)
  try {
    await backend.vote(userId(ctx), chatId(ctx), id, option);
    const r = await backend.result(chatId(ctx), id);
    await ctx.editMessageText(tallyText(id, r.text, r.options, r.tally, r.deadline), html(voteKeyboard(id, r.options)));
  } catch (e) {
    await ctx.reply(`⚠️ ${explain(e)}`); // callback déjà répondu -> message séparé
  }
});

// /close
bot.command("close", async (ctx) => {
  await backend.close(userId(ctx), chatId(ctx));
  await ctx.reply("🏁 Scrutin clôturé, transferts dégelés.", html());
});

// /quit — rend tous ses sièges à l'owner (révocation)
bot.command("quit", async (ctx) => {
  await backend.quit(userId(ctx), chatId(ctx));
  await ctx.reply("🚪 Tu as rendu tous tes sièges à l'owner.", html());
});

// /channels (debug)
bot.command("channels", async (ctx) => {
  const list = await backend.knownChannels();
  await ctx.reply(
    list.length
      ? "💬 <b>Mes channels de vote:</b>\n\n" +
        list.map((c) => `🆔 ${chatLink(c.chatId, c.name || c.chatId)} → 🔗 ${addrLink(c.governance)}`).join("\n\n")
      : "📭 Aucun espace connu.",
    { ...html(), link_preview_options: { is_disabled: true } }
  );
});

// /id — id du chat courant (debug) : utile pour savoir dans quel channel on est🆔
bot.command("id", async (ctx) => {
  const cid = chatId(ctx);
  const has = await backend.hasChannel(cid);
  await ctx.reply(
    `🆔 chatId : <code>${cid}</code>\ntype : ${ctx.chat?.type}\nespace de vote : ${has ? "oui ✅" : "non ❌"}`,
    html()
  );
});

const MAX_DURATION = 7 * 24 * 3600;
/** Convertit "30m" / "12h" / "3d" / "3600" en secondes. Défaut : 24h. */
function parseDuration(token?: string): number {
  if (!token) return 24 * 3600;
  const m = token.match(/^(\d+)([smhd])?$/);
  if (!m) throw new Error(`durée invalide: "${token}" (ex: 30m, 12h, 3d)`);
  const mult = { s: 1, m: 60, h: 3600, d: 86400 }[m[2] ?? "s"]!;
  const seconds = Number(m[1]) * mult;
  if (seconds > MAX_DURATION) throw new Error("durée max = 7 jours");
  return seconds;
}

bot.catch(async (err, ctx) => {
  await ctx.reply(`⚠️ ${explain(err)}`);
});

// Menu "/" de Telegram, différent selon le contexte (scopes). Best-effort.
const PRIVATE_MENU = [
  { command: "help", description: "Aide" },
  { command: "wallet", description: "Créer / récupérer mon wallet" },
  { command: "create", description: "Créer un espace de vote" },
  { command: "channels", description: "Mes channels de vote" },
];
const GROUP_MENU = [
  { command: "help", description: "Aide et commandes" },
  { command: "wallet", description: "Créer / récupérer mon wallet" },
  { command: "create", description: "Créer un espace de vote" },
  { command: "channels", description: "Mes channels de vote" },
  { command: "id", description: "Infos du chat" },
  { command: "propose", description: "Ouvrir un scrutin (owner)" },
  { command: "vote", description: "Voter sur une proposition" },
  { command: "result", description: "Voir le dépouillement" },
  { command: "delegate", description: "Déléguer ma voix à @user" },
  { command: "grant", description: "Donner 1 siège à @user (owner)" },
  { command: "transfer", description: "Transférer des sièges" },
  { command: "init", description: "Émettre ma carte d'identité" },
  { command: "status", description: "Mon état (carte, sièges, poids)" },
  { command: "quit", description: "Rendre mes sièges" },
];
Promise.all([
  bot.telegram.setMyCommands(PRIVATE_MENU, { scope: { type: "all_private_chats" } }),
  bot.telegram.setMyCommands(GROUP_MENU, { scope: { type: "all_group_chats" } }),
]).catch(() => {});

// Connexion du userbot (si configuré) avant de lancer le bot.
if (userbot) {
  await userbot.connect();
  console.log("Userbot connecté.");
} else {
  console.log("Userbot non configuré → mode auto-bind (voir USERBOT.md).");
}

// allowedUpdates DOIT inclure "my_chat_member", sinon Telegram ne notifie pas
// l'ajout du bot à un groupe (et l'auto-création ne se déclenche pas).
bot.launch({ allowedUpdates: ["message", "callback_query", "my_chat_member"] });
console.log("Bot démarré.");
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
