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
