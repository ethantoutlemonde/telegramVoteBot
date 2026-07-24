/**
 * ABIs "human-readable" (format ethers v6).
 *
 * On ne liste QUE les fonctions que le backend appelle réellement. C'est la
 * "surface" des contrats vue depuis le serveur — à comparer avec METHODES.md.
 * Chaque signature dit : nom, types des arguments, type de retour.
 */

// --- ChannelFactory : déploie/retrouve les channels ---
export const FACTORY_ABI = [
  "function verifier() view returns (address)",
  "function createChannel(string name, string symbol, uint256 supply, int64 chatId) returns (uint256)",
  "function byChatId(int64 chatId) view returns (tuple(address accessToken, address card, address governance, address owner, int64 chatId))",
  "function channelCount() view returns (uint256)",
  "event ChannelCreated(uint256 indexed id, int64 indexed chatId, address indexed owner, address accessToken, address card, address governance)",
];

// --- AccessToken (le "siège", ERC-20 pausable) ---
export const ACCESS_TOKEN_ABI = [
  "function owner() view returns (address)",
  "function governance() view returns (address)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function paused() view returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
];

// --- IdentityNFT (la "carte", ERC-721 soulbound) ---
export const CARD_ABI = [
  "function mint(address to) returns (uint256)",
  "function hasCard(address account) view returns (bool)",
  "function cardOf(address) view returns (uint256)",
  "function locked(uint256) view returns (bool)",
];

// --- Governance (le "vote") ---
export const GOVERNANCE_ABI = [
  "function eligible(address account) view returns (bool)",
  "function weight(address account) view returns (uint256)",
  "function delegate(address to)",
  "function revoke()",
  "function createProposal(string text, uint64 duration) returns (uint256)",
  "function vote(uint256 id, bool support)",
  "function close()",
  "function openProposal() view returns (uint256)",
  "function proposalCount() view returns (uint256)",
  "function proposals(uint256) view returns (string text, uint64 openedAt, uint64 deadline, uint256 forVotes, uint256 againstVotes)",
  "function received(address) view returns (uint256)",
  "function delegation(address) view returns (address)",
];
