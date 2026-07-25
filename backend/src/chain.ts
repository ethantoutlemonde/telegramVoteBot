/**
 * Crée la couche chain (on-chain via ethers). Le mock n'est plus un mode runtime :
 * il sert uniquement aux tests (voir test/).
 */
import { Chain } from "./types.js";
import { OnchainChain } from "./onchainChain.js";
import { Store } from "./store.js";

export function createChain(store: Store): Chain {
  const { RPC_URL, FACTORY, VERIFIER_KEY, MINT_FEE, FUND_AMOUNT } = process.env;
  if (!RPC_URL || !FACTORY || !VERIFIER_KEY) {
    throw new Error("Le bot requiert RPC_URL, FACTORY et VERIFIER_KEY dans .env");
  }
  const sponsor = FUND_AMOUNT && FUND_AMOUNT !== "0";
  console.log(`Chain: on-chain (factory ${FACTORY})${sponsor ? ` — /invite sponsorise ${FUND_AMOUNT} ETH` : ""}`);
  return new OnchainChain(RPC_URL, FACTORY, VERIFIER_KEY, MINT_FEE || "0.001", FUND_AMOUNT || "0", store);
}
