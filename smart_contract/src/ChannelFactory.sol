// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessToken} from "./AccessToken.sol";
import {IdentityNFT} from "./IdentityNFT.sol";
import {Governance} from "./Governance.sol";

// Channel Factory
contract ChannelFactory {

    struct Channel {
        address accessToken; // le token d'accès
        address identityNFT; // le NFT soulbound
        address governance; // le contrat de vote
        address owner; // l'humain qui a créé le channel
        int64 chatId; // l'id du groupe Telegram (utile pour link back -> smart contract)
    }

    // address du backend autorisé à minter les NFTs
    address public immutable backendAddress;

    Channel[] public channels;

    // id de groupe Telegram => id du channel + 1
    mapping(int64 => uint256) private _byChatId; // chatId => id+1 distinguer "aucun channel" du channel d'id 0.

    error ChannelAlreadyExists();
    error ChannelUnknown();

    event ChannelCreated(
        uint256 indexed id,
        int64 indexed chatId,
        address indexed owner,
        address accessToken,
        address identityNFT,
        address governance
    );

    // constructor
    constructor(address backendAddress_) {
        backendAddress = backendAddress_;
    }

    function createChannel(
        string calldata name,
        string calldata symbol,
        uint256 supply,
        int64 chatId
    ) external returns (uint256 id) {
        if (_byChatId[chatId] != 0) revert ChannelAlreadyExists(); // pas de doublon

        // Create the access token
        AccessToken at = new AccessToken(name, symbol, supply, msg.sender);
        // create the identity NFT
        IdentityNFT inft = new IdentityNFT(address(at), backendAddress);
        // create the governance contractfor the channel
        Governance g = new Governance(address(at), address(inft));
        // link the governance contract to the access token
        at.setGovernance(address(g));

        id = channels.length; // id du channel = index dans le tab
        channels.push(Channel(address(at), address(inft), address(g), msg.sender, chatId));
        _byChatId[chatId] = id + 1; // +1 pour distinguer "aucun channel" du channel d'id 0.

        emit ChannelCreated(id, chatId, msg.sender, address(at), address(inft), address(g));
    }

    // Get a channel by its Telegram chat id
    function byChatId(int64 chatId) external view returns (Channel memory) {
        uint256 channelIdPlus1 = _byChatId[chatId]; // channelRef = id + 1 (0 = inexistant)
        if (channelIdPlus1 == 0) revert ChannelUnknown();
        return channels[channelIdPlus1 - 1];
    }

    // Nombre total de channels créés.
    function channelCount() external view returns (uint256) {
        return channels.length;
    }
}
