// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {ChannelFactory} from "../src/ChannelFactory.sol";
import {AccessToken} from "../src/AccessToken.sol";
import {IdentityNFT} from "../src/IdentityNFT.sol";
import {Governance} from "../src/Governance.sol";

contract DelegationTimingTest is Test {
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

    // Voix "Pour" (option 0) de la proposition `id`.
    function _for(uint256 id) internal view returns (uint256) {
        return gov.getTotalOfVotesForOptions(id)[0];
    }

    // CAS A : Alice délègue AVANT que Bob vote -> le poids d'Alice passe sur Bob.
    function test_A_delegate_before_vote_includes_weight() public {
        vm.prank(owner);
        uint256 id = gov.createProposal("A", _binary(), 1 days);

        vm.prank(alice);
        gov.delegate(bob); // délégation pendant le scrutin (autorisée)

        vm.prank(bob);
        gov.vote(id, 0); // poids attendu = 2 (Bob + Alice)

        console.log("CAS A - forVotes:", _for(id));
        assertEq(_for(id), 2);
    }

    // CAS B : Alice délègue APRES que Bob a voté -> sa voix est ajoutée
    // rétroactivement dans le sens de Bob. B fonctionne désormais.
    function test_B_delegate_after_vote_is_applied() public {
        vm.prank(owner);
        uint256 id = gov.createProposal("B", _binary(), 1 days);

        vm.prank(bob);
        gov.vote(id, 0); // Bob vote pour, poids 1 -> forVotes = 1

        vm.prank(alice);
        gov.delegate(bob); // rétroactif : +1 pour -> forVotes = 2

        console.log("CAS B - forVotes:", _for(id));
        assertEq(_for(id), 2); // la voix d'Alice compte bien
    }

    // CAS C : Alice vote elle-même PUIS tente de déléguer -> interdit.
    function test_C_delegate_after_self_vote_reverts() public {
        vm.prank(owner);
        uint256 id = gov.createProposal("C", _binary(), 1 days);

        vm.prank(alice);
        gov.vote(id, 0); // Alice vote directement -> forVotes = 1

        vm.prank(alice);
        vm.expectRevert(Governance.AlreadyVotedThisBallot.selector);
        gov.delegate(bob); // bloqué : pas de double comptage

        console.log("CAS C - forVotes:", _for(id));
        assertEq(_for(id), 1);
    }
}
