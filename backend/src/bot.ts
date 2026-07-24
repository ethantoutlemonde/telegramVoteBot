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
  InsufficientBalance: "Pas assez de sièges.",
  NoAccessToken: "Il faut un siège avant de recevoir une carte.",
  HolderAlreadyHasIdentityNFT: "Tu as déjà une carte.",
};
const explain = (e: unknown) => (e instanceof ChainError && ERRORS[e.code]) || (e as Error).message;

// Résout la cible d'une commande (@mention) en userId Telegram.
function resolveTargetUserId(ctx: Context, token?: string): string {
  const msg: any = ctx.message;
  const mention = (msg?.entities ?? []).find((e: any) => e.type === "text_mention");
  if (mention?.user) return String(mention.user.id);
  if (token?.startsWith("@")) {
    const id = backend.userIdByUsername(token);
    if (id) return id;
    throw new Error(`${token} inconnu : il doit d'abord écrire dans le groupe ou faire /start.`);
  }
  throw new Error("Précise un @utilisateur.");
}

// Mémorise @username -> userId de chaque message (pour résoudre les mentions).
bot.use(async (ctx, next) => {
  if (ctx.from?.username) backend.recordUsername(ctx.from.username, String(ctx.from.id));
  return next();
});

// Commandes réservées aux GROUPES (channel de vote). En privé, on redirige.
// NB: "create" n'est PAS ici — en mode userbot il se fait en DM (il crée le groupe).
const GROUP_ONLY = new Set(["grant", "init", "status", "delegate", "propose", "vote", "result", "close", "quit", "warp"]);
bot.use(async (ctx, next) => {
  const text = (ctx.message as any)?.text;
  if (ctx.chat?.type === "private" && typeof text === "string" && text.startsWith("/")) {
    const cmd = text.slice(1).split(/[@\s]/)[0].toLowerCase();
    if (GROUP_ONLY.has(cmd)) {
      await ctx.reply(
        "👉 Cette action se passe dans un *groupe de vote*.\nCrée un groupe et ajoute-moi : le channel se crée tout seul.\n\n/channels — mes channels · /help — aide",
        { parse_mode: "Markdown" }
      );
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
  if (backend.hasChannel(cid)) return; // déjà rattaché

  const adder = upd.from;
  if (adder.username) backend.recordUsername(adder.username, String(adder.id));
  await backend.walletFor(String(adder.id));

  const title = (chat as any).title ?? "Channel";
  try {
    await backend.createChannel(String(adder.id), title, "SEAT", 100n, cid);
    await ctx.telegram.sendMessage(
      chat.id,
      `✅ *Channel de vote créé* pour « ${title} ».\nOwner : ${mentionOf(adder)} · supply 100 sièges.\n\nTape /help pour les commandes.`,
      { parse_mode: "Markdown" }
    );
  } catch (e) {
    await ctx.telegram.sendMessage(chat.id, `⚠️ Création du channel impossible : ${explain(e)}`);
  }
});

// --- construction du message de vote (texte + boutons) -----------------------

function voteKeyboard(id: bigint, options: string[]) {
  return Markup.inlineKeyboard(options.map((label, i) => [Markup.button.callback(label, `vote:${id}:${i}`)]));
}
function tallyText(text: string, options: string[], tally: bigint[]) {
  const total = tally.reduce((a, b) => a + b, 0n);
  const lines = options.map((o, i) => `• ${o} — ${tally[i]} voix`).join("\n");
  return `📊 ${text}\n\n${lines}\n\nTotal : ${total} voix`;
}

// --- commandes ---------------------------------------------------------------

// (1) DM privé = CONSOLE FACTORY : on gère/liste ses espaces de vote, on ne vote pas.
const HELP_FACTORY = `🏭 *Console de gouvernance* _(chat privé)_

Ici tu gères tes espaces de vote. On ne vote pas en privé.

/start — crée / récupère mon wallet
/channels — liste mes channels de vote
/help — cette aide

*Créer un espace de vote* (ex : un pour ta boîte, un pour tes amis) :
1. crée un groupe Telegram
2. ajoute-moi dans le groupe
3. dans ce groupe : /create <nom> <symbole> <supply>`;

// (2) Groupe SANS channel = à configurer.
const HELP_SETUP = `🆕 *Groupe non configuré*

Ce groupe n'est pas encore un channel de vote.

Owner : /create <nom> <symbole> <supply>
   ex : /create Seat SEAT 100

/help — cette aide`;

// (3) Groupe AVEC channel = commandes de vote.
const HELP_CHANNEL = `🗳️ *Channel de vote* — commandes disponibles

*Membre*
/init — émets ma carte d'identité (nécessite 1 siège)
/grant @user — donne 1 siège à @user _(owner)_
/status — mon état (carte, sièges, poids, délégations)
/quit — rendre mes sièges

*Vote*
/propose <durée> <question> [; opt1 ; opt2 …] — ouvre un scrutin _(owner)_
   ex : /propose 1h Couleur ? ; Rouge ; Bleu ; Vert
   _(sans options → Pour / Contre. Durées : 30m, 12h, 3d…)_
/vote <id> <option> — voter au clavier _(ou clique les boutons)_
/result <id> — voir le dépouillement
/close — clôturer le scrutin _(après l'échéance, tout le monde)_

*Délégation*
/delegate @user — délègue ma voix à @user _(définitif)_

*Debug*
/warp <s> — avance l'horloge simulée (mock, pour tester /close)`;

bot.command("help", async (ctx) => {
  let help: string;
  if (ctx.chat?.type === "private") help = HELP_FACTORY;
  else if (backend.hasChannel(chatId(ctx))) help = HELP_CHANNEL;
  else help = HELP_SETUP;
  await ctx.reply(help, { parse_mode: "Markdown" });
});

bot.command("start", async (ctx) => {
  const addr = await backend.walletFor(userId(ctx));
  await ctx.reply(`Bienvenue. Ton adresse : ${addr}\n\nTape /help pour voir toutes les commandes.`);
});

// /create <nom> <symbole> <supply>
//   - avec userbot : en DM, crée un NOUVEAU groupe + le channel, renvoie le lien.
//   - sans userbot : dans un groupe, transforme CE groupe en channel (fallback).
bot.command("create", async (ctx) => {
  const [name, symbol, supply] = (ctx.message as any).text.split(" ").slice(1);
  if (!name || !symbol || !supply) return ctx.reply("Usage : /create <nom> <symbole> <supply>");

  // Mode userbot : le userbot fabrique le groupe, puis on rattache le channel.
  if (userbot) {
    if (!BOT_USERNAME) return ctx.reply("⚙️ Configure BOT_USERNAME dans .env (voir USERBOT.md).");
    await ctx.reply(`🛠️ Création du groupe « ${name} »…`);
    const g = await userbot.createVoteGroup(name, BOT_USERNAME);
    await backend.createChannel(userId(ctx), name, symbol, BigInt(supply), g.chatId);
    return ctx.reply(`✅ Channel « ${name} » créé (supply ${supply}). Tu en es l'owner.\n\nRejoins le groupe : ${g.inviteLink}`);
  }

  // Mode sans userbot : /create doit se faire DANS le groupe cible.
  if (ctx.chat?.type === "private") {
    return ctx.reply("👉 Sans userbot, crée un groupe et ajoute-moi : le channel se crée tout seul.\n(ou configure le userbot — voir USERBOT.md)");
  }
  await backend.createChannel(userId(ctx), name, symbol, BigInt(supply), chatId(ctx));
  await ctx.reply(`Channel créé (supply ${supply}). Tu en es l'owner.`);
});

// /grant @user
bot.command("grant", async (ctx) => {
  const token = (ctx.message as any).text.split(" ")[1];
  const targetId = resolveTargetUserId(ctx, token);
  await backend.walletFor(targetId);
  await backend.grant(userId(ctx), chatId(ctx), targetId, 1n);
  await ctx.reply(`1 siège attribué à ${token}.`);
});

// /init
bot.command("init", async (ctx) => {
  await backend.init(userId(ctx), chatId(ctx));
  await ctx.reply("Carte émise ✅");
});

// /status
bot.command("status", async (ctx) => {
  const s = await backend.status(userId(ctx), chatId(ctx));
  await ctx.reply(
    `Adresse : ${s.address}\nCarte : ${s.hasCard ? "oui" : "non"}\nSièges : ${s.seats}\n` +
      `Éligible : ${s.eligible ? "oui" : "non"}\nPoids : ${s.weight}\nDélégations reçues : ${s.received}`
  );
});

// /delegate @user
bot.command("delegate", async (ctx) => {
  const token = (ctx.message as any).text.split(" ")[1];
  const targetId = resolveTargetUserId(ctx, token);
  await backend.walletFor(targetId);
  await backend.delegate(userId(ctx), chatId(ctx), targetId);
  await ctx.reply(`Voix déléguée à ${token}.`);
});

// /propose <durée> <question> [; opt1 ; opt2 ...]   (défaut : Pour / Contre)
bot.command("propose", async (ctx) => {
  const raw = (ctx.message as any).text.split(" ").slice(1);
  const duration = parseDuration(raw[0]);
  const rest = raw.slice(1).join(" ");
  const parts = rest.split(";").map((s: string) => s.trim()).filter(Boolean);
  const text = parts[0];
  if (!text) return ctx.reply('Usage : /propose <durée> <question> [; opt1 ; opt2]\nex : /propose 3d Couleur ? ; Rouge ; Bleu');
  const options = parts.length >= 3 ? parts.slice(1) : ["Pour", "Contre"];

  const { id } = await backend.propose(userId(ctx), chatId(ctx), text, options, duration);
  await ctx.reply(tallyText(text, options, options.map(() => 0n)), voteKeyboard(id, options));
});

// clic sur un bouton de vote : callback_data = "vote:<id>:<option>"
bot.action(/^vote:(\d+):(\d+)$/, async (ctx) => {
  const id = BigInt(ctx.match[1]);
  const option = Number(ctx.match[2]);
  try {
    await backend.vote(userId(ctx), chatId(ctx), id, option);
    await ctx.answerCbQuery("Vote enregistré ✅");
    const r = await backend.result(chatId(ctx), id);
    await ctx.editMessageText(tallyText(r.text, r.options, r.tally), voteKeyboard(id, r.options));
  } catch (e) {
    await ctx.answerCbQuery(explain(e), { show_alert: true });
  }
});

// /vote <id> <option>  (fallback texte si tu ne veux pas les boutons)
bot.command("vote", async (ctx) => {
  const [id, option] = (ctx.message as any).text.split(" ").slice(1);
  await backend.vote(userId(ctx), chatId(ctx), BigInt(id), Number(option));
  await ctx.reply(`Vote enregistré sur #${id}.`);
});

// /result <id>
bot.command("result", async (ctx) => {
  const id = BigInt((ctx.message as any).text.split(" ")[1] ?? "0");
  const r = await backend.result(chatId(ctx), id);
  const head = r.closed ? "🏁 Résultat final" : "⏳ Résultat provisoire";
  await ctx.reply(`${head}\n${tallyText(r.text, r.options, r.tally)}\n\nEn tête : ${r.options[r.winner]} (${r.winnerVotes})`);
});

// /close
bot.command("close", async (ctx) => {
  await backend.close(userId(ctx), chatId(ctx));
  await ctx.reply("Scrutin clôturé, transferts dégelés.");
});

// /quit
bot.command("quit", async (ctx) => {
  await backend.quit(userId(ctx), chatId(ctx));
  await ctx.reply("Tu as rendu tes sièges.");
});

// /channels (debug)
bot.command("channels", async (ctx) => {
  const list = backend.knownChannels();
  await ctx.reply(list.length ? list.map((c) => `${c.chatId} → ${c.governance}`).join("\n") : "aucun channel connu");
});

// /warp <secondes> — DEV uniquement : avance l'horloge simulée (tester /close).
bot.command("warp", async (ctx) => {
  const s = Number((ctx.message as any).text.split(" ")[1] ?? "0");
  backend.advanceTime(s);
  await ctx.reply(`⏩ +${s}s (horloge simulée).`);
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
  await ctx.reply(`Action impossible : ${explain(err)}`);
});

// Menu "/" de Telegram, différent selon le contexte (scopes). Best-effort.
const PRIVATE_MENU = [
  { command: "help", description: "Aide" },
  { command: "start", description: "Créer / récupérer mon wallet" },
  { command: "channels", description: "Mes channels de vote" },
];
const GROUP_MENU = [
  { command: "help", description: "Aide et commandes" },
  { command: "propose", description: "Ouvrir un scrutin (owner)" },
  { command: "vote", description: "Voter sur une proposition" },
  { command: "result", description: "Voir le dépouillement" },
  { command: "close", description: "Clôturer le scrutin" },
  { command: "delegate", description: "Déléguer ma voix à @user" },
  { command: "grant", description: "Donner 1 siège à @user (owner)" },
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
