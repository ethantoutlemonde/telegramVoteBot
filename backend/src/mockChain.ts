/**
 * MockChain — simulation EN MÉMOIRE des smart contracts (aucun réseau, aucun ethers).
 *
 * Reproduit fidèlement les règles de Governance / AccessToken / IdentityNFT /
 * ChannelFactory pour pouvoir développer le bot AVANT tout déploiement :
 *   - sièges (ERC-20 indivisible) transférables, gelés pendant un scrutin,
 *   - carte soulbound unique par adresse (mint réservé au verifier),
 *   - propositions à choix multiples, un scrutin ouvert à la fois,
 *   - délégation (cas A/B), pas de révocation (définitive),
 *   - anti double-vote indexé sur la carte.
 *
 * Les erreurs portent le même `code` que les custom errors Solidity.
 * Le temps est simulé : `advanceTime()` permet de tester `close()` sans attendre.
 */
import { Address, Channel, ChainError, MAX_DURATION, MIN_OPTIONS, Result, Status, ZERO } from "./types.js";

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
  delegation: Map<Address, Address>; // délégant -> délégué
  received: Map<Address, bigint>; // délégué -> nb délégations reçues
  hasVoted: Map<string, boolean>; // `${propId}:${cardId}` -> a voté
  voteChoice: Map<string, number>; // `${propId}:${cardId}` -> option choisie
};

type ChannelState = {
  chatId: bigint;
  owner: Address;
  accessToken: Address;
  identityNFT: Address;
  governance: Address;
  seats: Map<Address, bigint>;
  paused: boolean;
  cardOf: Map<Address, bigint>; // adresse -> id de carte (absence = pas de carte)
  nextCardId: bigint;
  gov: Gov;
};

export class MockChain {
  private byChat = new Map<string, ChannelState>();
  private nextAddr = 1;
  private timeOffset = 0n;

  // --- horloge simulée ---------------------------------------------------------
  now(): bigint {
    return BigInt(Math.floor(Date.now() / 1000)) + this.timeOffset;
  }
  advanceTime(seconds: number | bigint) {
    this.timeOffset += BigInt(seconds);
  }

  /** Génère une fausse adresse déterministe (0x…0001, 0x…0002, …). */
  newAddress(): Address {
    const n = this.nextAddr++;
    return "0x" + n.toString(16).padStart(40, "0");
  }

  // --- ChannelFactory ----------------------------------------------------------

  createChannel(owner: Address, _name: string, _symbol: string, supply: bigint, chatId: bigint): Channel {
    const key = chatId.toString();
    if (this.byChat.has(key)) throw new ChainError("ChannelAlreadyExists");

    const state: ChannelState = {
      chatId,
      owner,
      accessToken: this.newAddress(),
      identityNFT: this.newAddress(),
      governance: this.newAddress(),
      seats: new Map([[owner, supply]]), // toute la supply à l'owner
      paused: false,
      cardOf: new Map(),
      nextCardId: 1n,
      gov: {
        proposals: [],
        openProposal: 0n,
        delegation: new Map(),
        received: new Map(),
        hasVoted: new Map(),
        voteChoice: new Map(),
      },
    };
    this.byChat.set(key, state);
    return this.view(state);
  }

  byChatId(chatId: bigint): Channel {
    return this.view(this.must(chatId));
  }

  hasChannel(chatId: bigint): boolean {
    return this.byChat.has(chatId.toString());
  }

  knownChannels(): { chatId: string; governance: Address }[] {
    return [...this.byChat.values()].map((c) => ({ chatId: c.chatId.toString(), governance: c.governance }));
  }

  // --- AccessToken (sièges) ----------------------------------------------------

  balanceOf(chatId: bigint, addr: Address): bigint {
    return this.must(chatId).seats.get(addr) ?? 0n;
  }

  /** transfer : bloqué si le token est en pause (scrutin en cours). */
  transfer(chatId: bigint, from: Address, to: Address, amount: bigint) {
    const c = this.must(chatId);
    if (c.paused) throw new ChainError("TokenPaused", "transferts gelés pendant un scrutin");
    const bal = c.seats.get(from) ?? 0n;
    if (bal < amount) throw new ChainError("InsufficientBalance", "pas assez de sièges");
    c.seats.set(from, bal - amount);
    c.seats.set(to, (c.seats.get(to) ?? 0n) + amount);
  }

  // --- IdentityNFT (carte) -----------------------------------------------------

  /** mint : réservé au verifier. Exige un siège et pas de carte existante. */
  mintCard(chatId: bigint, to: Address): bigint {
    const c = this.must(chatId);
    if ((c.seats.get(to) ?? 0n) < 1n) throw new ChainError("NoAccessToken", "il faut un siège pour recevoir une carte");
    if (c.cardOf.has(to)) throw new ChainError("HolderAlreadyHasIdentityNFT", "déjà une carte");
    const id = c.nextCardId++;
    c.cardOf.set(to, id);
    return id;
  }

