/**
 * Login userbot (à lancer UNE fois) : `npm run userbot:login`.
 *
 * Se connecte au compte utilisateur (numéro + code SMS + 2FA éventuel) et affiche
 * la STRING SESSION à coller dans .env (TELEGRAM_SESSION). Voir USERBOT.md.
 */
import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";

const apiId = Number(process.env.API_ID);
const apiHash = process.env.API_HASH ?? "";
if (!apiId || !apiHash) {
  console.error("❌ Renseigne d'abord API_ID et API_HASH dans .env (voir USERBOT.md).");
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = (q: string) => rl.question(q);

const client = new TelegramClient(new StringSession(""), apiId, apiHash, { connectionRetries: 5 });

await client.start({
  phoneNumber: async () => (await ask("Numéro (+33...) : ")).trim(),
  phoneCode: async () => (await ask("Code reçu dans Telegram : ")).trim(),
  password: async () => (await ask("Mot de passe 2FA (vide si aucun) : ")).trim(),
  onError: (err) => console.error(err),
});

console.log("\n✅ Connecté. Copie cette ligne dans ton .env :\n");
console.log(`TELEGRAM_SESSION=${client.session.save()}\n`);

await client.disconnect();
rl.close();
process.exit(0);
