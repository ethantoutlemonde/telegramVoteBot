// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ChannelFixture} from "./helpers/ChannelFixture.sol";
import {Governance} from "../src/Governance.sol";

contract GovernanceTest is ChannelFixture {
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

    // --- eligibility -------------------------------------------------

    // Owner holds the bulk of the supply but was never issued an identity card.
    function test_weight_is_zero_without_identity_card() public view {
        assertEq(gov.weight(owner), 0);
    }

    // Eligibility requires a live seat, not just a past mint: losing the
    // token after receiving the soulbound card removes voting weight.
    function test_weight_is_zero_once_the_seat_is_transferred_away() public {
        vm.prank(alice);
        token.transfer(bob, 1);
        assertEq(gov.weight(alice), 0);
    }

    // --- createProposal ------------------------------------------------

    function test_createProposal_reverts_if_caller_is_not_the_channel_owner() public {
        vm.prank(alice);
        vm.expectRevert(Governance.NotOwner.selector);
        gov.createProposal("test", _binary(), 1 days);
    }

    function test_createProposal_reverts_if_duration_exceeds_max() public {
        // MAX_DURATION() is read first so it doesn't consume the single-use prank below.
        uint64 tooLong = gov.MAX_DURATION() + 1;

        vm.prank(owner);
        vm.expectRevert(Governance.DurationTooLong.selector);
        gov.createProposal("test", _binary(), tooLong);
    }

    function test_createProposal_reverts_with_fewer_than_two_options() public {
        string[] memory single = new string[](1);
        single[0] = "Only choice";

        vm.prank(owner);
        vm.expectRevert(Governance.TooFewOptions.selector);
        gov.createProposal("test", single, 1 days);
    }

    function test_createProposal_records_text_options_and_zeroed_totals() public {
        vm.prank(owner);
        uint256 id = gov.createProposal("Adopt the treasury plan?", _binary(), 1 days);

        assertEq(gov.proposalCount(), 1);
        assertEq(gov.getOptions(id).length, 2);
        assertEq(gov.getOptions(id)[0], "Pour");
        assertEq(gov.getTotalOfVotesForOptions(id)[0], 0);
        assertEq(gov.getTotalOfVotesForOptions(id)[1], 0);
    }

    // --- vote ------------------------------------------------------------

    function test_vote_reverts_if_no_ballot_is_open() public {
        vm.prank(alice);
        vm.expectRevert(Governance.VoteNotOpen.selector);
        gov.vote(0, 0);
    }

    function test_vote_reverts_for_a_proposal_that_is_not_the_open_one() public {
        vm.prank(owner);
        gov.createProposal("test", _binary(), 1 days); // opens proposal id 0

        vm.prank(alice);
        vm.expectRevert(Governance.WrongProposal.selector);
        gov.vote(1, 0);
    }

    function test_vote_reverts_for_an_out_of_range_option() public {
        vm.prank(owner);
        uint256 id = gov.createProposal("test", _binary(), 1 days);

        vm.prank(alice);
        vm.expectRevert(Governance.InvalidOption.selector);
        gov.vote(id, 2);
    }

    function test_vote_reverts_for_an_ineligible_voter() public {
        vm.prank(owner);
        uint256 id = gov.createProposal("test", _binary(), 1 days);

        vm.prank(owner); // holds tokens but has no identity card
        vm.expectRevert(Governance.VoteWeightZero.selector);
        gov.vote(id, 0);
    }

    // --- close -----------------------------------------------------------

    function test_close_reverts_if_no_ballot_is_open() public {
        vm.expectRevert(Governance.NoVoteInProgress.selector);
        gov.close();
    }

    function test_close_reverts_before_the_deadline() public {
        vm.prank(owner);
        gov.createProposal("test", _binary(), 1 days);

        vm.expectRevert(Governance.NotYetClosed.selector);
        gov.close();
    }

    // --- winningOption -----------------------------------------------------

    function test_winningOption_returns_the_option_with_most_votes() public {
        string[] memory options = new string[](3);
        options[0] = "A";
        options[1] = "B";
        options[2] = "C";

        vm.prank(owner);
        uint256 id = gov.createProposal("test", options, 1 days);

        vm.prank(alice);
        gov.vote(id, 1); // bob abstains

        (uint256 winner, uint256 votes) = gov.winningOption(id);
        assertEq(winner, 1);
        assertEq(votes, 1);
    }

    // Documented behaviour: on a tie, the lowest option index wins.
    function test_winningOption_ties_favor_the_first_index() public {
        vm.prank(owner);
        uint256 id = gov.createProposal("test", _binary(), 1 days);

        vm.prank(alice);
        gov.vote(id, 0);
        vm.prank(bob);
        gov.vote(id, 1);

        (uint256 winner, uint256 votes) = gov.winningOption(id);
        assertEq(winner, 0);
        assertEq(votes, 1);
    }

    // --- MAX_OPTIONS (anti-DoS) ------------------------------------------
    //
    // Without an upper bound, the owner could create a proposal with a huge
    // options array. `close()` is permissionless and copies the whole tally
    // array into an event -> an unbounded array would make closing the vote
    // prohibitively expensive for whoever calls close(), effectively a denial
    // of service on a function that must stay callable by anyone.

    function _optionsOfLength(uint256 n) internal pure returns (string[] memory o) {
        o = new string[](n);
        for (uint256 i = 0; i < n; i++) {
            o[i] = "x";
        }
    }

    function test_createProposal_reverts_when_options_exceed_MAX_OPTIONS() public {
        string[] memory tooMany = _optionsOfLength(gov.MAX_OPTIONS() + 1);

        vm.prank(owner);
        vm.expectRevert(Governance.TooManyOptions.selector);
        gov.createProposal("test", tooMany, 1 days);
    }

    function test_createProposal_accepts_exactly_MAX_OPTIONS() public {
        string[] memory maxed = _optionsOfLength(gov.MAX_OPTIONS());

        vm.prank(owner);
        uint256 id = gov.createProposal("test", maxed, 1 days);

        assertEq(gov.getOptions(id).length, gov.MAX_OPTIONS());
    }

    // Even at the maximum allowed size, close() must remain affordable for a
    // permissionless caller (regression guard: catches if MAX_OPTIONS were
    // raised without checking the resulting gas cost of close()).
    function test_close_stays_affordable_at_MAX_OPTIONS() public {
        string[] memory maxed = _optionsOfLength(gov.MAX_OPTIONS());

        vm.prank(owner);
        gov.createProposal("test", maxed, 1 days);

        vm.warp(block.timestamp + 1 days + 1);

        uint256 gasBefore = gasleft();
        vm.prank(alice); // permissionless: any random member can close it
        gov.close();
        uint256 gasUsed = gasBefore - gasleft();

        assertLt(gasUsed, 2_000_000, "close() got too expensive at MAX_OPTIONS");
    }
}
