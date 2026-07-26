/**
 * Erreurs métier et commandes annexes (quit, send, hasChannel, propositionIds).
 */
process.env.STORE_PATH = "test/.tmp-store-errors.json";
process.env.STORE_SECRET = "test-secret";

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { ChannelBackend } from "../src/channelService.js";
import { MockChain } from "./mockChain.js";

const chat = -300n;
const OWNER = "1", ALICE = "2", BOB = "3";
const STORE = "test/.tmp-store-errors.json";

async function setup(): Promise<ChannelBackend> {
  rmSync(STORE, { force: true });
  const b = new ChannelBackend(new MockChain());
  for (const u of [OWNER, ALICE, BOB]) await b.walletFor(u);
  await b.createChannel(OWNER, "Seat", "SEAT", 100n, chat);
  return b;
}

beforeEach(() => rmSync(STORE, { force: true }));

test("hasChannel / knownChannels", async () => {
  const b = await setup();
  assert.equal(await b.hasChannel(chat), true);
  assert.equal(await b.hasChannel(-999n), false);
  const known = await b.knownChannels();
  assert.equal(known.length, 1);
  assert.equal(known[0].chatId, chat.toString());
});

test("créer deux fois le même channel échoue", async () => {
  const b = await setup();
  await assert.rejects(() => b.createChannel(OWNER, "Seat", "SEAT", 100n, chat));
});

test("init sans siège échoue (pas de carte sans siège)", async () => {
  const b = await setup();
  await assert.rejects(() => b.init(ALICE, chat));
});

test("init deux fois échoue (carte déjà émise)", async () => {
  const b = await setup();
  await b.grant(OWNER, chat, ALICE, 1n);
  await b.init(ALICE, chat);
  await assert.rejects(() => b.init(ALICE, chat));
});

test("proposer avec moins de 2 options échoue", async () => {
  const b = await setup();
  await assert.rejects(() => b.propose(OWNER, chat, "Q ?", ["Seule option"], 3600));
});

test("voter avec un index d'option hors bornes échoue", async () => {
  const b = await setup();
  await b.grant(OWNER, chat, ALICE, 1n);
  await b.init(ALICE, chat);
  const { id } = await b.propose(OWNER, chat, "Q ?", ["A", "B"], 3600);
  await assert.rejects(() => b.vote(ALICE, chat, id, 5));
});

test("voter sans siège/carte échoue (poids nul)", async () => {
  const b = await setup();
  const { id } = await b.propose(OWNER, chat, "Q ?", ["A", "B"], 3600);
  await assert.rejects(() => b.vote(ALICE, chat, id, 0)); // Alice n'a ni siège ni carte
});

test("quit : rend tous ses sièges à l'owner", async () => {
  const b = await setup();
  await b.grant(OWNER, chat, ALICE, 3n);
  assert.equal((await b.status(ALICE, chat)).seats, 3n);
  await b.quit(ALICE, chat);
  assert.equal((await b.status(ALICE, chat)).seats, 0n);
  assert.equal((await b.status(OWNER, chat)).seats, 100n); // les 3 sont revenus à l'owner
});

test("send : transfère des sièges vers un membre au choix", async () => {
  const b = await setup();
  await b.grant(OWNER, chat, ALICE, 5n);
  const bobAddr = await b.walletFor(BOB);
  await b.sendSeats(ALICE, chat, bobAddr, 2n);
  assert.equal((await b.status(ALICE, chat)).seats, 3n);
  assert.equal((await b.status(BOB, chat)).seats, 2n);
});

test("lastProposalId : suit le scrutin ouvert puis le dernier créé après clôture", async () => {
  const b = await setup();
  const { id } = await b.propose(OWNER, chat, "Q ?", ["A", "B"], 60);
  assert.equal(await b.lastProposalId(chat), id);
  b.advanceTime(61);
  await b.close(OWNER, chat);
  assert.equal(await b.lastProposalId(chat), id); // reste la dernière connue
});

test("openProposalId : encodage id+1, 0 si aucun scrutin", async () => {
  const b = await setup();
  assert.equal(await b.openProposalId(chat), 0n);
  const { id } = await b.propose(OWNER, chat, "Q ?", ["A", "B"], 3600);
  assert.equal(await b.openProposalId(chat), id + 1n);
});
