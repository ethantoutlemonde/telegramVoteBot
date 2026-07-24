/**
 * Bot Telegram — multi-groupes, persistant (SQLite).
 *
 * Modèle :
 *   - La FACTORY est déployée UNE seule fois (adresse dans .env : FACTORY).
 *   - Chaque groupe Telegram crée SON channel via /create -> factory.createChannel.
 *     Un groupe = un chatId = un channel (siège + carte + gouvernance).
 *   - Le store SQLite persiste : wallets custody, mapping @username -> userId,
 *     et le cache des channels. Les wallets survivent aux redémarrages.
 *
 * Lancement : renseigner .env puis `npm run bot`.
 */
import "dotenv/config";
import { Telegraf, Context } from "telegraf";
import { ethers } from "ethers";
import { ChannelBackend } from "./channelService.js";
import { Store } from "./store.js";

const {
  BOT_TOKEN,
  RPC_URL = "http://127.0.0.1:8545",
  FACTORY,
  VERIFIER_KEY,
  FUNDER_KEY,
  STORE_PATH = "data.db",
} = process.env;

if (!BOT_TOKEN || !FACTORY || !VERIFIER_KEY || !FUNDER_KEY) {
  throw new Error("Renseigne BOT_TOKEN, FACTORY, VERIFIER_KEY, FUNDER_KEY dans .env");
}

// cacheTimeout: -1 : évite le cache de nonce d'ethers, source de courses sur chaîne rapide.
const provider = new ethers.JsonRpcProvider(RPC_URL, undefined, { cacheTimeout: -1 });
const store = new Store(STORE_PATH);
const backend = new ChannelBackend(
  provider,
  FACTORY,
  new ethers.NonceManager(new ethers.Wallet(VERIFIER_KEY, provider)),
  new ethers.NonceManager(new ethers.Wallet(FUNDER_KEY, provider)),
  store
);

const bot = new Telegraf(BOT_TOKEN);

const chatId = (ctx: Context) => BigInt(ctx.chat!.id);
const userId = (ctx: Context) => String(ctx.from!.id);

// Middleware : on mémorise le @username -> userId de CHAQUE message. C'est ce qui
// permet ensuite de résoudre "/grant @bob" en retrouvant le userId (puis le wallet).
bot.use(async (ctx, next) => {
  if (ctx.from?.username) store.recordUsername(ctx.from.username, String(ctx.from.id));
  return next();
});

/**
 * Résout la cible d'une commande (@mention) en userId Telegram.
 *   1. entité `text_mention` (utilisateur sans @username, choisi dans une liste)
 *      -> l'objet user est fourni directement par Telegram,
 *   2. sinon @username -> lookup dans le store (il doit avoir déjà parlé/‌/start).
 */
function resolveTargetUserId(ctx: Context, token?: string): string {
  const msg: any = ctx.message;
  const mention = (msg?.entities ?? []).find((e: any) => e.type === "text_mention");
  if (mention?.user) return String(mention.user.id);

  if (token?.startsWith("@")) {
    const id = store.userIdByUsername(token);
    if (id) return id;
    throw new Error(`${token} inconnu : il doit d'abord écrire dans le groupe ou faire /start.`);
  }
  throw new Error("Précise un @utilisateur.");
}

// /start — enregistre l'utilisateur et lui provisionne un wallet custody.
bot.command("start", async (ctx) => {
  await backend.walletFor(userId(ctx));
  await ctx.reply(`Bienvenue. Ton adresse : ${backend.addressFor(userId(ctx))}`);
});

// /create <nom> <symbole> <supply> — crée le channel de CE groupe via la factory.
bot.command("create", async (ctx) => {
  const [name, symbol, supply] = ctx.message.text.split(" ").slice(1);
  await backend.createChannel(userId(ctx), name, symbol, BigInt(supply), chatId(ctx));
  await ctx.reply(`Channel créé pour ce groupe (supply ${supply}). Tu en es l'owner.`);
});

// /grant @user — l'owner donne 1 siège.
bot.command("grant", async (ctx) => {
  const token = ctx.message.text.split(" ")[1];
  const targetId = resolveTargetUserId(ctx, token);
  await backend.walletFor(targetId); // garantit l'existence du wallet cible
  await backend.grant(userId(ctx), chatId(ctx), targetId, 1n);
  await ctx.reply(`1 siège attribué à ${token}.`);
});

// /init — le verifier minte la carte (captcha simulé).
bot.command("init", async (ctx) => {
  await backend.init(userId(ctx), chatId(ctx));
  await ctx.reply("Carte émise ✅");
});

// /status — état du membre.
bot.command("status", async (ctx) => {
  const s = await backend.status(userId(ctx), chatId(ctx));
  await ctx.reply(
    `Adresse: ${s.address}\nCarte: ${s.hasCard}\nSièges: ${s.seats}\n` +
      `Éligible: ${s.eligible}\nPoids: ${s.weight}\nDélégations reçues: ${s.received}`
  );
});

// /delegate @user — délègue sa voix.
bot.command("delegate", async (ctx) => {
  const token = ctx.message.text.split(" ")[1];
  const targetId = resolveTargetUserId(ctx, token);
  await backend.walletFor(targetId);
  await backend.delegate(userId(ctx), chatId(ctx), targetId);
  await ctx.reply(`Voix déléguée à ${token}.`);
});

// /revoke — annule sa délégation.
bot.command("revoke", async (ctx) => {
  await backend.revoke(userId(ctx), chatId(ctx));
  await ctx.reply("Délégation annulée.");
});

// /propose <durée> <texte>   ex: "/propose 3d Adopter la charte ?"
bot.command("propose", async (ctx) => {
  const parts = ctx.message.text.split(" ").slice(1);
  const duration = parseDuration(parts[0]);
  const text = parts.slice(1).join(" ");
  const { id, deadline } = await backend.propose(userId(ctx), chatId(ctx), text, duration);
  const when = new Date(Number(deadline) * 1000).toLocaleString("fr-FR");
  await ctx.reply(`Proposition #${id} ouverte, clôture le ${when}. Transferts gelés.`);
});

// /vote <id> oui/non
bot.command("vote", async (ctx) => {
  const [id, choice] = ctx.message.text.split(" ").slice(1);
  await backend.vote(userId(ctx), chatId(ctx), BigInt(id), choice === "oui");
  await ctx.reply(`Vote enregistré sur #${id}.`);
});

// /close — clôture (permissionless).
bot.command("close", async (ctx) => {
  await backend.close(userId(ctx), chatId(ctx));
  await ctx.reply("Scrutin clôturé, transferts dégelés.");
});

// /quit — rend ses sièges.
bot.command("quit", async (ctx) => {
  await backend.quit(userId(ctx), chatId(ctx));
  await ctx.reply("Tu as rendu tes sièges.");
});

// /channels — liste les groupes connus (admin/debug).
bot.command("channels", async (ctx) => {
  const list = backend.knownChannels();
  await ctx.reply(list.length ? list.map((c) => `${c.chatId} → ${c.governance}`).join("\n") : "aucun channel connu");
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

// Pendant un scrutin, /grant et /quit reverteront (token en pause) : message clair
// plutôt qu'une erreur RPC brute (spec §11).
bot.catch(async (err, ctx) => {
  await ctx.reply(`Action impossible (peut-être un scrutin en cours ?)\n${(err as Error).message}`);
});

bot.launch();
console.log("Bot démarré.");
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
