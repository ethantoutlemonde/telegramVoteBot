// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {ChannelFactory} from "../src/ChannelFactory.sol";

/// @dev Deploys only the factory. Channels are created afterwards via
///      `createChannel`.
contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address verifier = vm.envAddress("VERIFIER");

        vm.startBroadcast(pk);
        ChannelFactory f = new ChannelFactory(verifier);
        vm.stopBroadcast();

        console.log("FACTORY", address(f));
    }
}
