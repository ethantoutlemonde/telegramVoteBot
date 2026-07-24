/**
 * Démo exécutable — déroule TOUT le cycle de vie d'un channel contre un anvil
 * local, en affichant l'état à chaque étape. Aucun token Telegram requis.
 *
 * Pré-requis : un anvil qui tourne (anvil), et `forge build` déjà fait (pour
 * lire le bytecode de la factory dans ../out).
 *
 *   Terminal 1 :  anvil
 *   Terminal 2 :  cd backend && npm install && npm run demo
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ethers } from "ethers";
import { ChannelBackend } from "./src/channelService.js";
import { Store } from "./src/store.js";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8545";
// Clé n°0 d'anvil (déterministe, prépayée) : sert de déployeur + funder + verifier.
const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const here = dirname(fileURLToPath(import.meta.url));

function log(step: string) {
  console.log(`\n\x1b[36m▶ ${step}\x1b[0m`);
}

async function main() {
  // cacheTimeout: -1 désactive le cache d'ethers (250 ms par défaut) qui, sur
  // une chaîne locale rapide, renvoie un nonce "pending" périmé et casse les
  // transactions envoyées à la suite.
  const provider = new ethers.JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 });
  // NonceManager : sérialise les nonces pour éviter les courses de nonce.
  const deployer = new ethers.NonceManager(new ethers.Wallet(ANVIL_KEY, provider));
  const verifierWallet = ethers.Wallet.createRandom().connect(provider);
  const verifier = new ethers.NonceManager(verifierWallet); // minte plusieurs cartes de suite

  // 1) Déployer la factory EN PREMIER (son bytecode embarque les 3 contrats enfants).
  log("Déploiement de la ChannelFactory");
  const artifact = JSON.parse(
    readFileSync(join(here, "..", "smart_contract", "out", "ChannelFactory.sol", "ChannelFactory.json"), "utf8")
  );
  const FactoryCF = new ethers.ContractFactory(artifact.abi, artifact.bytecode.object, deployer);
  const factory = await FactoryCF.deploy(verifierWallet.address);
  await factory.waitForDeployment();
  const factoryAddress = await factory.getAddress();

  // Puis financer le verifier (il paie le gas des mint de cartes).
  await (await deployer.sendTransaction({ to: verifierWallet.address, value: ethers.parseEther("10") })).wait();
  console.log(`   factory   = ${factoryAddress}`);
  console.log(`   verifier  = ${verifierWallet.address}`);

  // Store en mémoire (":memory:") : la démo ne persiste rien.
  const store = new Store(":memory:");
  const backend = new ChannelBackend(provider, factoryAddress, verifier, deployer, store, ethers.parseEther("1"));
  const CHAT = -1001234567890n; // supergroupe Telegram (négatif !)

  // 2) /create — un humain crée le channel : il devient owner et reçoit 100 sièges.
  log("/create — création du channel (owner = 'alice')");
  const ch = await backend.createChannel("alice", "Ma DAO", "SEAT", 100n, CHAT);
  console.log(`   accessToken = ${ch.accessToken}`);
  console.log(`   card        = ${ch.card}`);
  console.log(`   governance  = ${ch.governance}`);
  console.log(`   owner       = ${ch.owner} (= alice)`);

  // 3) /grant — alice distribue 1 siège à bob et à carol.
  log("/grant — alice donne 1 siège à bob et carol");
  await backend.walletFor("bob");
  await backend.walletFor("carol");
  await backend.grant("alice", CHAT, "bob", 1n);
  await backend.grant("alice", CHAT, "carol", 1n);
  console.log("   bob et carol ont chacun 1 siège");

  // 4) /init — le verifier minte les cartes (après captcha simulé).
  log("/init — le verifier émet les cartes d'alice, bob, carol");
  await backend.init("alice", CHAT);
  await backend.init("bob", CHAT);
  await backend.init("carol", CHAT);
  for (const u of ["alice", "bob", "carol"]) {
    const s = await backend.status(u, CHAT);
    console.log(`   ${u.padEnd(6)} carte=${s.hasCard} sièges=${s.seats} éligible=${s.eligible} poids=${s.weight}`);
  }

  // 5) /delegate — alice délègue sa voix à bob : poids(bob) passe à 2.
  log("/delegate — alice délègue à bob");
  await backend.delegate("alice", CHAT, "bob");
  console.log(`   poids alice = ${(await backend.status("alice", CHAT)).weight}`);
  console.log(`   poids bob   = ${(await backend.status("bob", CHAT)).weight}  (1 propre + 1 délégué)`);

  // 6) /propose — alice (owner) ouvre un scrutin : le token se met en PAUSE.
  log("/propose — alice ouvre un scrutin (token en pause)");
  const { id, deadline } = await backend.propose("alice", CHAT, "Adopter la charte ?", 3600);
  console.log(`   proposition #${id} ouverte, clôture le ${new Date(Number(deadline) * 1000).toLocaleString("fr-FR")}`);
  try {
    await backend.grant("alice", CHAT, "bob", 1n); // doit échouer : token en pause
  } catch {
    console.log("   ✅ /grant rejeté pendant le scrutin (transferts gelés)");
  }

  // 7) /vote — bob vote OUI (poids 2), carol vote NON (poids 1).
  log("/vote — bob=OUI (poids 2), carol=NON (poids 1)");
  await backend.vote("bob", CHAT, id, true);
  await backend.vote("carol", CHAT, id, false);
  let t = await backend.tally(CHAT, id);
  console.log(`   « ${t.text} » -> POUR ${t.forVotes} / CONTRE ${t.againstVotes}`);

  // 8) /close — après l'échéance : on avance le temps puis on clôture (dégel).
  log("/close — on avance le temps de 2h puis on clôture");
  await provider.send("evm_increaseTime", [7200]);
  await provider.send("evm_mine", []);
  await backend.close("carol", CHAT); // permissionless : carol peut clôturer
  const token = new ethers.Contract(ch.accessToken, ["function paused() view returns (bool)"], provider);
  console.log(`   token en pause ? ${await token.paused()} (dégelé)`);

  t = await backend.tally(CHAT, id);
  log("Résultat final");
  console.log(`   « ${t.text} » -> POUR ${t.forVotes} / CONTRE ${t.againstVotes}`);

  // 9) MULTI-GROUPES — un SECOND groupe crée son propre channel via la MÊME factory.
  log("Multi-groupes — un 2e groupe crée son channel (même factory)");
  const CHAT2 = -1009876543210n;
  const ch2 = await backend.createChannel("dave", "Autre DAO", "GOV", 50n, CHAT2);
  console.log(`   groupe 1 (${CHAT})  -> governance ${ch.governance}`);
  console.log(`   groupe 2 (${CHAT2}) -> governance ${ch2.governance}`);
  console.log(`   channels connus du store : ${backend.knownChannels().length}`);
  console.log(
    `   ✅ deux channels indépendants, une seule factory (${await backend.factory.getAddress()})`
  );

  console.log("\n\x1b[32m✔ Démo terminée.\x1b[0m");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
