/**
 * ChannelBackend — la couche appelée par le bot (1 méthode = 1 commande).
 *
 * Elle ne dépend que de l'interface `Chain` : mock ou onchain selon CHAIN_MODE
 * (voir chain.ts). Le bot (bot.ts) ne voit aucune différence entre les deux.
 *
 * Custody : chaque user Telegram a un wallet (mock: adresse fake ; onchain: vrai
 * wallet NON financé -> l'user le "feed" lui-même pour payer son gas).
 */
import { createChain } from "./chain.js";
import { Store } from "./store.js";
import { Address, Chain, Channel, NewProposal, Result, Status } from "./types.js";

export class ChannelBackend {
  private readonly store = new Store(process.env.STORE_PATH || "data/data.json");
  private readonly chain: Chain;
  private readonly addressByUser = new Map<string, Address>(); // cache userId -> adresse custody

  /** `chain` injectable pour les tests (MockChain). Par défaut : on-chain. */
  constructor(chain?: Chain) {
    this.chain = chain ?? createChain(this.store);
  }

  // --- annuaire username <-> userId (persisté) ---------------------------------

  recordUsername(username: string, userId: string) {
    this.store.setUsername(username.replace(/^@/, "").toLowerCase(), userId);
  }
  userIdByUsername(token: string): string | undefined {
    return this.store.getUserIdByUsername(token.replace(/^@/, "").toLowerCase());
  }

  // --- custody -----------------------------------------------------------------

  async walletFor(userId: string): Promise<Address> {
    let a = this.addressByUser.get(userId) ?? this.store.getUserAddress(userId);
    if (!a) {
      a = await this.chain.newAddress();
      this.store.setUserAddress(userId, a);
    }
    this.addressByUser.set(userId, a);
    return a;
  }
  addressFor(userId: string): Address {
    const a = this.addressByUser.get(userId) ?? this.store.getUserAddress(userId);
    if (!a) throw new Error(`utilisateur inconnu: ${userId} (fais /start)`);
    return a;
  }
  /** Solde ETH (gas) du wallet custody — pour afficher "feed ton wallet". */
  async gasBalance(userId: string): Promise<bigint> {
    return this.chain.gasBalance(this.addressFor(userId));
  }

  // --- commandes ---------------------------------------------------------------

  async createChannel(userId: string, name: string, symbol: string, supply: bigint, chatId: bigint): Promise<Channel> {
    const me = await this.walletFor(userId);
    return this.chain.createChannel(me, name, symbol, supply, chatId);
  }

  async grant(userId: string, chatId: bigint, toUserId: string, amount: bigint) {
    const me = await this.walletFor(userId);
    await this.walletFor(toUserId);
    await this.chain.transfer(chatId, me, this.addressFor(toUserId), amount);
    // l'owner avance le gas au nouveau membre (depuis SON wallet)
    await this.chain.sponsorGas(me, this.addressFor(toUserId));
  }

  async init(userId: string, chatId: bigint) {
    await this.walletFor(userId);
    await this.chain.mintCard(chatId, this.addressFor(userId));
  }

  async status(userId: string, chatId: bigint): Promise<Status> {
    await this.walletFor(userId);
    return this.chain.status(chatId, this.addressFor(userId));
  }

  async delegate(userId: string, chatId: bigint, toUserId: string) {
    const me = await this.walletFor(userId);
    await this.walletFor(toUserId);
    await this.chain.delegate(chatId, me, this.addressFor(toUserId));
  }

  async propose(userId: string, chatId: bigint, text: string, options: string[], durationSeconds: number): Promise<NewProposal> {
    const me = await this.walletFor(userId);
    return this.chain.createProposal(chatId, me, text, options, durationSeconds);
  }

  async getOptions(chatId: bigint, id: bigint): Promise<string[]> {
    return this.chain.getOptions(chatId, id);
  }

  async openProposalId(chatId: bigint): Promise<bigint> {
    return this.chain.openProposalId(chatId);
  }

  async lastProposalId(chatId: bigint): Promise<bigint> {
    return this.chain.lastProposalId(chatId);
  }

  async vote(userId: string, chatId: bigint, id: bigint, option: number) {
    const me = await this.walletFor(userId);
    await this.chain.vote(chatId, me, id, option);
  }

  async result(chatId: bigint, id: bigint): Promise<Result> {
    return this.chain.result(chatId, id);
  }

  async close(userId: string, chatId: bigint) {
    const me = await this.walletFor(userId);
    await this.chain.close(chatId, me);
  }

  /** Auto-close à l'échéance (wallet maison). true si ça a vraiment clôturé. */
  async autoClose(chatId: bigint): Promise<boolean> {
    return this.chain.autoClose(chatId);
  }

  async quit(userId: string, chatId: bigint) {
    const me = await this.walletFor(userId);
    const channel = await this.chain.byChatId(chatId);
    const balance = await this.chain.balanceOf(chatId, me);
    await this.chain.transfer(chatId, me, channel.owner, balance);
  }

  /** /send — transfère `amount` sièges du caller vers une adresse libre (user ou 0x…). */
  async sendSeats(userId: string, chatId: bigint, toAddress: Address, amount: bigint) {
    const me = await this.walletFor(userId);
    await this.chain.transfer(chatId, me, toAddress, amount);
  }

  /** Ce chat a-t-il déjà un channel de vote ? (mode factory vs mode vote) */
  async hasChannel(chatId: bigint): Promise<boolean> {
    return this.chain.hasChannel(chatId);
  }

  async channelFor(chatId: bigint): Promise<Channel> {
    return this.chain.byChatId(chatId);
  }

  async knownChannels() {
    return this.chain.knownChannels();
  }

  /** DEV/mock uniquement : avance l'horloge simulée (no-op en onchain). */
  advanceTime(seconds: number) {
    this.chain.advanceTime?.(seconds);
  }
}
