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
  UnknownWallet: "Wallet introuvable — fais /start.",
  TxFailed: "Transaction échouée on-chain.",
  // NB: "FeedWallet" n'est PAS mappé ici : on laisse passer son message (qui contient l'adresse).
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
const GROUP_ONLY = new Set(["grant", "init", "status", "delegate", "propose", "vote", "result", "close", "quit", "send"]);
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
  if (await backend.hasChannel(cid)) return; // déjà rattaché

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
/** Formate une durée en secondes -> "2j 3h", "5m 30s"… */
function fmtDuration(sec: number): string {
  if (sec <= 0) return "0s";
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const parts = [d && `${d}j`, h && `${h}h`, m && `${m}m`, !d && !h && s && `${s}s`].filter(Boolean);
  return parts.slice(0, 2).join(" ") || "0s";
}

function tallyText(id: bigint, text: string, options: string[], tally: bigint[], deadline?: bigint) {
  const total = tally.reduce((a, b) => a + b, 0n);
  const lines = options.map((o, i) => `• ${o} — ${tally[i]} voix`).join("\n");
  let timeLine = "";
  if (deadline !== undefined) {
    const remaining = Number(deadline) - Math.floor(Date.now() / 1000);
    timeLine = remaining > 0 ? `⏳ Clôture dans ${fmtDuration(remaining)}\n` : `🏁 Clôturé\n`;
  }
  return `📊 Proposition #${id} — ${text}\n\n${lines}\n\nTotal : ${total} voix\n${timeLine}(résultat : /result ${id})`;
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
/grant @user — donne 1 siège + gas à @user _(owner)_
/send <@user|0x…> <n> — transférer mes sièges à qui je veux
/status — mon état (carte, sièges, poids, délégations)
/quit — rendre tous mes sièges à l'owner

*Vote*
/propose <durée> <question> [; opt1 ; opt2 …] — ouvre un scrutin _(owner)_
   ex : /propose 1h Couleur ? ; Rouge ; Bleu ; Vert
   _(sans options → Pour / Contre. Durées : 30m, 12h, 3d…)_
/vote <id> <option> — voter au clavier _(ou clique les boutons)_
/result <id> — voir le dépouillement
_(le scrutin se clôture ✨ automatiquement à l'échéance)_

*Délégation*
/delegate @user — délègue ma voix à @user _(définitif)_

*Debug*
/id — id du chat courant`;

bot.command("help", async (ctx) => {
  let help: string;
  if (ctx.chat?.type === "private") help = HELP_FACTORY;
  else if (await backend.hasChannel(chatId(ctx))) help = HELP_CHANNEL;
  else help = HELP_SETUP;
  await ctx.reply(help, { parse_mode: "Markdown" });
});

bot.command("start", async (ctx) => {
  const addr = await backend.walletFor(userId(ctx));
  const bal = await backend.gasBalance(userId(ctx));
  const balStr = bal === 0n ? "vide" : `${formatEther(bal)} ETH`;
  const inGroup = ctx.chat?.type !== "private";
  const guidance = inGroup
    ? `• Pour *voter* : demande à l'owner de te \`/grant\` (siège + gas).`
    : `• Pour *créer un channel* : finance cette adresse (~0.03 ETH), puis \`/create\`.`;
  await ctx.reply(
    `Bienvenue 👋\n\nTon adresse : \`${addr}\`\nSolde : ${balStr}\n\n${guidance}\n\nTape /help pour les commandes.`,
    { parse_mode: "Markdown" }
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
        `⛽ Finance d'abord ton wallet (~0.03 ETH) pour créer un channel :\n\`${owner}\`\nSolde actuel : ${formatEther(bal)} ETH`,
        { parse_mode: "Markdown" }
      );
    }
    await ctx.reply(`🛠️ Création du groupe « ${name} »…`);
    const g = await userbot!.createVoteGroup(name, BOT_USERNAME);
    try {
      await backend.createChannel(userId(ctx), name, symbol, supply, g.chatId);
    } catch (e) {
      await userbot!.deleteGroup(g.chatId); // rollback : pas de groupe orphelin
      throw e;
    }
    return ctx.reply(`✅ Channel « ${name} » créé (supply ${supplyStr}). Tu en es l'owner.\n\nRejoins le groupe : ${g.inviteLink}`);
  }

  // Mode sans userbot : /create doit se faire DANS le groupe cible.
  if (ctx.chat?.type === "private") {
    return ctx.reply("👉 Sans userbot, crée un groupe et ajoute-moi : le channel se crée tout seul.");
  }
  await backend.createChannel(userId(ctx), name, symbol, supply, chatId(ctx));
  await ctx.reply(`Channel créé (supply ${supplyStr}). Tu en es l'owner.`);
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
          `🏁 Scrutin #${id} clôturé automatiquement.\n${tallyText(id, r.text, r.options, r.tally, r.deadline)}\n\nGagnant : ${r.options[r.winner]} (${r.winnerVotes})`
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
      await bot.telegram.editMessageText(chatIdNum, messageId, undefined, tallyText(id, r.text, r.options, r.tally, r.deadline), voteKeyboard(id, r.options));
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
      { key: "name", prompt: "🆕 *Nouveau channel* — Nom ? (ex: Seat)" },
      { key: "symbol", prompt: "Symbole ? (ex: SEAT)" },
      { key: "supply", prompt: "Combien de sièges (supply) ? (ex: 100)" },
    ],
    run: (ctx, d) => doCreate(ctx, d.name, d.symbol, d.supply),
  },
  grant: {
    steps: [{ key: "target", prompt: "À qui donner 1 siège + gas ? (@user)" }],
    run: async (ctx, d) => {
      const targetId = resolveTargetUserId(ctx, d.target);
      await backend.walletFor(targetId);
      await backend.grant(userId(ctx), chatId(ctx), targetId, 1n);
      await ctx.reply(`1 siège + gas attribués à ${d.target}. Il peut faire /init puis voter.`);
    },
  },
  send: {
    steps: [
      { key: "target", prompt: "Vers qui ? (@user ou 0xadresse)" },
      { key: "amount", prompt: "Combien de sièges ?" },
    ],
    run: async (ctx, d) => {
      const toAddr =
        d.target.startsWith("0x") && d.target.length === 42
          ? d.target
          : await backend.walletFor(resolveTargetUserId(ctx, d.target));
      await backend.sendSeats(userId(ctx), chatId(ctx), toAddr, BigInt(d.amount));
      await ctx.reply(`✅ ${d.amount} siège(s) envoyé(s) à ${d.target}.`);
    },
  },
  delegate: {
    steps: [{ key: "target", prompt: "Déléguer ta voix à qui ? (@user)" }],
    run: async (ctx, d) => {
      const targetId = resolveTargetUserId(ctx, d.target);
      await backend.walletFor(targetId);
      await backend.delegate(userId(ctx), chatId(ctx), targetId);
      await ctx.reply(`Voix déléguée à ${d.target}.`);
    },
  },
  propose: {
    steps: [
      { key: "duration", prompt: "⏱️ Durée du vote ? (ex: 1m, 1h, 3d)" },
      { key: "question", prompt: "❓ Quelle est la question ?" },
      { key: "options", prompt: "Options séparées par `;` — ou tape `-` pour Pour/Contre" },
    ],
    run: async (ctx, d) => {
      const duration = parseDuration(d.duration);
      const parts = d.options.split(";").map((s) => s.trim()).filter(Boolean);
      const options = d.options.trim() === "-" || parts.length < 2 ? ["Pour", "Contre"] : parts;
      const { id, deadline } = await backend.propose(userId(ctx), chatId(ctx), d.question, options, duration);
      const sent = await ctx.reply(tallyText(id, d.question, options, options.map(() => 0n), deadline), voteKeyboard(id, options));
      scheduleAutoClose(ctx.chat!.id, chatId(ctx), id, deadline); // clôture auto à l'échéance
      scheduleCountdown(ctx.chat!.id, sent.message_id, chatId(ctx), id, deadline); // décompte live
    },
  },
  vote: {
    steps: [
      { key: "id", prompt: "Numéro de la proposition ? (ou `last`)" },
      { key: "option", prompt: "Numéro de l'option ? (0 = la 1ère)" },
    ],
    run: async (ctx, d) => {
      const id = await pid(ctx, d.id);
      await backend.vote(userId(ctx), chatId(ctx), id, Number(d.option));
      await ctx.reply(`Vote enregistré sur #${id}.`);
    },
  },
  result: {
    steps: [{ key: "id", prompt: "Numéro de la proposition ? (ou `last` pour le scrutin en cours)" }],
    run: async (ctx, d) => {
      const id = await pid(ctx, d.id);
      const r = await backend.result(chatId(ctx), id);
      const head = r.closed ? "🏁 Résultat final" : "⏳ Résultat provisoire";
      await ctx.reply(`${head}\n${tallyText(id, r.text, r.options, r.tally, r.deadline)}\n\nEn tête : ${r.options[r.winner]} (${r.winnerVotes})`);
    },
  },
};

