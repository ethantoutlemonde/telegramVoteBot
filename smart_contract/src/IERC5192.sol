// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Interface ERC-5192 (jetons "soulbound", incessibles)
/// @notice Standard minimal qui signale à l'extérieur (marketplaces, wallets)
///         qu'un NFT est verrouillé, donc non transférable.
interface IERC5192 {
    /// @dev Émis quand un token devient verrouillé (incessible).
    event Locked(uint256 tokenId);
    /// @dev Émis quand un token devient déverrouillé (transférable).
    event Unlocked(uint256 tokenId);

    /// @notice Renvoie true si le token est verrouillé. Ici : toujours true.
    function locked(uint256 tokenId) external view returns (bool);
}
