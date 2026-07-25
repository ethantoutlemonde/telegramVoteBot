// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ChannelFixture} from "./helpers/ChannelFixture.sol";
import {Governance} from "../src/Governance.sol";

// Validity rules of delegate() itself (eligibility, one-shot, no chains).
// Timing interactions between delegation and an in-progress ballot are
// covered separately in DelegationTiming.t.sol.
contract GovernanceDelegationTest is ChannelFixture {
    address carol = address(0xC1);
    address noSeat = address(0xDEAD);

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        token.transfer(carol, 1);
        vm.prank(verifier);
        card.mint(carol);
    }

    function test_delegate_reverts_if_delegator_is_not_eligible() public {
        vm.prank(noSeat);
        vm.expectRevert(Governance.NotEligible.selector);
        gov.delegate(bob);
    }

    function test_delegate_reverts_if_target_is_not_eligible() public {
        vm.prank(alice);
        vm.expectRevert(Governance.NotEligible.selector);
        gov.delegate(noSeat);
    }

    function test_delegate_reverts_on_second_delegation() public {
        vm.startPrank(alice);
        gov.delegate(bob);
        vm.expectRevert(Governance.AlreadyDelegated.selector);
        gov.delegate(carol);
        vm.stopPrank();
    }

    // A delegate who is already carrying delegated weight cannot pass it on.
    function test_delegate_reverts_if_caller_already_received_delegations() public {
        vm.prank(alice);
        gov.delegate(bob); // bob now holds a delegation

        vm.prank(bob);
        vm.expectRevert(Governance.ReceivesDelegations.selector);
        gov.delegate(carol);
    }

    // Delegating to someone who has themselves delegated away would form a
    // chain; the contract forbids it outright.
    function test_delegate_reverts_if_target_has_already_delegated() public {
        vm.prank(alice);
        gov.delegate(bob);

        vm.prank(carol);
        vm.expectRevert(Governance.ChainForbidden.selector);
        gov.delegate(alice);
    }

    function test_delegate_emits_event_and_credits_the_delegate_weight() public {
        vm.expectEmit(true, true, false, false);
        emit Governance.Delegated(alice, bob);

        vm.prank(alice);
        gov.delegate(bob);

        assertEq(gov.delegation(alice), bob);
        assertEq(gov.received(bob), 1);
        assertEq(gov.weight(bob), 2);
    }

    // Not blocked by the contract: delegating to yourself is a no-op that
    // simply forfeits your own weight, since weight() treats any non-zero
    // delegation record as "voice given away".
    function test_self_delegation_zeroes_own_weight() public {
        vm.prank(alice);
        gov.delegate(alice);

        assertEq(gov.weight(alice), 0);
    }
}
