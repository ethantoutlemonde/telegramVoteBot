/**
 * Sécurité du store custody : les clés privées doivent être chiffrées au
 * repos (pas juste "obscurcies"), et toute altération du fichier (bit-flip,
 * mauvais secret) doit être détectée plutôt que silencieusement acceptée.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { Store } from "../src/store.js";

const PATH = "test/.tmp-store-security.json";
const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690";
const ADDR = "0xAbC0000000000000000000000000000000000001";

beforeEach(() => rmSync(PATH, { force: true }));
afterEach(() => rmSync(PATH, { force: true }));

test("la clé privée n'apparaît JAMAIS en clair dans le fichier (avec STORE_SECRET)", () => {
  process.env.STORE_SECRET = "test-secret-1";
  const s = new Store(PATH);
  s.saveWallet(ADDR, PK);

  const raw = readFileSync(PATH, "utf8");
  assert.equal(raw.includes(PK.slice(2)), false, "la clé privée en clair ne doit jamais toucher le disque");
  assert.match(raw, /"enc:/, "la valeur stockée doit porter le marqueur de chiffrement");
});

test("round-trip : la clé déchiffrée est identique à l'originale", () => {
  process.env.STORE_SECRET = "test-secret-1";
  const s = new Store(PATH);
  s.saveWallet(ADDR, PK);
  const [, decrypted] = s.allWallets()[0];
  assert.equal(decrypted, PK);
});

test("altérer le ciphertext (bit-flip) fait échouer le déchiffrement (auth tag GCM)", () => {
  process.env.STORE_SECRET = "test-secret-1";
  const s = new Store(PATH);
  s.saveWallet(ADDR, PK);

  const data = JSON.parse(readFileSync(PATH, "utf8"));
  const [iv, tag, ct] = data.wallets[ADDR.toLowerCase()].slice("enc:".length).split(":");
  const tampered = (parseInt(ct[0], 16) ^ 0xf).toString(16) + ct.slice(1); // flip le 1er nibble
  data.wallets[ADDR.toLowerCase()] = `enc:${iv}:${tag}:${tampered}`;
  writeFileSync(PATH, JSON.stringify(data));

  const reloaded = new Store(PATH);
  assert.throws(() => reloaded.allWallets(), /Unsupported state or unable to authenticate data/);
});

test("altérer le tag d'authentification fait échouer le déchiffrement", () => {
  process.env.STORE_SECRET = "test-secret-1";
  const s = new Store(PATH);
  s.saveWallet(ADDR, PK);

  const data = JSON.parse(readFileSync(PATH, "utf8"));
  const [iv, tag, ct] = data.wallets[ADDR.toLowerCase()].slice("enc:".length).split(":");
  const tamperedTag = (parseInt(tag[0], 16) ^ 0xf).toString(16) + tag.slice(1);
  data.wallets[ADDR.toLowerCase()] = `enc:${iv}:${tamperedTag}:${ct}`;
  writeFileSync(PATH, JSON.stringify(data));

  const reloaded = new Store(PATH);
  assert.throws(() => reloaded.allWallets());
});

test("un STORE_SECRET différent ne peut pas déchiffrer les clés d'un autre secret", () => {
  process.env.STORE_SECRET = "secret-A";
  const s = new Store(PATH);
  s.saveWallet(ADDR, PK);

  process.env.STORE_SECRET = "secret-B"; // mauvais secret
  const reloaded = new Store(PATH);
  assert.throws(() => reloaded.allWallets());
});

test("sans STORE_SECRET, le comportement (clé en clair) est explicite et documenté", () => {
  delete process.env.STORE_SECRET;
  const s = new Store(PATH);
  s.saveWallet(ADDR, PK);

  const data = JSON.parse(readFileSync(PATH, "utf8"));
  // Comportement de repli assumé : pas de secret configuré => pas de chiffrement.
  // Ce test documente le risque plutôt que de le cacher (voir warning au runtime).
  assert.equal(data.wallets[ADDR.toLowerCase()], PK);
});

test("le sel de dérivation est généré une fois et persiste entre les instances", () => {
  process.env.STORE_SECRET = "test-secret-1";
  const s1 = new Store(PATH);
  s1.saveWallet(ADDR, PK);
  const salt1 = JSON.parse(readFileSync(PATH, "utf8")).salt;

  const s2 = new Store(PATH); // recharge le même fichier
  s2.saveWallet("0xAbC0000000000000000000000000000000000002", PK);
  const salt2 = JSON.parse(readFileSync(PATH, "utf8")).salt;

  assert.equal(salt1, salt2, "le sel ne doit pas changer -> sinon les clés déjà chiffrées deviendraient illisibles");
});
