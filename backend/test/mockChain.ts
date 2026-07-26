/**
 * MockChain — simulation EN MÉMOIRE des smart contracts (aucun réseau, aucun ethers).
 *
 * Reproduit fidèlement les règles de Governance / AccessToken / IdentityNFT /
 * ChannelFactory pour développer le bot sans contrat déployé. Implémente `Chain`
 * (méthodes async) pour être interchangeable avec OnchainChain.
 *
 * Le temps est simulé : `advanceTime()` permet de tester `close()` sans attendre.
 * Le gas n'est pas modélisé : `gasBalance()` renvoie une valeur "infinie".
 */
import { Address, Chain, Channel, ChainError, MAX_DURATION, MIN_OPTIONS, NewProposal, Result, Status, ZERO } from "../src/types.js";

type Proposal = {
  text: string;
  options: string[];
  tally: bigint[];
  openedAt: bigint;
  deadline: bigint;
  closed: boolean;
};

type Gov = {
  proposals: Proposal[];
  openProposal: bigint; // 0 = aucun, sinon id + 1
  delegation: Map<Address, Address>;
  received: Map<Address, bigint>;
  hasVoted: Map<string, boolean>;
  voteChoice: Map<string, number>;
};

type ChannelState = {
  chatId: bigint;
  name: string;
  owner: Address;
  accessToken: Address;
  identityNFT: Address;
  governance: Address;
  seats: Map<Address, bigint>;
  paused: boolean;
  cardOf: Map<Address, bigint>;
  nextCardId: bigint;
  gov: Gov;
};

export class MockChain implements Chain {
  private byChat = new Map<string, ChannelState>();
  private nextAddr = 1;
  private timeOffset = 0n;

  // --- horloge simulée ---------------------------------------------------------
  private now(): bigint {
    return BigInt(Math.floor(Date.now() / 1000)) + this.timeOffset;
  }
  advanceTime(seconds: number) {
    this.timeOffset += BigInt(seconds);
  }

  /** Adresse fake déterministe (usage interne + custody). */
  private addr(): Address {
    return "0x" + (this.nextAddr++).toString(16).padStart(40, "0");
  }
  async newAddress(): Promise<Address> {
    return this.addr();
  }
  async gasBalance(_addr: Address): Promise<bigint> {
    return 10n ** 30n; // "infini" : le mock ne modélise pas le gas
  }

  // --- ChannelFactory ----------------------------------------------------------

  async createChannel(owner: Address, name: string, _symbol: string, supply: bigint, chatId: bigint): Promise<Channel> {
    const key = chatId.toString();
    if (this.byChat.has(key)) throw new ChainError("ChannelAlreadyExists");

    const state: ChannelState = {
      chatId,
      name,
      owner,
      accessToken: this.addr(),
      identityNFT: this.addr(),
      governance: this.addr(),
      seats: new Map([[owner, supply]]),
      paused: false,
      cardOf: new Map(),
      nextCardId: 1n,
      gov: { proposals: [], openProposal: 0n, delegation: new Map(), received: new Map(), hasVoted: new Map(), voteChoice: new Map() },
    };
    this.byChat.set(key, state);
    return this.view(state);
  }

  async byChatId(chatId: bigint): Promise<Channel> {
    return this.view(this.must(chatId));
  }
  async hasChannel(chatId: bigint): Promise<boolean> {
    return this.byChat.has(chatId.toString());
  }
  async knownChannels(): Promise<{ chatId: string; governance: Address; name: string }[]> {
    return [...this.byChat.values()].map((c) => ({ chatId: c.chatId.toString(), governance: c.governance, name: c.name }));
  }

  // --- AccessToken (sièges) ----------------------------------------------------

  async balanceOf(chatId: bigint, addr: Address): Promise<bigint> {
    return this.must(chatId).seats.get(addr) ?? 0n;
  }

