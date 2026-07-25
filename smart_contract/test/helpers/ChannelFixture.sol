// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ChannelFactory} from "../../src/ChannelFactory.sol";
import {AccessToken} from "../../src/AccessToken.sol";
import {IdentityNFT} from "../../src/IdentityNFT.sol";
import {Governance} from "../../src/Governance.sol";

// Shared fixture for Governance-focused suites: one channel with two
// eligible voters (alice, bob), each holding a seat and an identity card.
// Centralizing this here avoids re-deploying the same wiring in every file.
abstract contract ChannelFixture is Test {
    ChannelFactory factory;
    AccessToken token;
    IdentityNFT card;
    Governance gov;

    address verifier = address(0xBEEF);
    address owner = address(0xA0);
    address alice = address(0xA1);
    address bob = address(0xB0);

    function setUp() public virtual {
        factory = new ChannelFactory(verifier);

        vm.prank(owner);
        factory.createChannel("Seat", "SEAT", 100, -100);

        ChannelFactory.Channel memory ch = factory.byChatId(-100);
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
}
