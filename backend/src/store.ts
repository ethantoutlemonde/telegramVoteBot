/**
 * Store persistant SQLite (better-sqlite3, synchrone).
 *
 * Trois tables :
 *   - wallets   : userId Telegram -> wallet custody (adresse + clé privée)
 *   - usernames : @username -> userId  (pour résoudre les mentions)
 *   - channels  : chatId Telegram -> adresses du channel (cache de la factory)
 *
 * La factory reste la SOURCE DE VÉRITÉ des channels (déployée une seule fois) :
 * la table `channels` n'est qu'un cache local pour éviter un appel RPC à chaque
 * commande et pour lister les groupes connus. On peut toujours la reconstruire
 * via `factory.byChatId(chatId)`.
 *
 * ⚠️ SÉCURITÉ : les clés privées sont stockées EN CLAIR. OK pour un hackathon
 *    sur testnet, PAS pour de la prod (→ chiffrement au repos / KMS, ou
 *    non-custodial). Le fichier .db doit rester hors du dépôt (voir .gitignore).
 *
 * Chemin ":memory:" => base éphémère en RAM (utilisée par la démo).
 */
import Database from "better-sqlite3";

export type WalletRow = { address: string; privateKey: string };
export type ChannelRow = {
  accessToken: string;
  card: string;
  governance: string;
  owner: string;
};

export class Store {
  private readonly db: Database.Database;

  constructor(path = "data.db") {
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS wallets (
        user_id     TEXT PRIMARY KEY,
        address     TEXT NOT NULL,
        private_key TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usernames (
        username TEXT PRIMARY KEY,   -- minuscule, sans @
        user_id  TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS channels (
        chat_id      TEXT PRIMARY KEY,   -- int64 stocké en texte
        access_token TEXT NOT NULL,
        card         TEXT NOT NULL,
        governance   TEXT NOT NULL,
        owner        TEXT NOT NULL,
        created_at   INTEGER NOT NULL
      );
    `);
  }

  // ------------------------------- wallets --------------------------------
  getWallet(userId: string): WalletRow | undefined {
    const r = this.db
      .prepare("SELECT address, private_key AS privateKey FROM wallets WHERE user_id = ?")
      .get(userId) as WalletRow | undefined;
    return r;
  }
  saveWallet(userId: string, address: string, privateKey: string) {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO wallets (user_id, address, private_key) VALUES (?, ?, ?)"
      )
      .run(userId, address, privateKey);
  }

  // ------------------------------ usernames -------------------------------
  recordUsername(username: string, userId: string) {
    const key = username.replace(/^@/, "").toLowerCase();
    this.db
      .prepare("INSERT OR REPLACE INTO usernames (username, user_id) VALUES (?, ?)")
      .run(key, userId);
  }
  userIdByUsername(username: string): string | undefined {
    const key = username.replace(/^@/, "").toLowerCase();
    const r = this.db.prepare("SELECT user_id AS userId FROM usernames WHERE username = ?").get(key) as
      | { userId: string }
      | undefined;
    return r?.userId;
  }

  // ------------------------------- channels -------------------------------
  getChannel(chatId: string): ChannelRow | undefined {
    return this.db
      .prepare(
        "SELECT access_token AS accessToken, card, governance, owner FROM channels WHERE chat_id = ?"
      )
      .get(chatId) as ChannelRow | undefined;
  }
  saveChannel(chatId: string, c: ChannelRow) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO channels (chat_id, access_token, card, governance, owner, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(chatId, c.accessToken, c.card, c.governance, c.owner, Date.now());
  }
  listChannels(): Array<{ chatId: string } & ChannelRow> {
    return this.db
      .prepare(
        "SELECT chat_id AS chatId, access_token AS accessToken, card, governance, owner FROM channels"
      )
      .all() as Array<{ chatId: string } & ChannelRow>;
  }
}
