// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

//  Vue minified of Access Token.
interface IAccessToken {
    function balanceOf(address) external view returns (uint256);
    function ownerOfTheChannel() external view returns (address);
    function pause() external;
    function unpause() external;
}

// Vue minified of IdentityNFT.
interface IIdentityNFT {
    function hasIdentityNFT(address) external view returns (bool);
    function addressOfTheUserToIdOfTheNFT(address) external view returns (uint256);
}

// Governance / Vote Gestion
contract Governance {
    IAccessToken public immutable accessToken;
    IIdentityNFT public immutable identityNFT;

    uint64 public constant MAX_DURATION = 7 days;
    uint256 public constant MIN_OPTIONS = 2;
    // Borne le nombre d'options : sans elle, l'owner pourrait créer une
    // proposition avec des milliers d'options, rendant `close()` (qui recopie
    // tout le tableau dans un event) trop coûteuse pour quiconque veut clôturer
    // (close() est permissionless -> ce serait un déni de service).
    uint256 public constant MAX_OPTIONS = 50;

    struct Proposal {
        string text;
        uint64 openedAt;
        uint64 deadline;
        string[] options; // libellés des choix possibles
        uint256[] totalOfvoteForOptions; // total des voix pour options[i]
    }

    Proposal[] public proposals; // Proposal history

    uint256 public openProposal; // 0 = aucun scrutin en cours, sinon id + 1 du scrutin ouvert

    //Delegation
    mapping(address => address) public delegation; // délégant => délégué
    // Vote
    mapping(address => uint256) public received; // délégué => nombre de délégations reçues (poids de vote = 1 + received)
    // Vote tracking (avoi double vote)
    mapping(uint256 => mapping(uint256 => bool)) public hasVoted; // propId => carteId => true si la carte a déjà voté sur cette proposition
    // Vote tracking (pour gérer les délégations)
    mapping(uint256 => mapping(uint256 => uint256)) public voteChoice; // propId => carteId => option choisie (pour ajuster le dépouillement si délégation/révocation)

    // Events
    event ProposalCreated(uint256 indexed id, string text, string[] options, uint64 deadline);
    event ProposalClosed(uint256 indexed id, uint256[] totalOfvoteForOptions);
    event Delegated(address indexed from, address indexed to);
    event VoteCast(uint256 indexed id, address indexed voter, uint256 option, uint256 weight);

    // Errors
    error NotEligible(); // pas de carte et/ou pas de siège
    error NotOwner(); // seul l'owner peut créer une proposition
    error AlreadyDelegated(); // tu as déjà délégué ta voix
    error ReceivesDelegations(); // tu reçois des délégations, tu ne peux pas déléguer
    error ChainForbidden(); // interdit de déléguer à quelqu'un qui a déjà délégué
    error VoteInProgress(); // un scrutin est déjà en cours
    error NoVoteInProgress(); // aucun scrutin en cours
    error NotYetClosed(); // l'échéance n'est pas encore passée
    error DurationTooLong(); // durée > MAX_DURATION
    error AlreadyVoted(); // cette carte a déjà voté sur cette proposition
    error AlreadyVotedThisBallot(); // tu as déjà voté sur le scrutin en cours, délégation interdite
    error TooFewOptions(); // moins de MIN_OPTIONS options fournies
    error TooManyOptions(); // plus de MAX_OPTIONS options fournies (anti-DoS sur close())
    error InvalidOption(); // l'index d'option choisi n'existe pas
    error VoteWeightZero(); // le poids du vote est zéro
    error WrongProposal(); // le scrutin ouvert n'est pas celui sur lequel on tente de voter
    error VoteNotOpen(); // aucun scrutin ouvert

    constructor(address accessToken_, address identityNFT_) {
        accessToken = IAccessToken(accessToken_);
        identityNFT = IIdentityNFT(identityNFT_);
    }

    // Vote eligibility
    function eligible(address account) public view returns (bool) {
        return identityNFT.hasIdentityNFT(account) && accessToken.balanceOf(account) >= 1;
    }

    // Vote weight
    function weight(address account) public view returns (uint256) {
        if (!eligible(account)) return 0; // pas de carte et/ou pas de siège
        if (delegation[account] != address(0)) return 0; // voix déléguée ailleurs
        return 1 + received[account]; // poids = 1 (pour soi) + nombre de délégations reçues
    }

    // Delegation
    function delegate(address delegateTo) external {
        if (!eligible(msg.sender) || !eligible(delegateTo)) revert NotEligible();
        if (delegation[msg.sender] != address(0)) revert AlreadyDelegated();
        if (received[msg.sender] != 0) revert ReceivesDelegations();
        if (delegation[delegateTo] != address(0)) revert ChainForbidden();
        if (openProposal != 0 && hasVoted[openProposal - 1][identityNFT.addressOfTheUserToIdOfTheNFT(msg.sender)]) {
            revert AlreadyVotedThisBallot();
        }

        delegation[msg.sender] = delegateTo; // enregistre la délégation
        received[delegateTo] += 1;
        emit Delegated(msg.sender, delegateTo);

        _addWeightIfDelegateVoted(delegateTo); // if the delegate has already voted on the current proposal
    }

    // if the delegate has already voted on the current proposal, take automatically the same choice
    function _addWeightIfDelegateVoted(address delegateTo) private {
        if (openProposal == 0) return;
        uint256 openId = openProposal - 1; // get the real id proposal
        uint256 delegateIdCard = identityNFT.addressOfTheUserToIdOfTheNFT(delegateTo); // get the card id of the delegate
        if (!hasVoted[openId][delegateIdCard]) return; // if the delegate has not voted yet return;

        uint256 option = voteChoice[openId][delegateIdCard]; // get the option chosen by the delegate
        proposals[openId].totalOfvoteForOptions[option] += 1; // add the weight of the delegator
    }

    // Create a vote
    function createProposal(string calldata text, string[] calldata options, uint64 duration)
        external
        returns (uint256 id)
    {
        if (msg.sender != accessToken.ownerOfTheChannel()) revert NotOwner();
        if (openProposal != 0) revert VoteInProgress(); // un seul vote à la fois
        if (duration > MAX_DURATION) revert DurationTooLong();
        if (options.length < MIN_OPTIONS) revert TooFewOptions();
        if (options.length > MAX_OPTIONS) revert TooManyOptions();

        uint64 endVote = uint64(block.timestamp) + duration;

        id = proposals.length; // le prochain index libre
        proposals.push(); // pousse une proposition vide
        Proposal storage p = proposals[id];
        p.text = text;
        p.openedAt = uint64(block.timestamp);
        p.deadline = endVote;
        for (uint256 i = 0; i < options.length; i++) {
            p.options.push(options[i]);
            p.totalOfvoteForOptions.push(0);
        }

        openProposal = id + 1; // marque le scrutin comme ouvert
        accessToken.pause(); // gèle les erc20

        emit ProposalCreated(id, text, p.options, endVote);
    }

    // Vote
    function vote(uint256 id, uint256 option) external {
        if (openProposal == 0) revert VoteNotOpen(); // bon scrutin = id + 1
        if (openProposal != id + 1) revert WrongProposal(); // bon scrutin = id + 1
        if (option >= proposals[id].options.length) revert InvalidOption();

        uint256 weightVoteOfTheSender = weight(msg.sender);
        if (weightVoteOfTheSender == 0) revert VoteWeightZero();

        uint256 idIdentityNFT = identityNFT.addressOfTheUserToIdOfTheNFT(msg.sender); // get the card id of the voter
        if (hasVoted[id][idIdentityNFT]) revert AlreadyVoted();
        hasVoted[id][idIdentityNFT] = true;
        voteChoice[id][idIdentityNFT] = option; // enregistre l'option du vote

        proposals[id].totalOfvoteForOptions[option] += weightVoteOfTheSender; // dépouille le vote

        emit VoteCast(id, msg.sender, option, weightVoteOfTheSender);
    }

    // Close a vote
    function close() external {
        if (openProposal == 0) revert NoVoteInProgress();
        uint256 proposalId = openProposal - 1; // openProposal = id + 1 -> on repasse en id réel

        Proposal storage proposalToClose = proposals[proposalId];
        if (block.timestamp <= proposalToClose.deadline) revert NotYetClosed();

        openProposal = 0; // plus de vote ouvert
        accessToken.unpause();

        emit ProposalClosed(proposalId, proposalToClose.totalOfvoteForOptions);
    }

    // return hostorical proposals count
    function proposalCount() external view returns (uint256) {
        return proposals.length;
    }

    /// Get the options of a proposal
    function getOptions(uint256 id) external view returns (string[] memory) {
        return proposals[id].options;
    }

    // Get the total of votes for a proposal
    function getTotalOfVotesForOptions(uint256 id) external view returns (uint256[] memory) {
        return proposals[id].totalOfvoteForOptions;
    }

    // Get the winning option of a proposal si match nul, le premier index est renvoyé
    function winningOption(uint256 id) external view returns (uint256 winner, uint256 votes) {
        uint256[] storage t = proposals[id].totalOfvoteForOptions;
        for (uint256 i = 0; i < t.length; i++) {
            if (t[i] <= votes) continue; // pas mieux que le meilleur courant -> on saute
            votes = t[i];
            winner = i;
        }
    }
}
