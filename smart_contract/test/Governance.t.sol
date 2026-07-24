// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ChannelFactory} from "../src/ChannelFactory.sol";
import {AccessToken} from "../src/AccessToken.sol";
import {IdentityNFT} from "../src/IdentityNFT.sol";
import {Governance} from "../src/Governance.sol";

contract GovernanceTest is Test {
    ChannelFactory factory;
    AccessToken token;
    IdentityNFT card;
    Governance gov;

    address verifier = address(0xBEEF);
    address owner = address(0xA0);
    address alice = address(0xA1);
    address bob = address(0xB0);

    function setUp() public {
        factory = new ChannelFactory(verifier);

        vm.prank(owner);
        factory.createChannel("Seat Test", "SEAT", 100, -1001234567890);

        ChannelFactory.Channel memory ch = factory.byChatId(-1001234567890);
        token = AccessToken(ch.accessToken);
        card = IdentityNFT(ch.identityNFT);
        gov = Governance(ch.governance);

        vm.startPrank(owner);
        token.transfer(alice, 1);
        token.transfer(bob, 1);
        vm.stopPrank();

        vm.startPrank(verifier);
        card.mint(alice);
        card.mint(bob);
        vm.stopPrank();
    }

    // Options binaires : index 0 = "Pour", index 1 = "Contre".
    function _binary() internal pure returns (string[] memory o) {
        o = new string[](2);
        o[0] = "Pour";
        o[1] = "Contre";
    }

    function test_factory_wires_governance() public view {
        assertEq(token.governanceOfTheChannel(), address(gov));
    }

    function test_no_card_without_access_token() public {
        vm.prank(verifier);
        vm.expectRevert(IdentityNFT.NoAccessTokenFoundOnTheHolder.selector);
        card.mint(address(0xDEAD));
    }

    function test_card_is_soulbound() public {
        uint256 id = card.addressOfTheUserToIdOfTheNFT(alice);
        vm.prank(alice);
        vm.expectRevert(IdentityNFT.Soulbound.selector);
        card.transferFrom(alice, bob, id);
    }

    function test_holding_more_seats_is_still_one_vote() public {
        vm.prank(owner);
        token.transfer(alice, 50);
        assertEq(gov.weight(alice), 1);
    }

    function test_weight_with_delegation() public {
        vm.prank(alice);
        gov.delegate(bob);
        assertEq(gov.weight(alice), 0);
        assertEq(gov.weight(bob), 2);
    }

    function test_ballot_pauses_transfers() public {
        vm.prank(owner);
        gov.createProposal("test", _binary(), 1 days);

        vm.prank(alice);
        vm.expectRevert(); // EnforcedPause
        token.transfer(bob, 1);
    }

    function test_no_two_simultaneous_ballots() public {
        vm.startPrank(owner);
        gov.createProposal("A", _binary(), 1 days);
        vm.expectRevert(Governance.VoteInProgress.selector);
        gov.createProposal("B", _binary(), 1 days);
        vm.stopPrank();
    }

    function test_close_unpauses() public {
        vm.prank(owner);
        gov.createProposal("test", _binary(), 1 days);

        vm.warp(block.timestamp + 2 days);
        gov.close(); // permissionless

        assertEq(gov.openProposal(), 0);
        vm.prank(alice);
        token.transfer(bob, 1); // no longer reverts
    }

    function test_no_double_vote() public {
        vm.prank(owner);
        uint256 id = gov.createProposal("test", _binary(), 1 days);

        vm.startPrank(alice);
        gov.vote(id, 0);
        vm.expectRevert(Governance.AlreadyVoted.selector);
        gov.vote(id, 0);
        vm.stopPrank();
    }
}
