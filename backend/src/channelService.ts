/**
 * ChannelBackend — la couche qui parle aux smart contracts.
 *
 * C'est ICI que se lit "comment les SC sont utilisés". Chaque méthode publique
 * correspond à une commande du bot (spec §11) et se résume à :
 *   1. résoudre le channel (chatId -> adresses des 3 contrats),
 *   2. choisir QUI signe la transaction (l'utilisateur, l'owner, le verifier),
 *   3. appeler la bonne fonction du bon contrat.
 *
 * Deux points de "custody" (spec §12.4) modélisés simplement :
 *   - chaque utilisateur Telegram a un wallet provisionné côté serveur,
 *   - le `verifier` est un wallet privilégié (seul autorisé à minter les cartes).
 */
import { ethers } from "ethers";
import { ACCESS_TOKEN_ABI, CARD_ABI, FACTORY_ABI, GOVERNANCE_ABI } from "./abis.js";
import { Store } from "./store.js";

export type Channel = {
  accessToken: string;
  card: string;
  governance: string;
  owner: string;
  chatId: bigint;
};

export type Status = {
  address: string;
  hasCard: boolean;
  seats: bigint;
  eligible: boolean;
  weight: bigint;
  received: bigint;
  delegatedTo: string; // address(0) si aucune délégation
};

export class ChannelBackend {
  readonly provider: ethers.JsonRpcProvider;
  readonly factory: ethers.Contract;
  private readonly verifier: ethers.Signer; // signe les mint de cartes
  private readonly funder: ethers.Signer; // seed en ETH les wallets custody
  // userId -> signer. On enveloppe chaque wallet dans un NonceManager : il gère
  // les nonces localement et évite les courses quand un même compte enchaîne
  // plusieurs transactions (ex. deux /grant de suite).
  private readonly wallets = new Map<string, ethers.Signer>();
  private readonly addresses = new Map<string, string>(); // userId -> adresse
  private readonly channels = new Map<string, Channel>(); // chatId -> adresses (cache mémoire)
  private readonly store: Store; // persistance (wallets, usernames, channels)
  private readonly fundAmount: bigint; // ETH envoyé à un nouveau wallet custody

  constructor(
    provider: ethers.JsonRpcProvider,
    factoryAddress: string,
    verifier: ethers.Signer,
    funder: ethers.Signer,
    store: Store,
    fundAmount: bigint = ethers.parseEther("0.05")
  ) {
    this.provider = provider;
    this.verifier = verifier;
    this.funder = funder;
    this.store = store;
    this.fundAmount = fundAmount;
    this.factory = new ethers.Contract(factoryAddress, FACTORY_ABI, provider);
  }

  // ---------------------------------------------------------------------------
  // Custody : un wallet par utilisateur, provisionné et financé côté serveur.
  // ---------------------------------------------------------------------------

  /**
   * Signer de l'utilisateur. Résolution en 3 temps :
   *   1. cache mémoire,
   *   2. store SQLite (wallet déjà provisionné lors d'une session précédente),
   *   3. sinon on en crée un, on le finance et on le persiste.
   * Grâce au store, les wallets survivent à un redémarrage du bot.
   */
  async walletFor(userId: string): Promise<ethers.Signer> {
    let w = this.wallets.get(userId);
    if (w) return w;

    let raw: ethers.HDNodeWallet | ethers.Wallet;
    const saved = this.store.getWallet(userId);
    if (saved) {
      raw = new ethers.Wallet(saved.privateKey, this.provider);
    } else {
      raw = ethers.Wallet.createRandom().connect(this.provider);
      this.store.saveWallet(userId, raw.address, raw.privateKey);
      // On finance le nouveau wallet pour qu'il puisse payer son gas.
      const tx = await this.funder.sendTransaction({ to: raw.address, value: this.fundAmount });
      await tx.wait();
    }

    w = new ethers.NonceManager(raw);
    this.wallets.set(userId, w);
    this.addresses.set(userId, raw.address);
    return w;
  }

  addressFor(userId: string): string {
    const cached = this.addresses.get(userId);
    if (cached) return cached;
    const saved = this.store.getWallet(userId);
    if (saved) {
      this.addresses.set(userId, saved.address);
      return saved.address;
    }
    throw new Error(`utilisateur inconnu: ${userId}`);
  }

  // ---------------------------------------------------------------------------
  // Résolution du channel : chatId -> adresses. Mise en cache (ça ne change jamais).
  // ---------------------------------------------------------------------------

  async channel(chatId: bigint): Promise<Channel> {
    const key = chatId.toString();

    // 1. cache mémoire
    const cached = this.channels.get(key);
    if (cached) return cached;

    // 2. store SQLite (cache local persistant)
    const stored = this.store.getChannel(key);
    if (stored) {
      const channel: Channel = { ...stored, chatId };
      this.channels.set(key, channel);
      return channel;
    }

    // 3. la factory, source de vérité : byChatId(chatId) -> tuple. On persiste.
    const c = await this.factory.byChatId(chatId);
    const channel: Channel = {
      accessToken: c.accessToken,
      card: c.card,
      governance: c.governance,
      owner: c.owner,
      chatId,
    };
    this.channels.set(key, channel);
    this.store.saveChannel(key, channel);
    return channel;
  }

  /** Liste les channels connus du store (pour admin/debug). */
  knownChannels() {
    return this.store.listChannels();
  }