  hasIdentityNFT(chatId: bigint, addr: Address): boolean {
    return this.must(chatId).cardOf.has(addr);
  }

  // --- Governance : lectures ---------------------------------------------------

  eligible(chatId: bigint, addr: Address): boolean {
    const c = this.must(chatId);
    return c.cardOf.has(addr) && (c.seats.get(addr) ?? 0n) >= 1n;
  }

  weight(chatId: bigint, addr: Address): bigint {
    const c = this.must(chatId);
    if (!this.eligible(chatId, addr)) return 0n;
    if ((c.gov.delegation.get(addr) ?? ZERO) !== ZERO) return 0n; // voix déléguée ailleurs
    return 1n + (c.gov.received.get(addr) ?? 0n);
  }

  status(chatId: bigint, addr: Address): Status {
    const c = this.must(chatId);
    return {
      address: addr,
      hasCard: c.cardOf.has(addr),
      seats: c.seats.get(addr) ?? 0n,
      eligible: this.eligible(chatId, addr),
      weight: this.weight(chatId, addr),
      received: c.gov.received.get(addr) ?? 0n,
      delegatedTo: c.gov.delegation.get(addr) ?? ZERO,
    };
  }

  // --- Governance : délégation -------------------------------------------------

  delegate(chatId: bigint, from: Address, to: Address) {
    const c = this.must(chatId);
    const g = c.gov;
    if (!this.eligible(chatId, from) || !this.eligible(chatId, to)) throw new ChainError("NotEligible");
    if ((g.delegation.get(from) ?? ZERO) !== ZERO) throw new ChainError("AlreadyDelegated");
    if ((g.received.get(from) ?? 0n) !== 0n) throw new ChainError("ReceivesDelegations");
    if ((g.delegation.get(to) ?? ZERO) !== ZERO) throw new ChainError("ChainForbidden");
    if (g.openProposal !== 0n && this.votedOnOpen(c, from)) throw new ChainError("AlreadyVotedThisBallot");

    g.delegation.set(from, to);
    g.received.set(to, (g.received.get(to) ?? 0n) + 1n);

    // CAS B : le délégué a déjà voté sur le scrutin en cours -> +1 sur son option.
    if (g.openProposal !== 0n && this.votedOnOpen(c, to)) {
      const openId = g.openProposal - 1n;
      const option = g.voteChoice.get(this.key(openId, c.cardOf.get(to)!))!;
      g.proposals[Number(openId)].tally[option] += 1n;
    }
  }

  // --- Governance : scrutin ----------------------------------------------------

  createProposal(chatId: bigint, caller: Address, text: string, options: string[], durationSeconds: number | bigint) {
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
    c.paused = true; // gèle les sièges

    return { id, deadline, options: [...options] };
  }

  vote(chatId: bigint, caller: Address, id: bigint, option: number) {
    const c = this.must(chatId);
    const g = c.gov;
    if (g.openProposal === 0n) throw new ChainError("VoteNotOpen");
    if (g.openProposal !== id + 1n) throw new ChainError("WrongProposal");
    const p = g.proposals[Number(id)];
    if (option < 0 || option >= p.options.length) throw new ChainError("InvalidOption");

    const w = this.weight(chatId, caller);
    if (w === 0n) throw new ChainError("VoteWeightZero");

    const cardId = c.cardOf.get(caller)!;
    const k = this.key(id, cardId);
    if (g.hasVoted.get(k)) throw new ChainError("AlreadyVoted");
    g.hasVoted.set(k, true);
    g.voteChoice.set(k, option);
    p.tally[option] += w;
  }

  close(chatId: bigint) {
    const c = this.must(chatId);
    const g = c.gov;
    if (g.openProposal === 0n) throw new ChainError("NoVoteInProgress");
    const p = g.proposals[Number(g.openProposal - 1n)];
    if (this.now() <= p.deadline) throw new ChainError("NotYetClosed");
    p.closed = true;
    g.openProposal = 0n;
    c.paused = false; // dégèle
  }

  // --- Governance : lectures de dépouillement ----------------------------------

  getOptions(chatId: bigint, id: bigint): string[] {
    return [...this.proposal(chatId, id).options];
  }

  result(chatId: bigint, id: bigint): Result {
    const p = this.proposal(chatId, id);
    let winner = 0;
    let winnerVotes = 0n;
    p.tally.forEach((v, i) => {
      if (v > winnerVotes) {
        winnerVotes = v;
        winner = i;
      }
    });
    return { text: p.text, options: [...p.options], tally: [...p.tally], winner, winnerVotes, closed: p.closed };
  }

  // --- helpers privés ----------------------------------------------------------

  private view(c: ChannelState): Channel {
    return { chatId: c.chatId, accessToken: c.accessToken, identityNFT: c.identityNFT, governance: c.governance, owner: c.owner };
  }
  private must(chatId: bigint): ChannelState {
    const c = this.byChat.get(chatId.toString());
    if (!c) throw new ChainError("ChannelUnknown", "aucun channel pour ce groupe (fais /create)");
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
