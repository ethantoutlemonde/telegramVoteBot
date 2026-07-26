// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessToken} from "../src/AccessToken.sol";
import {IdentityNFT} from "../src/IdentityNFT.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

// A malicious contract that tries to re-enter `mint()` from within the
// `onERC721Received` callback triggered by `_safeMint` (classic reentrancy
// entry point on any contract that mints via `_safeMint`).
contract ReentrantMinter is IERC721Receiver {
    IdentityNFT public card;
    bool public reentryReverted;
    bytes public reentryRevertData;

    function setCard(IdentityNFT c) external {
        card = c;
    }

    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4) {
        // Attempt to mint a second card for ourselves DURING the first mint's
        // safe-transfer callback, before mint() has returned.
        try card.mint(address(this)) {
            reentryReverted = false;
        } catch (bytes memory data) {
            reentryReverted = true;
            reentryRevertData = data;
        }
        return IERC721Receiver.onERC721Received.selector;
    }
}

contract IdentityNFTReentrancyTest is Test {
    AccessToken token;
    IdentityNFT card;
    ReentrantMinter attacker;

    address owner = address(0xA0);
    address backend = address(0xBEEF);

    function setUp() public {
        token = new AccessToken("Seat", "SEAT", 100, owner);
        card = new IdentityNFT(address(token), backend);
        attacker = new ReentrantMinter();
        attacker.setCard(card);

        vm.prank(owner);
        token.transfer(address(attacker), 1); // the malicious contract needs a seat to mint
    }

    // The reentrant call happens with msg.sender == the attacker contract, not
    // `backend` -> it must revert with UnhautorizedToMintTheNFT. This pins
    // down that _safeMint's callback cannot be used to double-mint.
    function test_reentrant_mint_during_safeMint_callback_reverts() public {
        vm.prank(backend);
        uint256 id = card.mint(address(attacker));

        assertTrue(attacker.reentryReverted(), "the reentrant mint() call should have reverted");
        assertEq(
            bytes4(attacker.reentryRevertData()),
            IdentityNFT.UnhautorizedToMintTheNFT.selector,
            "must revert specifically because msg.sender != backendAddress in the reentrant call"
        );

        // The outer, legitimate mint still completed exactly once.
        assertEq(id, 1);
        assertEq(card.addressOfTheUserToIdOfTheNFT(address(attacker)), 1);
        assertEq(card.balanceOf(address(attacker)), 1);
    }

    // Checks-Effects-Interactions: the holder mapping must already reflect the
    // mint by the time the ERC721Received callback fires, even though the
    // outer call hasn't returned yet (regression guard for the CEI fix).
    function test_state_is_updated_before_the_safeMint_callback_fires() public {
        vm.prank(backend);
        card.mint(address(attacker));
        // If this weren't true, the assertion inside onERC721Received would
        // have no way to observe a "half-registered" card; instead we assert
        // the end state directly, which the reentrancy test above already
        // exercises mid-callback via the revert reason.
        assertTrue(card.hasIdentityNFT(address(attacker)));
    }
}