  // Instances de contrats. `runner` = un signer (pour écrire) ou le provider (lecture).
  private async token(chatId: bigint, runner: ethers.ContractRunner) {
    return new ethers.Contract((await this.channel(chatId)).accessToken, ACCESS_TOKEN_ABI, runner);
  }
  private async cardContract(chatId: bigint, runner: ethers.ContractRunner) {
    return new ethers.Contract((await this.channel(chatId)).card, CARD_ABI, runner);
  }
  private async gov(chatId: bigint, runner: ethers.ContractRunner) {
    return new ethers.Contract((await this.channel(chatId)).governance, GOVERNANCE_ABI, runner);
  }

  // ===========================================================================
  // Commandes du bot (spec §11). L'appelant `userId` = qui a tapé la commande.
  // ===========================================================================

  /** /create — factory.createChannel(...). L'appelant devient l'owner. */
  async createChannel(userId: string, name: string, symbol: string, supply: bigint, chatId: bigint) {
    const w = await this.walletFor(userId);
    const factory = this.factory.connect(w) as ethers.Contract;
    const tx = await factory.createChannel(name, symbol, supply, chatId);
    await tx.wait();
    return this.channel(chatId);
  }

  /** /grant @user — accessToken.transfer(dest, n). Owner seulement (le SC le vérifie). */
  async grant(userId: string, chatId: bigint, toUserId: string, amount: bigint) {
    const w = await this.walletFor(userId);
    const token = await this.token(chatId, w);
    const tx = await token.transfer(this.addressFor(toUserId), amount);
    await tx.wait();
  }

  /** /init — carte.mint(user). Signé par le VERIFIER (après captcha, ici simulé). */
  async init(userId: string, chatId: bigint) {
    // ... ici irait la vérification du captcha ...
    await this.walletFor(userId); // garantit que l'adresse existe
    const card = await this.cardContract(chatId, this.verifier);
    const tx = await card.mint(this.addressFor(userId));
    await tx.wait();
  }

  /** /status — lectures : carte, sièges, éligibilité, poids, délégation. */
  async status(userId: string, chatId: bigint): Promise<Status> {
    await this.walletFor(userId);
    const me = this.addressFor(userId);
    const token = await this.token(chatId, this.provider);
    const card = await this.cardContract(chatId, this.provider);
    const gov = await this.gov(chatId, this.provider);

    return {
      address: me,
      hasCard: await card.hasCard(me),
      seats: await token.balanceOf(me),
      eligible: await gov.eligible(me),
      weight: await gov.weight(me),
      received: await gov.received(me),
      delegatedTo: await gov.delegation(me),
    };
  }

  /** /delegate @user — governance.delegate(dest). */
  async delegate(userId: string, chatId: bigint, toUserId: string) {
    const w = await this.walletFor(userId);
    const gov = await this.gov(chatId, w);
    const tx = await gov.delegate(this.addressFor(toUserId));
    await tx.wait();
  }

  /** /revoke — governance.revoke(). */
  async revoke(userId: string, chatId: bigint) {
    const w = await this.walletFor(userId);
    const gov = await this.gov(chatId, w);
    const tx = await gov.revoke();
    await tx.wait();
  }

  /**
   * /propose <durée> <texte> — governance.createProposal(texte, durée). Owner seulement.
   * La durée (en secondes) est libre, plafonnée à MAX_DURATION (7 j) par le contrat.
   * On renvoie l'id ET la date de fin absolue (deadline) calculée on-chain.
   */
  async propose(
    userId: string,
    chatId: bigint,
    text: string,
    durationSeconds: number
  ): Promise<{ id: bigint; deadline: bigint }> {
    const w = await this.walletFor(userId);
    const gov = await this.gov(chatId, w);
    const tx = await gov.createProposal(text, durationSeconds);
    await tx.wait();
    // L'id est la valeur de retour ; on la relit via proposalCount-1.
    const id = (await gov.proposalCount()) - 1n;
    const p = await gov.proposals(id);
    return { id, deadline: p.deadline as bigint };
  }

  /** /vote <id> oui/non — governance.vote(id, support). */
  async vote(userId: string, chatId: bigint, id: bigint, support: boolean) {
    const w = await this.walletFor(userId);
    const gov = await this.gov(chatId, w);
    const tx = await gov.vote(id, support);
    await tx.wait();
  }

  /** /close — governance.close(). Permissionless : n'importe qui. */
  async close(userId: string, chatId: bigint) {
    const w = await this.walletFor(userId);
    const gov = await this.gov(chatId, w);
    const tx = await gov.close();
    await tx.wait();
  }

  /** /quit — accessToken.transfer(owner, solde). Rend tous ses sièges. */
  async quit(userId: string, chatId: bigint) {
    const w = await this.walletFor(userId);
    const channel = await this.channel(chatId);
    const token = await this.token(chatId, w);
    const balance: bigint = await token.balanceOf(this.addressFor(userId));
    const tx = await token.transfer(channel.owner, balance);
    await tx.wait();
  }

  /** Résultat courant d'une proposition (lecture). */
  async tally(chatId: bigint, id: bigint) {
    const gov = await this.gov(chatId, this.provider);
    const p = await gov.proposals(id);
    return { text: p.text as string, forVotes: p.forVotes as bigint, againstVotes: p.againstVotes as bigint };
  }
}
