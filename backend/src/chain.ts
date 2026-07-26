/**
 * Crée la couche chain (on-chain via ethers). Le mock n'est plus un mode runtime :
 * il sert uniquement aux tests (voir test/).
 */
import { ethers } from "ethers";
import { Chain } from "./types.js";
import { OnchainChain } from "./onchainChain.js";
import { Store } from "./store.js";

function buildProvider(rpcUrls: string): ethers.AbstractProvider {
  const urls = rpcUrls.split(",").map((url) => url.trim()).filter(Boolean);
  const providers = urls.map((url) => new ethers.JsonRpcProvider(url, "sepolia", { cacheTimeout: -1 }));
  if (providers.length === 1) return providers[0];
  return new ethers.FallbackProvider(
    providers.map((provider, index) => ({ provider, priority: index + 1, stallTimeout: 250, weight: 1 })),
    "sepolia",
    { quorum: 1, pollingInterval: 1_500, cacheTimeout: -1 }
  );
}

export function createChain(store: Store): Chain {
  const { RPC_URL, RPC_URLS, FACTORY, VERIFIER_KEY, MINT_FEE, FUND_AMOUNT } = process.env;
  const rpcUrls = (RPC_URLS || RPC_URL || "").trim();
  if (!rpcUrls || !FACTORY || !VERIFIER_KEY) {
    throw new Error("Le bot requiert RPC_URL (ou RPC_URLS), FACTORY et VERIFIER_KEY dans .env");
  }
  const sponsor = FUND_AMOUNT && FUND_AMOUNT !== "0";
  const rpcCount = rpcUrls.split(",").map((url) => url.trim()).filter(Boolean).length;
  console.log(`Chain: on-chain (${rpcCount > 1 ? `${rpcCount} RPC` : "1 RPC"}, factory ${FACTORY})${sponsor ? ` — /invite sponsorise ${FUND_AMOUNT} ETH` : ""}`);
  return new OnchainChain(buildProvider(rpcUrls), FACTORY, VERIFIER_KEY, MINT_FEE || "0.001", FUND_AMOUNT || "0", store);
}
