/**
 * Démo exécutable — déroule tout le cycle de vie d'un channel contre le MOCK
 * (aucun contrat déployé, aucun RPC, aucun token Telegram). Lancement : `npm run demo`.
 *
 * Montre : création de channel, distribution de sièges, cartes, proposition
 * multi-options, votes, délégation (cas A), dépouillement et clôture.
 */
import { ChannelBackend } from "./src/channelService.js";

const log = (...a: unknown[]) => console.log(...a);
const section = (t: string) => log(`\n=== ${t} ===`);

async function main() {
  const b = new ChannelBackend();
  const chat = -1001234567890n; // un "groupe Telegram"
  const OWNER = "1", ALICE = "2", BOB = "3", CAROL = "4";

  section("1. Wallets custody");
  for (const [name, uid] of [["owner", OWNER], ["alice", ALICE], ["bob", BOB], ["carol", CAROL]] as const) {
    log(`${name} -> ${await b.walletFor(uid)}`);
  }

  section("2. Création du channel (owner)");
  const ch = await b.createChannel(OWNER, "Seat", "SEAT", 100n, chat);
  log("governance:", ch.governance, "| owner:", ch.owner);

  section("3. Distribution des sièges + cartes");
  for (const uid of [ALICE, BOB, CAROL]) {
    await b.grant(OWNER, chat, uid, 1n);
    await b.init(uid, chat);
  }
  for (const [name, uid] of [["alice", ALICE], ["bob", BOB], ["carol", CAROL]] as const) {
    const s = await b.status(uid, chat);
    log(`${name}: carte=${s.hasCard} sièges=${s.seats} poids=${s.weight}`);
  }

  section("4. Délégation (cas A) : carol délègue à alice AVANT le vote");
  await b.delegate(CAROL, chat, ALICE);
  log("poids alice:", (await b.status(ALICE, chat)).weight, "(1 + 1 déléguée)");
  log("poids carol:", (await b.status(CAROL, chat)).weight, "(0, a délégué)");

  section("5. Proposition multi-options (owner)");
  const p = await b.propose(OWNER, chat, "Quelle couleur ?", ["Rouge", "Bleu", "Vert"], 3600);
  log(`#${p.id} options=${JSON.stringify(p.options)} deadline=${p.deadline}`);
  log("transferts gelés ? tentative de /grant pendant le scrutin :");
  await b.grant(OWNER, chat, BOB, 1n).then(() => log("  KO: aurait dû échouer")).catch((e) => log("  OK, bloqué:", e.message));

  section("6. Votes");
  await b.vote(ALICE, chat, p.id, 0); // Rouge, poids 2 (alice + carol)
  await b.vote(BOB, chat, p.id, 1); // Bleu, poids 1
  const r1 = await b.result(chat, p.id);
  log("tally:", r1.options.map((o, i) => `${o}=${r1.tally[i]}`).join(" "));

  section("7. Clôture (après échéance)");
  await b.close(OWNER, chat).catch((e) => log("close avant échéance:", e.message));
  b.advanceTime(3601); // on avance l'horloge simulée
  await b.close(OWNER, chat);
  const r2 = await b.result(chat, p.id);
  log(`fermé=${r2.closed} gagnant=${r2.options[r2.winner]} (${r2.winnerVotes} voix)`);

  log("\n✅ Démo terminée (mock).");
}

main().catch((e) => {
  console.error("Erreur:", e);
  process.exit(1);
});
