/**
 * ChannelBackend — la couche appelée par le bot (1 méthode = 1 commande).
 *
 * AUJOURD'HUI : branchée sur MockChain (simulation en mémoire, aucun contrat déployé).
 * DEMAIN : remplacer les appels `this.chain.*` par des appels ethers vers les vrais
 *          contrats. Les signatures publiques ci-dessous ne changeront PAS -> le
 *          bot (bot.ts) n'aura rien à modifier.
 *
 * Custody : chaque utilisateur Telegram a une adresse provisionnée côté serveur
 * (ici une simple adresse mock ; demain un vrai wallet financé en ETH).
 */
import { MockChain } from "./mockChain.js";
import { Address, Channel, NewProposal, Result, Status } from "./types.js";

export class ChannelBackend {
  private readonly chain = new MockChain();
  private readonly addressByUser = new Map<string, Address>(); // userId -> adresse custody
  private readonly usernameToUser = new Map<string, string>(); // @username -> userId

  // --- annuaire username <-> userId (pour résoudre "/grant @bob") --------------

  recordUsername(username: string, userId: string) {
    this.usernameToUser.set(username.replace(/^@/, "").toLowerCase(), userId);
  }
  userIdByUsername(token: string): string | undefined {
    return this.usernameToUser.get(token.replace(/^@/, "").toLowerCase());
  }

  // --- custody : une adresse par utilisateur -----------------------------------

  async walletFor(userId: string): Promise<Address> {
    let a = this.addressByUser.get(userId);
    if (!a) {
      a = this.chain.newAddress();
      this.addressByUser.set(userId, a);
    }
    return a;
  }
  addressFor(userId: string): Address {
    const a = this.addressByUser.get(userId);
    if (!a) throw new Error(`utilisateur inconnu: ${userId} (fais /start)`);
    return a;
  }

  // --- commandes ---------------------------------------------------------------

  /** /create — l'appelant devient l'owner du channel. */
  async createChannel(userId: string, name: string, symbol: string, supply: bigint, chatId: bigint): Promise<Channel> {
    const me = await this.walletFor(userId);
    return this.chain.createChannel(me, name, symbol, supply, chatId);
  }

  /** /grant @user — l'owner transfère `amount` siège(s). */
  async grant(userId: string, chatId: bigint, toUserId: string, amount: bigint) {
    const me = await this.walletFor(userId);
    await this.walletFor(toUserId);
    this.chain.transfer(chatId, me, this.addressFor(toUserId), amount);
  }

  /** /init — le verifier minte la carte (captcha simulé). */
  async init(userId: string, chatId: bigint) {
    await this.walletFor(userId);
    this.chain.mintCard(chatId, this.addressFor(userId));
  }

  /** /status — état du membre. */
  async status(userId: string, chatId: bigint): Promise<Status> {
    await this.walletFor(userId);
    return this.chain.status(chatId, this.addressFor(userId));
  }

  /** /delegate @user — délègue sa voix (définitif). */
  async delegate(userId: string, chatId: bigint, toUserId: string) {
    const me = await this.walletFor(userId);
    await this.walletFor(toUserId);
    this.chain.delegate(chatId, me, this.addressFor(toUserId));
  }

  /** /propose — ouvre un scrutin multi-options (owner). */
  async propose(userId: string, chatId: bigint, text: string, options: string[], durationSeconds: number): Promise<NewProposal> {
    const me = await this.walletFor(userId);
    return this.chain.createProposal(chatId, me, text, options, durationSeconds);
  }

  /** Libellés des options (pour construire les boutons). */
  async getOptions(chatId: bigint, id: bigint): Promise<string[]> {
    return this.chain.getOptions(chatId, id);
  }

  /** vote (bouton ou /vote) — `option` = index. */
  async vote(userId: string, chatId: bigint, id: bigint, option: number) {
    const me = await this.walletFor(userId);
    this.chain.vote(chatId, me, id, option);
  }

  /** /result — dépouillement + option en tête. */
  async result(chatId: bigint, id: bigint): Promise<Result> {
    return this.chain.result(chatId, id);
  }

  /** /close — clôture (permissionless). */
  async close(userId: string, chatId: bigint) {
    await this.walletFor(userId);
    this.chain.close(chatId);
  }

  /** /quit — rend tous ses sièges à l'owner. */
  async quit(userId: string, chatId: bigint) {
    const me = await this.walletFor(userId);
    const channel = this.chain.byChatId(chatId);
    const balance = this.chain.balanceOf(chatId, me);
    this.chain.transfer(chatId, me, channel.owner, balance);
  }

  /** Ce chat a-t-il déjà un channel de vote ? (distingue mode factory / mode vote) */
  hasChannel(chatId: bigint): boolean {
    return this.chain.hasChannel(chatId);
  }

  knownChannels() {
    return this.chain.knownChannels();
  }

  // --- helper de DEV : avancer l'horloge simulée (pour tester /close) ----------
  advanceTime(seconds: number) {
    this.chain.advanceTime(seconds);
  }
}
