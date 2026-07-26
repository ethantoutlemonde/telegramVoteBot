/**
 * Types partagés entre la couche "chain" (mock aujourd'hui, ethers demain) et le
 * service appelé par le bot. Volontairement indépendants d'ethers : le jour où on
 * branche les vrais contrats, seuls mockChain.ts et channelService.ts changent.
 */

export type Address = string;

export const ZERO: Address = "0x0000000000000000000000000000000000000000";
export const MAX_DURATION = 7n * 24n * 3600n; // 7 jours, en secondes (cf. contrat)
export const MIN_OPTIONS = 2;

/** Les 3 contrats d'un channel + son owner (miroir de ChannelFactory.Channel). */
export type Channel = {
  chatId: bigint;
  accessToken: Address;
  identityNFT: Address;
  governance: Address;
  owner: Address;
};

/** Vue "état d'un membre" renvoyée par /status. */
export type Status = {
  address: Address;
  hasCard: boolean;
  seats: bigint;
  eligible: boolean;
  weight: bigint;
  received: bigint;
  delegatedTo: Address; // ZERO si aucune délégation
};

/** Proposition fraîchement créée (retour de /propose). */
export type NewProposal = {
  id: bigint;
  deadline: bigint; // timestamp unix (secondes)
  options: string[];
};

/** Résultat / dépouillement d'une proposition (retour de /result). */
export type Result = {
  text: string;
  options: string[];
  tally: bigint[]; // tally[i] = voix de options[i]
  winner: number; // index de l'option en tête (première en cas d'égalité)
  winnerVotes: bigint;
  closed: boolean;
  deadline: bigint; // timestamp unix de clôture
};

/**
 * Erreur "métier" mirrorant les custom errors des contrats (NotOwner, AlreadyVoted…).
 * `code` = le nom de l'erreur Solidity, pour un mapping propre côté bot.
 */
export class ChainError extends Error {
  constructor(public code: string, message?: string) {
    super(message ?? code);
    this.name = "ChainError";
  }
}

/**
 * Interface commune aux deux implémentations : MockChain (mémoire) et OnchainChain
 * (ethers). Tout est async pour que les deux soient interchangeables. Le service
 * (channelService) ne dépend que de cette interface -> bot.ts ne change jamais.
 */
export interface Chain {
  /** Provisionne un wallet custody (mock: adresse fake ; onchain: vrai wallet, NON financé). */
  newAddress(): Promise<Address>;
  /** Solde ETH (gas) du wallet custody — pour l'UX "feed ton wallet". */
  gasBalance(addr: Address): Promise<bigint>;

  createChannel(owner: Address, name: string, symbol: string, supply: bigint, chatId: bigint): Promise<Channel>;
  byChatId(chatId: bigint): Promise<Channel>;
  hasChannel(chatId: bigint): Promise<boolean>;
  knownChannels(): Promise<{ chatId: string; governance: Address; name: string }[]>;

  balanceOf(chatId: bigint, addr: Address): Promise<bigint>; // sièges
  transfer(chatId: bigint, from: Address, to: Address, amount: bigint): Promise<void>;
  /** L'owner avance du gas (ETH) à un membre, depuis SON wallet. No-op en mock / si montant 0. */
  sponsorGas(from: Address, to: Address): Promise<void>;
  mintCard(chatId: bigint, to: Address): Promise<bigint>;

  status(chatId: bigint, addr: Address): Promise<Status>;
  delegate(chatId: bigint, from: Address, to: Address): Promise<void>;

  createProposal(chatId: bigint, caller: Address, text: string, options: string[], durationSeconds: number): Promise<NewProposal>;
  getOptions(chatId: bigint, id: bigint): Promise<string[]>;
  openProposalId(chatId: bigint): Promise<bigint>;
  /** Id du scrutin en cours, sinon la dernière proposition créée. Throw si aucune. */
  lastProposalId(chatId: bigint): Promise<bigint>;
  vote(chatId: bigint, caller: Address, id: bigint, option: number): Promise<void>;
  close(chatId: bigint, caller: Address): Promise<void>;
  /** Clôture via un wallet "maison". Renvoie true si ça a VRAIMENT clôturé, false sinon. */
  autoClose(chatId: bigint): Promise<boolean>;
  result(chatId: bigint, id: bigint): Promise<Result>;

  /** Dev/mock uniquement : avance l'horloge simulée. Absent en onchain. */
  advanceTime?(seconds: number): void;
}
