/**
 * OnchainChain — implémentation ethers de `Chain` contre les contrats déployés.
 *
 * Modèle custody + self-funding :
 *   - chaque user a un wallet custody (clé côté serveur), NON financé par le backend,
 *   - il "feed" lui-même son wallet en ETH -> il paie son propre gas,
 *   - createChannel / grant / vote / delegate / close : signés par le wallet de l'user,
 *   - mint carte : le SEUL cas signé par le verifier. On prélève d'abord MINT_FEE
 *     sur le wallet de l'user (remboursement/récompense), puis le verifier minte.
 */
import { ethers } from "ethers";
import { CARD_ABI, FACTORY_ABI, GOV_ABI, TOKEN_ABI } from "./abis.js";
import { Store } from "./store.js";
import { Address, Chain, Channel, ChainError, NewProposal, Result, Status } from "./types.js";

export class OnchainChain implements Chain {
  private readonly provider: ethers.AbstractProvider;
  private readonly verifier: ethers.NonceManager;
  private readonly factory: ethers.Contract;
  private readonly wallets = new Map<string, ethers.Signer>(); // addr(lower) -> signer custody
  private readonly channels = new Map<string, Channel>(); // cache chatId -> adresses
  private readonly mintFee: bigint;
  private readonly gasBuffer = ethers.parseEther("0.0005"); // marge gas pour le transfer de fee
  private readonly sponsorAmount: bigint; // ETH que l'owner avance à un membre au /grant (0 = aucun)
  private verifierAddress = "";

  private readonly store?: Store;
  // interface combinée (toutes les erreurs des contrats) pour décoder les reverts
  private readonly errorIface = new ethers.Interface([...FACTORY_ABI, ...TOKEN_ABI, ...CARD_ABI, ...GOV_ABI]);

  constructor(provider: ethers.AbstractProvider, factoryAddress: string, verifierKey: string, mintFeeEth = "0.001", sponsorAmountEth = "0", store?: Store) {
    this.provider = provider;
    this.verifier = new ethers.NonceManager(new ethers.Wallet(verifierKey, this.provider));
    this.factory = new ethers.Contract(factoryAddress, FACTORY_ABI, this.provider);
    this.mintFee = ethers.parseEther(mintFeeEth);
    this.sponsorAmount = ethers.parseEther(sponsorAmountEth || "0");
    this.store = store;
    // recharge les wallets custody persistés (survivent aux redémarrages)
    for (const [addr, pk] of store?.allWallets() ?? []) {
      this.wallets.set(addr, new ethers.NonceManager(new ethers.Wallet(pk, this.provider)));
    }
  }

  private async verifierAddr(): Promise<string> {
    if (!this.verifierAddress) this.verifierAddress = await this.verifier.getAddress();
    return this.verifierAddress;
  }

  // --- custody -----------------------------------------------------------------

  async newAddress(): Promise<Address> {
    const raw = ethers.Wallet.createRandom().connect(this.provider);
    this.wallets.set(raw.address.toLowerCase(), new ethers.NonceManager(raw));
    this.store?.saveWallet(raw.address, raw.privateKey); // persiste la clé (survit au redémarrage)
    return raw.address; // wallet VIDE : /start ne finance pas (anti-drain). Le gas vient du /grant.
  }
  async gasBalance(addr: Address): Promise<bigint> {
    return this.provider.getBalance(addr);
  }
  private signerFor(addr: Address): ethers.Signer {
    const s = this.wallets.get(addr.toLowerCase());
    if (!s) throw new ChainError("UnknownWallet", "wallet custody introuvable (fais /start)");
    return s;
  }

  // --- ChannelFactory ----------------------------------------------------------

  async createChannel(owner: Address, name: string, symbol: string, supply: bigint, chatId: bigint): Promise<Channel> {
    const factory = this.factory.connect(this.signerFor(owner)) as ethers.Contract;
    await this.send(() => factory.createChannel(name, symbol, supply, chatId), owner, "créer le channel");
    return this.channel(chatId, true);
  }

  async byChatId(chatId: bigint): Promise<Channel> {
    return this.channel(chatId);
  }
  async hasChannel(chatId: bigint): Promise<boolean> {
    if (this.channels.has(chatId.toString())) return true;
    try {
      await this.channel(chatId);
      return true;
    } catch {
      return false;
    }
  }
  async knownChannels(): Promise<{ chatId: string; governance: Address; name: string }[]> {
    const count: bigint = await this.factory.channelCount();
    const out: { chatId: string; governance: Address; name: string }[] = [];
    for (let i = 0n; i < count; i++) {
      const c = await this.factory.channels(i);
      let name = "";
      try {
        name = await new ethers.Contract(c.accessToken, TOKEN_ABI, this.provider).name();
      } catch {
        /* nom illisible -> vide */
      }
      out.push({ chatId: c.chatId.toString(), governance: c.governance, name });
    }
    return out;
  }

