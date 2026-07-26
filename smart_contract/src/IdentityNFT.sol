// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC5192} from "./IERC5192.sol";

// IdentityNFT
contract IdentityNFT is ERC721, IERC5192 {
    IERC20 public immutable accessToken; // Access token associé
    address public immutable backendAddress; // Seul autorisé à minter les NFTs
    uint256 private _nextIdentityNFTIdToMint = 1; // Start à 1 pour que 0 = no NFT

    mapping(address => uint256) public addressOfTheUserToIdOfTheNFT; // Renvoie l'id de la carte d'un candidat or 0 s'il n'en a pas.

    error UnhautorizedToMintTheNFT();
    error NoAccessTokenFoundOnTheHolder();
    error HolderAlreadyHasIdentityNFT();
    error NotAuthorized();
    error Soulbound();

    constructor(address addressOfAccessToken, address addressOfBackend) ERC721("ProofOfIdentity", "POI") {
        accessToken = IERC20(addressOfAccessToken);
        backendAddress = addressOfBackend;
    }

    // Mint NFT in the wallet => only backend + cunditions
    function mint(address to) external returns (uint256) {
        if (msg.sender != backendAddress) revert UnhautorizedToMintTheNFT();
        if (accessToken.balanceOf(to) == 0) revert NoAccessTokenFoundOnTheHolder();
        if (addressOfTheUserToIdOfTheNFT[to] != 0) revert HolderAlreadyHasIdentityNFT();

        uint256 id = _nextIdentityNFTIdToMint++; // attribue l'id courant => incremente
        addressOfTheUserToIdOfTheNFT[to] = id; // enregistre l'id du NFT pour le holder
        _safeMint(to, id); // _safeMint = check if the receiver is a contract and if it can handle ERC721 tokens sinon revert
        emit Locked(id); // signale que le NFT est verrouillée (ERC-5192)
        return id;
    }

    // Check if the user has an IdentityNFT
    function hasIdentityNFT(address account) external view returns (bool) {
        return addressOfTheUserToIdOfTheNFT[account] != 0;
    }

    // Check if the NFT is locked (soulbound)
    function locked(uint256 identityNFTiD) external view returns (bool) {
        _requireOwned(identityNFTiD); // check if the tokenId exists
        return true;
    }

    // Override de _update() pour bloquer les transferts (soulbound)
    function _update(address to, uint256 identityNFTiD, address auth) internal override returns (address) {
        address from = _ownerOf(identityNFTiD);
        if (from != address(0) && to != address(0)) revert Soulbound();
        return super._update(to, identityNFTiD, auth);
    }

    // Check if contract supports ERC-5192 interface
    function supportsInterface(bytes4 id) public view override(ERC721) returns (bool) {
        return id == type(IERC5192).interfaceId || super.supportsInterface(id);
    }
}
