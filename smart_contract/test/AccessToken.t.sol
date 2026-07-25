// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessToken} from "../src/AccessToken.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

// Unit tests for AccessToken in isolation: the test contract itself plays
// the role of the factory (it is the one calling `new AccessToken(...)`),
// so no ChannelFactory/Governance deployment is needed to exercise the
// access-control rules below.
contract AccessTokenTest is Test {
    AccessToken token;

    address owner = address(0xA0);
    address governance = address(0xC0);
    address stranger = address(0xBAD);

    uint256 constant SUPPLY = 100;

    function setUp() public {
        token = new AccessToken("Seat", "SEAT", SUPPLY, owner);
    }

    function test_constructor_mints_supply_to_owner() public view {
        assertEq(token.totalSupply(), SUPPLY);
        assertEq(token.balanceOf(owner), SUPPLY);
        assertEq(token.ownerOfTheChannel(), owner);
    }

    // Seats are voting rights, not fungible currency: they must not be divisible.
    function test_decimals_is_zero() public view {
        assertEq(token.decimals(), 0);
    }

    function test_setGovernance_reverts_if_caller_is_not_factory() public {
        vm.prank(stranger);
        vm.expectRevert(AccessToken.UnauthorizedToConfigureGovernance.selector);
        token.setGovernance(governance);
    }

    function test_setGovernance_reverts_if_already_configured() public {
        token.setGovernance(governance); // called by this test contract, the factory

        vm.expectRevert(AccessToken.GovernanceAlreadyConfigured.selector);
        token.setGovernance(address(0xC1));
    }

    function test_pause_reverts_if_caller_is_not_governance() public {
        token.setGovernance(governance);

        vm.prank(owner);
        vm.expectRevert(AccessToken.NotAuthorizedToFreezeTheContract.selector);
        token.pause();
    }

    function test_unpause_reverts_if_caller_is_not_governance() public {
        token.setGovernance(governance);
        vm.prank(governance);
        token.pause();

        vm.prank(owner);
        vm.expectRevert(AccessToken.NotAuthorizedToUnfreezeTheContract.selector);
        token.unpause();
    }

    function test_pause_blocks_transfers_until_unpaused() public {
        token.setGovernance(governance);

        vm.prank(governance);
        token.pause();

        vm.prank(owner);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        token.transfer(stranger, 1);

        vm.prank(governance);
        token.unpause();

        vm.prank(owner);
        token.transfer(stranger, 1); // no longer reverts
        assertEq(token.balanceOf(stranger), 1);
    }
}