  private async channel(chatId: bigint, refresh = false): Promise<Channel> {
    const key = chatId.toString();
    if (!refresh && this.channels.has(key)) return this.channels.get(key)!;
    let c: any;
    try {
      c = await this.factory.byChatId(chatId);
    } catch {
      throw new ChainError("ChannelUnknown", "aucun channel pour ce groupe");
    }
    const channel: Channel = { chatId, accessToken: c.accessToken, identityNFT: c.identityNFT, governance: c.governance, owner: c.owner };
    this.channels.set(key, channel);
    return channel;
  }

  private async token(chatId: bigint, runner: ethers.ContractRunner): Promise<ethers.Contract> {
    return new ethers.Contract((await this.channel(chatId)).accessToken, TOKEN_ABI, runner);
  }
  private async card(chatId: bigint, runner: ethers.ContractRunner): Promise<ethers.Contract> {
    return new ethers.Contract((await this.channel(chatId)).identityNFT, CARD_ABI, runner);
  }
  private async gov(chatId: bigint, runner: ethers.ContractRunner): Promise<ethers.Contract> {
    return new ethers.Contract((await this.channel(chatId)).governance, GOV_ABI, runner);
  }

  // --- sièges ------------------------------------------------------------------

  async balanceOf(chatId: bigint, addr: Address): Promise<bigint> {
    return (await this.token(chatId, this.provider)).balanceOf(addr);
  }
  async transfer(chatId: bigint, from: Address, to: Address, amount: bigint): Promise<void> {
    const token = (await this.token(chatId, this.signerFor(from))) as ethers.Contract;
    await this.send(() => token.transfer(to, amount), from, "transférer des sièges");
  }

  /** L'owner (`from`) avance `sponsorAmount` ETH à `to` s'il en manque. No-op si montant 0. */
  async sponsorGas(from: Address, to: Address): Promise<void> {
    if (this.sponsorAmount === 0n) return;
    if ((await this.gasBalance(to)) >= this.sponsorAmount) return; // déjà de quoi payer
    await this.send(() => this.signerFor(from).sendTransaction({ to, value: this.sponsorAmount }), from, "sponsoriser le membre");
  }

  // --- mint carte : prélève MINT_FEE au user, puis le verifier minte -----------

  async mintCard(chatId: bigint, to: Address): Promise<bigint> {
    const need = this.mintFee + this.gasBuffer;
    if ((await this.gasBalance(to)) < need)
      throw new ChainError("FeedWallet", `⛽ Finance ton wallet pour obtenir ta carte : ${to} (≈ ${ethers.formatEther(need)} ETH)`);

    // 1) l'user rembourse le verifier (MINT_FEE), signé par SON wallet
    const vAddr = await this.verifierAddr();
    const payTx = await this.send(
      () => this.signerFor(to).sendTransaction({ to: vAddr, value: this.mintFee }),
      to,
      "obtenir ta carte",
      false
    );
    // 2) le verifier minte (il paie le gas, mais il vient d'être remboursé)
    const card = (await this.card(chatId, this.verifier)) as ethers.Contract;
    const mintTx = await this.send(() => card.mint(to), undefined, undefined, false);
    await Promise.all([payTx.wait(), mintTx.wait()]);
    return (await this.card(chatId, this.provider)).addressOfTheUserToIdOfTheNFT(to);
  }

  // --- Governance --------------------------------------------------------------

  async status(chatId: bigint, addr: Address): Promise<Status> {
    const card = await this.card(chatId, this.provider);
    const gov = await this.gov(chatId, this.provider);
    const token = await this.token(chatId, this.provider);
    const [hasCard, seats, eligible, weight, received, delegatedTo] = await Promise.all([
      card.hasIdentityNFT(addr),
      token.balanceOf(addr),
      gov.eligible(addr),
      gov.weight(addr),
      gov.received(addr),
      gov.delegation(addr),
    ]);
    return { address: addr, hasCard, seats, eligible, weight, received, delegatedTo };
  }

  async delegate(chatId: bigint, from: Address, to: Address): Promise<void> {
    const gov = (await this.gov(chatId, this.signerFor(from))) as ethers.Contract;
    await this.send(() => gov.delegate(to), from, "déléguer");
  }

  async createProposal(chatId: bigint, caller: Address, text: string, options: string[], durationSeconds: number): Promise<NewProposal> {
    // check proactif : un seul scrutin à la fois (message clair, pas de tx vouée à revert)
    const govV = await this.gov(chatId, this.provider);
    if ((await govV.openProposal()) !== 0n) throw new ChainError("VoteInProgress");

    const gov = (await this.gov(chatId, this.signerFor(caller))) as ethers.Contract;
    await this.send(() => gov.createProposal(text, options, durationSeconds), caller, "ouvrir le scrutin");
    const govR = await this.gov(chatId, this.provider);
    const id: bigint = (await govR.proposalCount()) - 1n;
    const p = await govR.proposals(id);
    return { id, deadline: p.deadline, options: [...options] };
  }

  async getOptions(chatId: bigint, id: bigint): Promise<string[]> {
    return [...(await (await this.gov(chatId, this.provider)).getOptions(id))];
  }

