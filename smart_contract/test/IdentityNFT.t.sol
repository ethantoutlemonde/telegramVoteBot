// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessToken} from "../src/AccessToken.sol";
import {IdentityNFT} from "../src/IdentityNFT.sol";
import {IERC5192} from "../src/IERC5192.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

// Unit tests for IdentityNFT in isolation: only an AccessToken (needed for
// the "must hold a seat" mint requirement) is deployed alongside it, no
// ChannelFactory/Governance involved.
contract IdentityNFTTest is Test {
    AccessToken token;
    IdentityNFT card;

    address owner = address(0xA0);
    address backend = address(0xBEEF);
    address alice = address(0xA1);
    address bob = address(0xB0);
    address noSeat = address(0xDEAD);

    function setUp() public {
        token = new AccessToken("Seat", "SEAT", 100, owner);
        card = new IdentityNFT(address(token), backend);

        vm.prank(owner);
        token.transfer(alice, 1);
    }

    function test_mint_reverts_if_caller_is_not_backend() public {
        vm.prank(owner);
        vm.expectRevert(IdentityNFT.UnhautorizedToMintTheNFT.selector);
        card.mint(alice);
    }

    function test_mint_reverts_if_holder_has_no_access_token() public {
        vm.prank(backend);
        vm.expectRevert(IdentityNFT.NoAccessTokenFoundOnTheHolder.selector);
        card.mint(noSeat);
    }

    function test_mint_reverts_if_holder_already_has_identity() public {
        vm.startPrank(backend);
        card.mint(alice);
        vm.expectRevert(IdentityNFT.HolderAlreadyHasIdentityNFT.selector);
        card.mint(alice);
        vm.stopPrank();
    }

    // Ids start at 1 (0 means "no card") and increment per holder.
    function test_mint_assigns_sequential_ids_and_records_the_holder() public {
        vm.prank(owner);
        token.transfer(bob, 1);

        vm.startPrank(backend);
        uint256 aliceId = card.mint(alice);
        uint256 bobId = card.mint(bob);
        vm.stopPrank();

        assertEq(aliceId, 1);
        assertEq(bobId, 2);
        assertEq(card.addressOfTheUserToIdOfTheNFT(alice), aliceId);
        assertEq(card.addressOfTheUserToIdOfTheNFT(bob), bobId);
        assertTrue(card.hasIdentityNFT(alice));
        assertFalse(card.hasIdentityNFT(noSeat));
    }

    function test_soulbound_card_cannot_be_transferred() public {
        vm.prank(backend);
        uint256 id = card.mint(alice);

        vm.prank(alice);
        vm.expectRevert(IdentityNFT.Soulbound.selector);
        card.transferFrom(alice, bob, id);
    }

    // approve() itself is untouched by the soulbound override (only _update
    // is guarded), but the resulting approval still cannot move the card.
    function test_approval_does_not_bypass_the_soulbound_lock() public {
        vm.prank(backend);
        uint256 id = card.mint(alice);

        vm.prank(alice);
        card.approve(bob, id); // does not revert: approving is not a transfer

        vm.prank(bob);
        vm.expectRevert(IdentityNFT.Soulbound.selector);
        card.transferFrom(alice, bob, id);
    }

    function test_locked_returns_true_for_an_existing_card() public {
        vm.prank(backend);
        uint256 id = card.mint(alice);

        assertTrue(card.locked(id));
    }

    function test_locked_reverts_for_a_nonexistent_card() public {
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 1));
        card.locked(1);
    }

    function test_supportsInterface_reports_erc5192_and_erc721() public view {
        assertTrue(card.supportsInterface(type(IERC5192).interfaceId));
        assertTrue(card.supportsInterface(type(IERC721).interfaceId));
        assertFalse(card.supportsInterface(bytes4(0xdeadbeef)));
    }
}