  async transfer(chatId: bigint, from: Address, to: Address, amount: bigint): Promise<void> {
    const c = this.must(chatId);
    if (c.paused) throw new ChainError("EnforcedPause", "transferts gelés pendant un scrutin");
    const bal = c.seats.get(from) ?? 0n;
    if (bal < amount) throw new ChainError("ERC20InsufficientBalance", "pas assez de sièges");
    c.seats.set(from, bal - amount);
    c.seats.set(to, (c.seats.get(to) ?? 0n) + amount);
  }

  // --- IdentityNFT (carte) -----------------------------------------------------

  async sponsorGas(_from: Address, _to: Address): Promise<void> {
    /* no-op : le mock ne modélise pas le gas */
  }

  async mintCard(chatId: bigint, to: Address): Promise<bigint> {
    const c = this.must(chatId);
    if ((c.seats.get(to) ?? 0n) < 1n) throw new ChainError("NoAccessTokenFoundOnTheHolder", "il faut un siège pour recevoir une carte");
    if (c.cardOf.has(to)) throw new ChainError("HolderAlreadyHasIdentityNFT", "déjà une carte");
    const id = c.nextCardId++;
    c.cardOf.set(to, id);
    return id;
  }

  // --- Governance : lectures ---------------------------------------------------

  private eligible(c: ChannelState, addr: Address): boolean {
    return c.cardOf.has(addr) && (c.seats.get(addr) ?? 0n) >= 1n;
  }
  private weight(c: ChannelState, addr: Address): bigint {
    if (!this.eligible(c, addr)) return 0n;
    if ((c.gov.delegation.get(addr) ?? ZERO) !== ZERO) return 0n;
    return 1n + (c.gov.received.get(addr) ?? 0n);
  }

  async status(chatId: bigint, addr: Address): Promise<Status> {
    const c = this.must(chatId);
    return {
      address: addr,
      hasCard: c.cardOf.has(addr),
      seats: c.seats.get(addr) ?? 0n,
      eligible: this.eligible(c, addr),
      weight: this.weight(c, addr),
      received: c.gov.received.get(addr) ?? 0n,
      delegatedTo: c.gov.delegation.get(addr) ?? ZERO,
    };
  }

  // --- Governance : délégation -------------------------------------------------

  async delegate(chatId: bigint, from: Address, to: Address): Promise<void> {
    const c = this.must(chatId);
    const g = c.gov;
    if (!this.eligible(c, from) || !this.eligible(c, to)) throw new ChainError("NotEligible");
    if ((g.delegation.get(from) ?? ZERO) !== ZERO) throw new ChainError("AlreadyDelegated");
    if ((g.received.get(from) ?? 0n) !== 0n) throw new ChainError("ReceivesDelegations");
    if ((g.delegation.get(to) ?? ZERO) !== ZERO) throw new ChainError("ChainForbidden");
    if (g.openProposal !== 0n && this.votedOnOpen(c, from)) throw new ChainError("AlreadyVotedThisBallot");

    g.delegation.set(from, to);
    g.received.set(to, (g.received.get(to) ?? 0n) + 1n);

    if (g.openProposal !== 0n && this.votedOnOpen(c, to)) {
      const openId = g.openProposal - 1n;
      const option = g.voteChoice.get(this.key(openId, c.cardOf.get(to)!))!;
      g.proposals[Number(openId)].tally[option] += 1n;
    }
  }

  // --- Governance : scrutin ----------------------------------------------------

  async createProposal(chatId: bigint, caller: Address, text: string, options: string[], durationSeconds: number): Promise<NewProposal> {
    const c = this.must(chatId);
    const g = c.gov;
    const duration = BigInt(durationSeconds);
    if (caller !== c.owner) throw new ChainError("NotOwner");
    if (g.openProposal !== 0n) throw new ChainError("VoteInProgress");
    if (duration > MAX_DURATION) throw new ChainError("DurationTooLong");
    if (options.length < MIN_OPTIONS) throw new ChainError("TooFewOptions");

    const openedAt = this.now();
    const deadline = openedAt + duration;
    const id = BigInt(g.proposals.length);
    g.proposals.push({ text, options: [...options], tally: options.map(() => 0n), openedAt, deadline, closed: false });
    g.openProposal = id + 1n;
    c.paused = true;
    return { id, deadline, options: [...options] };
  }