  async openProposalId(chatId: bigint): Promise<bigint> {
    return await (await this.gov(chatId, this.provider)).openProposal();
  }

  async lastProposalId(chatId: bigint): Promise<bigint> {
    const gov = await this.gov(chatId, this.provider);
    const open: bigint = await gov.openProposal();
    if (open !== 0n) return open - 1n;
    const count: bigint = await gov.proposalCount();
    if (count === 0n) throw new ChainError("UnknownProposal", "aucune proposition");
    return count - 1n;
  }

  async vote(chatId: bigint, caller: Address, id: bigint, option: number): Promise<void> {
    // check proactif : message clair même si le RPC ne renvoie pas la data du revert
    const cardId: bigint = await (await this.card(chatId, this.provider)).addressOfTheUserToIdOfTheNFT(caller);
    if (cardId !== 0n && (await (await this.gov(chatId, this.provider)).hasVoted(id, cardId))) {
      throw new ChainError("AlreadyVoted");
    }
    const gov = (await this.gov(chatId, this.signerFor(caller))) as ethers.Contract;
    await this.send(() => gov.vote(id, option), caller, "voter");
  }

  async close(chatId: bigint, caller: Address): Promise<void> {
    // check proactif : n'envoie PAS de tx si elle est vouée à revert (évite le timeout RPC)
    const govR = await this.gov(chatId, this.provider);
    const open: bigint = await govR.openProposal();
    if (open === 0n) throw new ChainError("NoVoteInProgress");
    const p = await govR.proposals(open - 1n);
    const block = await this.provider.getBlock("latest");
    if (block && BigInt(block.timestamp) <= BigInt(p.deadline)) throw new ChainError("NotYetClosed");

    const gov = (await this.gov(chatId, this.signerFor(caller))) as ethers.Contract;
    await this.send(() => gov.close(), caller, "clôturer");
  }

  async autoClose(chatId: bigint): Promise<boolean> {
    const govR = await this.gov(chatId, this.provider);
    const open: bigint = await govR.openProposal();
    if (open === 0n) return false; // déjà clôturé
    const p = await govR.proposals(open - 1n);
    const block = await this.provider.getBlock("latest");
    if (block && BigInt(block.timestamp) <= BigInt(p.deadline)) return false; // temps chaîne pas encore passé
    const gov = (await this.gov(chatId, this.verifier)) as ethers.Contract; // wallet maison
    await this.send(() => gov.close(), await this.verifierAddr(), "clôturer (auto)");
    return true;
  }

  async result(chatId: bigint, id: bigint): Promise<Result> {
    const gov = await this.gov(chatId, this.provider);
    const [p, options, tally, openProposal] = await Promise.all([
      gov.proposals(id),
      gov.getOptions(id),
      gov.getTotalOfVotesForOptions(id),
      gov.openProposal(),
    ]);
    const tallyArr: bigint[] = [...tally].map((x: any) => BigInt(x));
    let winner = 0;
    let winnerVotes = 0n;
    tallyArr.forEach((v, i) => {
      if (v > winnerVotes) {
        winnerVotes = v;
        winner = i;
      }
    });
    return { text: p.text, options: [...options], tally: tallyArr, winner, winnerVotes, closed: openProposal !== id + 1n, deadline: BigInt(p.deadline) };
  }

  // --- envoi de tx + mapping des erreurs --------------------------------------

  /** Exécute une tx, et attend sa confirmation par défaut. Mappe les erreurs en ChainError. */
  private async send(fn: () => Promise<any>, payer?: Address, action?: string, wait = true): Promise<any> {
    try {
      const tx = await fn();
      if (wait && tx?.wait) await tx.wait();
      return tx;
    } catch (e: any) {
      if (e?.code === "INSUFFICIENT_FUNDS") {
        const bal = payer ? ethers.formatEther(await this.gasBalance(payer)) : "?";
        throw new ChainError(
          "FeedWallet",
          `⛽ Pas assez d'ETH${action ? ` pour ${action}` : ""} (solde ${bal} ETH).${payer ? `\nFinance ton wallet : ${payer}` : ""}`
        );
      }
      const name = this.decodeError(e);
      if (name) throw new ChainError(name);
      throw new ChainError("TxFailed", e?.shortMessage ?? e?.message ?? String(e));
    }
  }

  /** Retrouve le nom de l'erreur Solidity depuis un revert (auto ou décodage manuel). */
  private decodeError(e: any): string | undefined {
    if (e?.revert?.name) return e.revert.name; // déjà décodé par ethers
    const raw = e?.data ?? e?.info?.error?.data ?? e?.error?.data;
    const hex = typeof raw === "string" ? raw : raw?.data;
    if (typeof hex === "string" && hex.startsWith("0x") && hex.length >= 10) {
      try {
        return this.errorIface.parseError(hex)?.name;
      } catch {
        /* pas une erreur connue */
      }
    }
    return undefined;
  }
}
