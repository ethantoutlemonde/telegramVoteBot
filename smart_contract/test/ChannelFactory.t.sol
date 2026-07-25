// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ChannelFactory} from "../src/ChannelFactory.sol";
import {AccessToken} from "../src/AccessToken.sol";
import {IdentityNFT} from "../src/IdentityNFT.sol";
import {Governance} from "../src/Governance.sol";

contract ChannelFactoryTest is Test {
    ChannelFactory factory;

    address verifier = address(0xBEEF);
    address owner = address(0xA0);

    function setUp() public {
        factory = new ChannelFactory(verifier);
    }

    function test_createChannel_deploys_and_wires_the_three_contracts() public {
        vm.prank(owner);
        uint256 id = factory.createChannel("Seat", "SEAT", 100, -100);

        ChannelFactory.Channel memory ch = factory.byChatId(-100);
        AccessToken at = AccessToken(ch.accessToken);
        IdentityNFT inft = IdentityNFT(ch.identityNFT);
        Governance gov = Governance(ch.governance);

        assertEq(id, 0);
        assertEq(ch.owner, owner);
        assertEq(ch.chatId, -100);

        // Cross-references between the three freshly deployed contracts.
        assertEq(at.ownerOfTheChannel(), owner);
        assertEq(at.governanceOfTheChannel(), address(gov));
        assertEq(address(inft.accessToken()), address(at));
        assertEq(inft.backendAddress(), verifier);
        assertEq(address(gov.accessToken()), address(at));
        assertEq(address(gov.identityNFT()), address(inft));
    }

    // The caller of createChannel becomes the channel owner, never the factory itself.
    function test_createChannel_owner_is_the_caller_not_the_factory() public {
        vm.prank(owner);
        factory.createChannel("Seat", "SEAT", 100, -100);

        ChannelFactory.Channel memory ch = factory.byChatId(-100);
        assertEq(AccessToken(ch.accessToken).ownerOfTheChannel(), owner);
        assertTrue(AccessToken(ch.accessToken).ownerOfTheChannel() != address(factory));
    }

    function test_createChannel_ids_are_sequential() public {
        vm.startPrank(owner);
        uint256 firstId = factory.createChannel("A", "A", 100, -1);
        uint256 secondId = factory.createChannel("B", "B", 100, -2);
        vm.stopPrank();

        assertEq(firstId, 0);
        assertEq(secondId, 1);
        assertEq(factory.channelCount(), 2);
    }

    function test_createChannel_reverts_on_duplicate_chatId() public {
        vm.startPrank(owner);
        factory.createChannel("A", "A", 100, -100);

        vm.expectRevert(ChannelFactory.ChannelAlreadyExists.selector);
        factory.createChannel("B", "B", 100, -100);
        vm.stopPrank();
    }

    function test_createChannel_emits_ChannelCreated() public {
        vm.expectEmit(true, true, true, false);
        emit ChannelFactory.ChannelCreated(0, -100, owner, address(0), address(0), address(0));

        vm.prank(owner);
        factory.createChannel("Seat", "SEAT", 100, -100);
    }

    function test_byChatId_reverts_for_unknown_chatId() public {
        vm.expectRevert(ChannelFactory.ChannelUnknown.selector);
        factory.byChatId(-999);
    }

    // chatId 0 and channel id 0 are the two edge cases of the "id + 1" sentinel
    // trick used to distinguish an unset mapping entry from the first channel.
    function test_byChatId_resolves_the_zero_chatId_and_zero_id_edge_case() public {
        vm.expectRevert(ChannelFactory.ChannelUnknown.selector);
        factory.byChatId(0);

        vm.prank(owner);
        factory.createChannel("Seat", "SEAT", 100, 0);

        ChannelFactory.Channel memory ch = factory.byChatId(0);
        assertEq(ch.chatId, 0);
        assertEq(ch.owner, owner);
    }
}
