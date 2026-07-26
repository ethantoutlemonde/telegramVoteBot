/**
 * ABIs "human-readable" (ethers v6), alignées sur les contrats ACTUELS
 * (multi-options, noms à jour). On inclut aussi les `error ...` pour qu'ethers
 * décode les reverts en noms lisibles (err.revert.name).
 */

export const FACTORY_ABI = [
  "function backendAddress() view returns (address)",
  "function createChannel(string name, string symbol, uint256 supply, int64 chatId) returns (uint256)",
  "function byChatId(int64 chatId) view returns (tuple(address accessToken, address identityNFT, address governance, address owner, int64 chatId))",
  "function channels(uint256) view returns (address accessToken, address identityNFT, address governance, address owner, int64 chatId)",
  "function channelCount() view returns (uint256)",
  "error ChannelAlreadyExists()",
  "error ChannelUnknown()",
];

export const TOKEN_ABI = [
  "function name() view returns (string)",
  "function ownerOfTheChannel() view returns (address)",
  "function governanceOfTheChannel() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function paused() view returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "error EnforcedPause()",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
];

export const CARD_ABI = [
  "function mint(address to) returns (uint256)",
  "function hasIdentityNFT(address account) view returns (bool)",
  "function addressOfTheUserToIdOfTheNFT(address) view returns (uint256)",
  "error UnhautorizedToMintTheNFT()",
  "error NoAccessTokenFoundOnTheHolder()",
  "error HolderAlreadyHasIdentityNFT()",
  "error Soulbound()",
];

export const GOV_ABI = [
  "function eligible(address account) view returns (bool)",
  "function weight(address account) view returns (uint256)",
  "function received(address) view returns (uint256)",
  "function delegation(address) view returns (address)",
  "function hasVoted(uint256, uint256) view returns (bool)",
  "function delegate(address to)",
  "function createProposal(string text, string[] options, uint64 duration) returns (uint256)",
  "function vote(uint256 id, uint256 option)",
  "function close()",
  "function openProposal() view returns (uint256)",
  "function proposalCount() view returns (uint256)",
  "function proposals(uint256) view returns (string text, uint64 openedAt, uint64 deadline)",
  "function getOptions(uint256 id) view returns (string[])",
  "function getTotalOfVotesForOptions(uint256 id) view returns (uint256[])",
  "function winningOption(uint256 id) view returns (uint256 winner, uint256 votes)",
  "error NotEligible()",
  "error NotOwner()",
  "error AlreadyDelegated()",
  "error ReceivesDelegations()",
  "error ChainForbidden()",
  "error VoteInProgress()",
  "error NoVoteInProgress()",
  "error NotYetClosed()",
  "error DurationTooLong()",
  "error AlreadyVoted()",
  "error AlreadyVotedThisBallot()",
  "error TooFewOptions()",
  "error InvalidOption()",
  "error VoteWeightZero()",
  "error WrongProposal()",
  "error VoteNotOpen()",
];
