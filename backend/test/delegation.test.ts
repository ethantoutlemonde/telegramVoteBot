/**
 * Cas de délégation (miroir de smart_contract/test/DelegationTiming.t.sol) :
 *   A — délègue AVANT que le délégué vote,
 *   B — délègue APRÈS que le délégué a voté (ajout rétroactif),
 *   C — a déjà voté soi-même, ne peut plus déléguer,
 *   + restrictions : ReceivesDelegations, ChainForbidden.
 */
process.env.STORE_PATH = "test/.tmp-store-delegation.json";
process.env.STORE_SECRET = "test-secret";

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { ChannelBackend } from "../src/channelService.js";
import { MockChain } from "./mockChain.js";

const chat = -200n;
const OWNER = "1", ALICE = "2", BOB = "3", CAROL = "4";
const STORE = "test/.tmp-store-delegation.json";

async function setup(): Promise<ChannelBackend> {
  rmSync(STORE, { force: true });
  const b = new ChannelBackend(new MockChain());
  for (const u of [OWNER, ALICE, BOB, CAROL]) await b.walletFor(u);
  await b.createChannel(OWNER, "Seat", "SEAT", 100n, chat);
  for (const u of [ALICE, BOB, CAROL]) {
    await b.grant(OWNER, chat, u, 1n);
    await b.init(u, chat);
  }
  return b;
}

beforeEach(() => rmSync(STORE, { force: true }));

test("cas A : délégation avant le vote -> le poids suit au moment du vote", async () => {
  const b = await setup();
  const { id } = await b.propose(OWNER, chat, "Q ?", ["A", "B"], 3600);
  await b.delegate(ALICE, chat, BOB); // avant que Bob vote
  await b.vote(BOB, chat, id, 0);
  const r = await b.result(chat, id);
  assert.equal(r.tally[0], 2n); // Bob (1) + Alice déléguée (1)
});

test("cas B : délégation après le vote du délégué -> ajout rétroactif", async () => {
  const b = await setup();
  const { id } = await b.propose(OWNER, chat, "Q ?", ["A", "B"], 3600);
  await b.vote(BOB, chat, id, 0); // Bob vote d'abord, poids 1
  await b.delegate(ALICE, chat, BOB); // Alice délègue APRÈS
  const r = await b.result(chat, id);
  assert.equal(r.tally[0], 2n); // rattrapé rétroactivement
});

test("cas C : a déjà voté soi-même -> ne peut plus déléguer", async () => {
  const b = await setup();
  const { id } = await b.propose(OWNER, chat, "Q ?", ["A", "B"], 3600);
  await b.vote(ALICE, chat, id, 0);
  await assert.rejects(() => b.delegate(ALICE, chat, BOB));
});

test("on ne peut pas déléguer si on reçoit déjà des délégations", async () => {
  const b = await setup();
  await b.delegate(ALICE, chat, BOB); // Bob reçoit une délégation
  await assert.rejects(() => b.delegate(BOB, chat, CAROL)); // Bob ne peut pas déléguer à son tour
});

test("on ne peut pas déléguer à quelqu'un qui a déjà délégué (pas de chaîne)", async () => {
  const b = await setup();
  await b.delegate(ALICE, chat, BOB); // Alice a délégué
  await assert.rejects(() => b.delegate(CAROL, chat, ALICE)); // interdit de déléguer VERS Alice
});

test("délégation définitive : pas de fonction pour la révoquer", async () => {
  const b = await setup();
  assert.equal((b as any).revoke, undefined);
});
