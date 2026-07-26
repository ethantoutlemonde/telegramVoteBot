/**
 * Protection au niveau de l'encodage ethers : un montant négatif, fractionnaire
 * ou hors bornes uint256 ne doit JAMAIS pouvoir être transformé en calldata —
 * l'erreur doit survenir AVANT tout envoi réseau (donc avant de payer du gas
 * ou de risquer un comportement inattendu on-chain).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Interface, getAddress } from "ethers";
import { TOKEN_ABI, GOV_ABI } from "../src/abis.js";

const token = new Interface(TOKEN_ABI);
const gov = new Interface(GOV_ABI);
const ADDR = getAddress("0xabc0000000000000000000000000000000000001"); // checksum EIP-55 correct

test("transfer() refuse un montant négatif à l'encodage", () => {
  assert.throws(() => token.encodeFunctionData("transfer", [ADDR, -1n]));
});

test("transfer() refuse un montant non entier à l'encodage", () => {
  assert.throws(() => token.encodeFunctionData("transfer", [ADDR, 1.5 as any]));
});

test("vote() refuse un index d'option négatif à l'encodage", () => {
  assert.throws(() => gov.encodeFunctionData("vote", [0n, -1n]));
});

test("transfer() refuse une adresse malformée à l'encodage", () => {
  assert.throws(() => token.encodeFunctionData("transfer", ["not-an-address", 1n]));
});

test("transfer() encode correctement un montant positif valide (non-régression)", () => {
  const data = token.encodeFunctionData("transfer", [ADDR, 1n]);
  assert.match(data, /^0x[0-9a-f]+$/);
});
