// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AevumPayeeRegistry
/// @notice ERC-8004-aligned Confirmation of Payee (CoP) registry for QDay Aevum Testnet (Chain 44005).
/// @dev Resolves recipient addresses against canonical normalized legal names before tUSD8 settlement.
contract AevumPayeeRegistry {
    enum MatchStatus {
        UNREGISTERED,
        MATCH,
        NAME_MISMATCH,
        REVOKED
    }

    struct PayeeRecord {
        uint256 agentId;
        address payee;
        bytes32 normalizedNameHash;
        string legalName;
        string domain;
        string metadataURI;
        bool verified;
        bool revoked;
        uint64 registeredAt;
        uint64 updatedAt;
    }

    address public owner;
    uint256 public nextAgentId = 1;

    mapping(address => PayeeRecord) private _records;
    mapping(uint256 => address) public agentIdToPayee;
    mapping(address => bool) public verifiers;

    error Unauthorized();
    error InvalidAddress();
    error EmptyLegalName();
    error AlreadyRegistered(address payee);
    error NotRegistered(address payee);

    event VerifierUpdated(address indexed verifier, bool allowed);
    event PayeeRegistered(
        uint256 indexed agentId,
        address indexed payee,
        bytes32 indexed normalizedNameHash,
        string legalName,
        string domain
    );
    event PayeeVerified(uint256 indexed agentId, address indexed payee, address indexed verifier);
    event PayeeRevoked(uint256 indexed agentId, address indexed payee, string reason);
    event PayeeMetadataUpdated(uint256 indexed agentId, address indexed payee, string metadataURI);

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyVerifier() {
        if (msg.sender != owner && !verifiers[msg.sender]) revert Unauthorized();
        _;
    }

    constructor() {
        owner = msg.sender;
        verifiers[msg.sender] = true;
        emit VerifierUpdated(msg.sender, true);
    }

    function setVerifier(address verifier, bool allowed) external onlyOwner {
        if (verifier == address(0)) revert InvalidAddress();
        verifiers[verifier] = allowed;
        emit VerifierUpdated(verifier, allowed);
    }

    /// @notice Register a payee identity in the ERC-8004 Confirmation of Payee directory.
    /// @param payee The recipient EVM address.
    /// @param legalName Canonical human-readable legal or merchant name.
    /// @param domain Verified organization domain (e.g. "acme-supply.example").
    /// @param metadataURI Off-chain ERC-8004 agent/entity card URI (IPFS or HTTPS).
    /// @param normalizedNameHash Keccak256 hash of lowercased, whitespace-collapsed legalName.
    function registerPayee(
        address payee,
        string calldata legalName,
        string calldata domain,
        string calldata metadataURI,
        bytes32 normalizedNameHash
    ) external onlyVerifier returns (uint256 agentId) {
        if (payee == address(0)) revert InvalidAddress();
        if (bytes(legalName).length == 0 || normalizedNameHash == bytes32(0)) revert EmptyLegalName();
        if (_records[payee].agentId != 0) revert AlreadyRegistered(payee);

        agentId = nextAgentId++;
        uint64 nowTs = uint64(block.timestamp);

        _records[payee] = PayeeRecord({
            agentId: agentId,
            payee: payee,
            normalizedNameHash: normalizedNameHash,
            legalName: legalName,
            domain: domain,
            metadataURI: metadataURI,
            verified: true,
            revoked: false,
            registeredAt: nowTs,
            updatedAt: nowTs
        });
        agentIdToPayee[agentId] = payee;

        emit PayeeRegistered(agentId, payee, normalizedNameHash, legalName, domain);
        emit PayeeVerified(agentId, payee, msg.sender);
    }

    function updatePayeeMetadata(address payee, string calldata metadataURI) external onlyVerifier {
        PayeeRecord storage rec = _records[payee];
        if (rec.agentId == 0) revert NotRegistered(payee);
        rec.metadataURI = metadataURI;
        rec.updatedAt = uint64(block.timestamp);
        emit PayeeMetadataUpdated(rec.agentId, payee, metadataURI);
    }

    function revokePayee(address payee, string calldata reason) external onlyVerifier {
        PayeeRecord storage rec = _records[payee];
        if (rec.agentId == 0) revert NotRegistered(payee);
        rec.revoked = true;
        rec.verified = false;
        rec.updatedAt = uint64(block.timestamp);
        emit PayeeRevoked(rec.agentId, payee, reason);
    }

    function getPayee(address payee) external view returns (PayeeRecord memory) {
        return _records[payee];
    }

    /// @notice Pre-flight Confirmation of Payee check used by UIs, AI agents, and the payment vault.
    function preflightCheck(
        address payee,
        bytes32 expectedNormalizedNameHash
    )
        external
        view
        returns (bool ok, MatchStatus status, uint256 agentId, string memory legalName, string memory domain)
    {
        PayeeRecord storage rec = _records[payee];
        if (rec.agentId == 0) {
            return (false, MatchStatus.UNREGISTERED, 0, "", "");
        }
        if (rec.revoked || !rec.verified) {
            return (false, MatchStatus.REVOKED, rec.agentId, rec.legalName, rec.domain);
        }
        if (rec.normalizedNameHash != expectedNormalizedNameHash) {
            return (false, MatchStatus.NAME_MISMATCH, rec.agentId, rec.legalName, rec.domain);
        }
        return (true, MatchStatus.MATCH, rec.agentId, rec.legalName, rec.domain);
    }

    function isVerifiedPayee(address payee, bytes32 expectedNormalizedNameHash) external view returns (bool) {
        PayeeRecord storage rec = _records[payee];
        return (
            rec.agentId != 0 &&
            rec.verified &&
            !rec.revoked &&
            rec.normalizedNameHash == expectedNormalizedNameHash
        );
    }
}
