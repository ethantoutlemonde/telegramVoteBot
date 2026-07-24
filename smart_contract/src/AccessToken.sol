// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Pausable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Pausable.sol";

// AccessToken
contract AccessToken is ERC20, ERC20Pausable {

    address public immutable ownerOfTheChannel;
    address private immutable _factoryOfTheChannel;
    address public governanceOfTheChannel;

    error UnauthorizedToConfigureGovernance();
    error NotAuthorizedToFreezeTheContract();
    error NotAuthorizedToUnfreezeTheContract();
    error GovernanceAlreadyConfigured();

    constructor(
        string memory nameOfTheAccessToken,
        string memory symbolOfTheAccessToken,
        uint256 supplyOfTheAccessToken,
        address owner
    ) ERC20(nameOfTheAccessToken, symbolOfTheAccessToken) {
        ownerOfTheChannel = owner;
        _factoryOfTheChannel = msg.sender;
        _mint(owner, supplyOfTheAccessToken);
    }

    // Overide de decimals() => droits non divisibles
    function decimals() public pure override returns (uint8) {
        return 0;
    }

    // Configure l'adresse du contrat Governance. Réservé au contrat Factory.
    function setGovernance(address governanceAdress) external {
        if (msg.sender != _factoryOfTheChannel) revert UnauthorizedToConfigureGovernance(); // factory only
        if (governanceOfTheChannel != address(0)) revert GovernanceAlreadyConfigured(); // only once
        governanceOfTheChannel = governanceAdress;
    }

    // Gèle le contrat. Réservé au contrat Governance.
    function pause() external {
        if (msg.sender != governanceOfTheChannel) revert NotAuthorizedToFreezeTheContract();
        _pause();
    }

    // Débloque le contrat. Réservé au contrat Governance.
    function unpause() external {
        if (msg.sender != governanceOfTheChannel) revert NotAuthorizedToUnfreezeTheContract();
        _unpause();
    }

    // Override de _update() pour bloquer les transferts si le contrat est en pause.
    function _update(address from, address to, uint256 value) internal override(ERC20, ERC20Pausable)
    {
        super._update(from, to, value); // appelle ERC20Pausable._update() qui bloque si le contrat est en pause plutot que ERC20._update() qui ne bloque pas.
    }
}