const pending = new Map<string, { flow: string; step: number; data: Record<string, string> }>();

/** Fabrique un handler : args directs si fournis, sinon lance le wizard. */
function cmd(name: string) {
  return async (ctx: Context) => {
    const flow = flows[name];
    const args = (ctx.message as any).text.split(" ").slice(1).filter(Boolean);
    if (args.length >= flow.steps.length) {
      const d: Record<string, string> = {};
      // le dernier paramètre absorbe le reste (questions/options avec espaces)
      flow.steps.forEach((s, i) => (d[s.key] = i === flow.steps.length - 1 ? args.slice(i).join(" ") : args[i]));
      return flow.run(ctx, d);
    }
    pending.set(ckey(ctx), { flow: name, step: 0, data: {} });
    return ctx.reply(`${flow.steps[0].prompt}\n\n_/cancel pour annuler_`, { parse_mode: "Markdown" });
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
  if (p.step < flow.steps.length) return ctx.reply(flow.steps[p.step].prompt, { parse_mode: "Markdown" });
  pending.delete(ckey(ctx));
  return flow.run(ctx, p.data);
});

bot.command("create", cmd("create"));
bot.command("grant", cmd("grant"));
bot.command("send", cmd("send"));
bot.command("delegate", cmd("delegate"));
bot.command("propose", cmd("propose"));
bot.command("vote", cmd("vote"));
bot.command("result", cmd("result"));
bot.command("cancel", async (ctx) => {
  if (pending.delete(ckey(ctx))) await ctx.reply("Annulé.");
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

// clic sur un bouton de vote : callback_data = "vote:<id>:<option>"
bot.action(/^vote:(\d+):(\d+)$/, async (ctx) => {
  const id = BigInt(ctx.match[1]);
  const option = Number(ctx.match[2]);
  await ctx.answerCbQuery("⏳ Vote en cours…").catch(() => {}); // répond TOUT DE SUITE (< 15s)
  try {
    await backend.vote(userId(ctx), chatId(ctx), id, option);
    const r = await backend.result(chatId(ctx), id);
    await ctx.editMessageText(tallyText(id, r.text, r.options, r.tally, r.deadline), voteKeyboard(id, r.options));
  } catch (e) {
    await ctx.reply(`⚠️ ${explain(e)}`); // callback déjà répondu -> message séparé
  }
});

// /close
bot.command("close", async (ctx) => {
  await backend.close(userId(ctx), chatId(ctx));
  await ctx.reply("Scrutin clôturé, transferts dégelés.");
});

// /quit — rend tous ses sièges à l'owner (révocation)
bot.command("quit", async (ctx) => {
  await backend.quit(userId(ctx), chatId(ctx));
  await ctx.reply("Tu as rendu tes sièges à l'owner.");
});

// /channels (debug)
bot.command("channels", async (ctx) => {
  const list = await backend.knownChannels();
  await ctx.reply(list.length ? list.map((c) => `${c.chatId} → ${c.governance}`).join("\n") : "aucun channel connu");
});

// /id — id du chat courant (debug) : utile pour savoir dans quel channel on est
bot.command("id", async (ctx) => {
  const cid = chatId(ctx);
  const has = await backend.hasChannel(cid);
  await ctx.reply(
    `chatId : \`${cid}\`\ntype : ${ctx.chat?.type}\nchannel de vote : ${has ? "oui ✅" : "non ❌"}`,
    { parse_mode: "Markdown" }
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
