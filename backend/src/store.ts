/**
 * Store JSON minimal — persiste ce qui doit survivre à un redémarrage :
 *   - users     : userId Telegram -> adresse custody
 *   - wallets   : adresse -> clé privée (CHIFFRÉE si STORE_SECRET est défini)
 *   - usernames : @username -> userId
 *
 * Les clés privées sont chiffrées au repos (AES-256-GCM, clé dérivée de
 * STORE_SECRET via scrypt). Sans STORE_SECRET -> stockage en clair (déconseillé).
 * ⚠️ STORE_SECRET doit rester STABLE : le changer rend les clés indéchiffrables.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

type Data = {
  users: Record<string, string>;
  wallets: Record<string, string>;
  usernames: Record<string, string>;
  salt?: string; // sel de dérivation (non secret), généré une fois
};

export class Store {
  private data: Data = { users: {}, wallets: {}, usernames: {} };
  private readonly key?: Buffer; // clé de chiffrement dérivée (si STORE_SECRET)

  constructor(private readonly path: string) {
    if (existsSync(path)) {
      try {
        this.data = { users: {}, wallets: {}, usernames: {}, ...JSON.parse(readFileSync(path, "utf8")) };
      } catch {
        /* corrompu -> repart à vide */
      }
    }
    const secret = process.env.STORE_SECRET;
    if (secret) {
      if (!this.data.salt) {
        this.data.salt = randomBytes(16).toString("hex");
        this.flush();
      }
      this.key = scryptSync(secret, Buffer.from(this.data.salt, "hex"), 32);
    } else {
      console.warn("⚠️ STORE_SECRET absent : clés privées stockées EN CLAIR dans", path);
    }
  }

  private flush() {
    mkdirSync(dirname(this.path), { recursive: true }); // crée data/ si besoin
    writeFileSync(this.path, JSON.stringify(this.data, null, 2));
  }

  // --- chiffrement des clés privées -------------------------------------------

  private enc(plain: string): string {
    if (!this.key) return plain; // pas de secret -> clair
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return "enc:" + [iv.toString("hex"), cipher.getAuthTag().toString("hex"), ct.toString("hex")].join(":");
  }
  private dec(stored: string): string {
    if (!stored.startsWith("enc:")) return stored; // clé en clair (legacy / sans secret)
    if (!this.key) throw new Error("STORE_SECRET requis pour déchiffrer data.json");
    const [, ivh, tagh, cth] = stored.split(":");
    const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(ivh, "hex"));
    d.setAuthTag(Buffer.from(tagh, "hex"));
    return Buffer.concat([d.update(Buffer.from(cth, "hex")), d.final()]).toString("utf8");
  }

  // --- accès -------------------------------------------------------------------

  getUserAddress(userId: string): string | undefined {
    return this.data.users[userId];
  }
  setUserAddress(userId: string, address: string) {
    this.data.users[userId] = address;
    this.flush();
  }

  allWallets(): [string, string][] {
    return Object.entries(this.data.wallets).map(([addr, v]) => [addr, this.dec(v)]);
  }
  saveWallet(address: string, privateKey: string) {
    this.data.wallets[address.toLowerCase()] = this.enc(privateKey);
    this.flush();
  }

  getUserIdByUsername(username: string): string | undefined {
    return this.data.usernames[username];
  }
  setUsername(username: string, userId: string) {
    this.data.usernames[username] = userId;
    this.flush();
  }
}
