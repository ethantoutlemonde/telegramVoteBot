/**
 * Tests de la logique métier du backend, contre MockChain (aucun réseau, aucun
 * contrat). Lancement : `npm test`.
 *
 * On teste le flux via ChannelBackend (le vrai service utilisé par le bot), en
 * lui injectant une MockChain. Le mock reproduit fidèlement les règles des
 * contrats (délégation, multi-options, anti double-vote, pause, échéance).
 */
process.env.STORE_PATH = "test/.tmp-store.json";
process.env.STORE_SECRET = "test-secret";

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { ChannelBackend } from "../src/channelService.js";
import { MockChain } from "./mockChain.js";

const chat = -100n;
const OWNER = "1", ALICE = "2", BOB = "3", CAROL = "4";

/** Channel prêt : owner + 3 membres avec siège & carte. */
async function setup(): Promise<ChannelBackend> {
  rmSync("test/.tmp-store.json", { force: true });
  const b = new ChannelBackend(new MockChain());
  for (const u of [OWNER, ALICE, BOB, CAROL]) await b.walletFor(u);
  await b.createChannel(OWNER, "Seat", "SEAT", 100n, chat);
  for (const u of [ALICE, BOB, CAROL]) {
    await b.grant(OWNER, chat, u, 1n);
    await b.init(u, chat);
  }
  return b;
}

beforeEach(() => rmSync("test/.tmp-store.json", { force: true }));

test("éligibilité : carte + siège", async () => {
  const b = await setup();
  const s = await b.status(ALICE, chat);
  assert.equal(s.hasCard, true);
  assert.equal(s.seats, 1n);
  assert.equal(s.eligible, true);
  assert.equal(s.weight, 1n);
});

test("délégation (cas A) : la voix passe au délégué", async () => {
  const b = await setup();
  await b.delegate(CAROL, chat, ALICE);
  assert.equal((await b.status(ALICE, chat)).weight, 2n); // 1 + 1 déléguée
  assert.equal((await b.status(CAROL, chat)).weight, 0n); // a délégué
});

test("transferts gelés pendant un scrutin", async () => {
  const b = await setup();
  await b.propose(OWNER, chat, "Q ?", ["A", "B"], 3600);
  await assert.rejects(() => b.grant(OWNER, chat, BOB, 1n));
});

test("vote multi-options + dépouillement pondéré", async () => {
  const b = await setup();
  await b.delegate(CAROL, chat, ALICE); // alice pèsera 2
  const { id } = await b.propose(OWNER, chat, "Couleur ?", ["Rouge", "Bleu", "Vert"], 3600);
  await b.vote(ALICE, chat, id, 0); // Rouge, poids 2
  await b.vote(BOB, chat, id, 1); // Bleu, poids 1
  const r = await b.result(chat, id);
  assert.deepEqual(r.tally, [2n, 1n, 0n]);
  assert.equal(r.winner, 0);
});

test("anti double-vote", async () => {
  const b = await setup();
  const { id } = await b.propose(OWNER, chat, "Q ?", ["A", "B"], 3600);
  await b.vote(ALICE, chat, id, 0);
  await assert.rejects(() => b.vote(ALICE, chat, id, 1));
});

test("un seul scrutin à la fois", async () => {
  const b = await setup();
  await b.propose(OWNER, chat, "Q1 ?", ["A", "B"], 3600);
  await assert.rejects(() => b.propose(OWNER, chat, "Q2 ?", ["A", "B"], 3600));
});

test("close : refusé avant l'échéance, ok après", async () => {
  const b = await setup();
  const { id } = await b.propose(OWNER, chat, "Q ?", ["A", "B"], 60);
  await assert.rejects(() => b.close(OWNER, chat)); // pas encore l'heure
  b.advanceTime(61);
  await b.close(OWNER, chat);
  assert.equal((await b.result(chat, id)).closed, true);
});

test("seul l'owner peut proposer", async () => {
  const b = await setup();
  await assert.rejects(() => b.propose(ALICE, chat, "Q ?", ["A", "B"], 3600));
});