  async vote(chatId: bigint, caller: Address, id: bigint, option: number): Promise<void> {
    const c = this.must(chatId);
    const g = c.gov;
    if (g.openProposal === 0n) throw new ChainError("VoteNotOpen");
    if (g.openProposal !== id + 1n) throw new ChainError("WrongProposal");
    const p = g.proposals[Number(id)];
    if (option < 0 || option >= p.options.length) throw new ChainError("InvalidOption");

    const w = this.weight(c, caller);
    if (w === 0n) throw new ChainError("VoteWeightZero");

    const cardId = c.cardOf.get(caller)!;
    const k = this.key(id, cardId);
    if (g.hasVoted.get(k)) throw new ChainError("AlreadyVoted");
    g.hasVoted.set(k, true);
    g.voteChoice.set(k, option);
    p.tally[option] += w;
  }

  async close(chatId: bigint, _caller: Address): Promise<void> {
    const c = this.must(chatId);
    const g = c.gov;
    if (g.openProposal === 0n) throw new ChainError("NoVoteInProgress");
    const p = g.proposals[Number(g.openProposal - 1n)];
    if (this.now() <= p.deadline) throw new ChainError("NotYetClosed");
    p.closed = true;
    g.openProposal = 0n;
    c.paused = false;
  }

  async autoClose(chatId: bigint): Promise<boolean> {
    const g = this.must(chatId).gov;
    if (g.openProposal === 0n) return false;
    if (this.now() <= g.proposals[Number(g.openProposal - 1n)].deadline) return false;
    await this.close(chatId, ZERO);
    return true;
  }

  async getOptions(chatId: bigint, id: bigint): Promise<string[]> {
    return [...this.proposal(chatId, id).options];
  }

  async openProposalId(chatId: bigint): Promise<bigint> {
    return this.must(chatId).gov.openProposal;
  }

  async lastProposalId(chatId: bigint): Promise<bigint> {
    const g = this.must(chatId).gov;
    if (g.openProposal !== 0n) return g.openProposal - 1n;
    if (g.proposals.length === 0) throw new ChainError("UnknownProposal", "aucune proposition");
    return BigInt(g.proposals.length - 1);
  }

  async result(chatId: bigint, id: bigint): Promise<Result> {
    const p = this.proposal(chatId, id);
    let winner = 0;
    let winnerVotes = 0n;
    p.tally.forEach((v, i) => {
      if (v > winnerVotes) {
        winnerVotes = v;
        winner = i;
      }
    });
    return { text: p.text, options: [...p.options], tally: [...p.tally], winner, winnerVotes, closed: p.closed, deadline: p.deadline };
  }

  // --- helpers privés ----------------------------------------------------------

  private view(c: ChannelState): Channel {
    return { chatId: c.chatId, accessToken: c.accessToken, identityNFT: c.identityNFT, governance: c.governance, owner: c.owner };
  }
  private must(chatId: bigint): ChannelState {
    const c = this.byChat.get(chatId.toString());
    if (!c) throw new ChainError("ChannelUnknown", "aucun channel pour ce groupe");
    return c;
  }
  private proposal(chatId: bigint, id: bigint): Proposal {
    const g = this.must(chatId).gov;
    if (id < 0n || id >= BigInt(g.proposals.length)) throw new ChainError("UnknownProposal");
    return g.proposals[Number(id)];
  }
  private key(propId: bigint, cardId: bigint): string {
    return `${propId}:${cardId}`;
  }
  private votedOnOpen(c: ChannelState, addr: Address): boolean {
    const openId = c.gov.openProposal - 1n;
    const cardId = c.cardOf.get(addr);
    if (cardId === undefined) return false;
    return c.gov.hasVoted.get(this.key(openId, cardId)) ?? false;
  }
}
