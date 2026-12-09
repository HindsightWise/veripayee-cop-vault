// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./AevumPayeeRegistry.sol";

interface IERC20Minimal {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
    function balanceOf(address account) external view returns (uint256);
    function decimals() external view returns (uint8);
}

/// @title AevumScopedPaymentVault
/// @notice Non-custodial tUSD8 payment vault enforcing ERC-8004 Confirmation of Payee + least-privilege agent sessions.
/// @dev Designed for QDay Aevum Testnet (Chain 44005) with tUSD8 (0x456569838f1d43009A91ebA4263147Afd7233483).
contract AevumScopedPaymentVault {
    struct AgentSession {
        address agent;
        uint256 perTxCap;
        uint256 totalBudgetCap;
        uint256 spent;
        uint64 expiresAt;
        bool active;
        bool revoked;
        string label;
    }

    struct SettlementReceipt {
        bytes32 invoiceId;
        bytes32 sessionId;
        address executor;
        address payee;
        uint256 payeeAgentId;
        uint256 amount;
        uint64 settledAt;
        string memo;
    }

    address public immutable owner;
    IERC20Minimal public immutable token;
    AevumPayeeRegistry public immutable registry;

    bool public paused;
    uint256 private _locked = 1;
    uint256 public totalSettledVolume;
    uint256 public totalSettlementCount;

    mapping(bytes32 => AgentSession) public sessions;
    mapping(bytes32 => bool) public settledInvoices;
    mapping(bytes32 => SettlementReceipt) public receipts;

    error Unauthorized();
    error VaultPaused();
    error ReentrancyBlocked();
    error InvalidAddress();
    error InvalidAmount();
    error InvalidExpiry();
    error SessionAlreadyExists(bytes32 sessionId);
    error SessionInactive(bytes32 sessionId);
    error SessionExpired(bytes32 sessionId, uint64 expiresAt);
    error PerTxCapExceeded(uint256 requested, uint256 perTxCap);
    error TotalBudgetExceeded(uint256 requested, uint256 remaining);
    error PayeeVerificationFailed(address payee, AevumPayeeRegistry.MatchStatus status);
    error InvoiceAlreadySettled(bytes32 invoiceId);
    error TokenTransferFailed();

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event PauseToggled(bool paused);
    event SessionCreated(
        bytes32 indexed sessionId,
        address indexed agent,
        uint256 perTxCap,
        uint256 totalBudgetCap,
        uint64 expiresAt,
        string label
    );
    event SessionRevoked(bytes32 indexed sessionId, address indexed agent);
    event InvoiceSettled(
        bytes32 indexed invoiceId,
        bytes32 indexed sessionId,
        address indexed payee,
        uint256 payeeAgentId,
        address executor,
        uint256 amount,
        string memo
    );

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert VaultPaused();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert ReentrancyBlocked();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address tokenAddress, address registryAddress) {
        if (tokenAddress == address(0) || registryAddress == address(0)) revert InvalidAddress();
        owner = msg.sender;
        token = IERC20Minimal(tokenAddress);
        registry = AevumPayeeRegistry(registryAddress);
    }

    struct Eip3009Authorization {
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    function deposit(uint256 amount) external whenNotPaused nonReentrant {
        if (amount == 0) revert InvalidAmount();
        bool ok = token.transferFrom(msg.sender, address(this), amount);
        if (!ok) revert TokenTransferFailed();
        emit Deposited(msg.sender, amount);
    }

    function _verifyCoP(
        address payee,
        bytes32 expectedNormalizedNameHash
    ) private view returns (uint256 payeeAgentId) {
        (bool copOk, AevumPayeeRegistry.MatchStatus status, uint256 agentId, , ) = registry.preflightCheck(
            payee,
            expectedNormalizedNameHash
        );
        if (!copOk) {
            revert PayeeVerificationFailed(payee, status);
        }
        return agentId;
    }

    function _pullViaAuthorization(
        address from,
        uint256 amount,
        Eip3009Authorization calldata auth
    ) private {
        uint256 beforeBal = token.balanceOf(address(this));
        token.receiveWithAuthorization(
            from,
            address(this),
            amount,
            auth.validAfter,
            auth.validBefore,
            auth.nonce,
            auth.v,
            auth.r,
            auth.s
        );
        if (token.balanceOf(address(this)) - beforeBal != amount) revert TokenTransferFailed();
    }

    function _recordDirectReceipt(
        bytes32 invoiceId,
        address executor,
        address payee,
        uint256 payeeAgentId,
        uint256 amount,
        string calldata memo
    ) private {
        settledInvoices[invoiceId] = true;
        totalSettledVolume += amount;
        totalSettlementCount += 1;
        receipts[invoiceId] = SettlementReceipt({
            invoiceId: invoiceId,
            sessionId: bytes32(0),
            executor: executor,
            payee: payee,
            payeeAgentId: payeeAgentId,
            amount: amount,
            settledAt: uint64(block.timestamp),
            memo: memo
        });
    }

    function _emitDirectSettled(
        bytes32 invoiceId,
        address payer,
        address payee,
        uint256 payeeAgentId,
        uint256 amount,
        string calldata memo
    ) private {
        emit InvoiceSettled(invoiceId, bytes32(0), payee, payeeAgentId, payer, amount, memo);
    }

    /// @notice Deposit tUSD8 into the vault via an EIP-3009 receiveWithAuthorization signature.
    function depositWithAuthorization(
        address from,
        uint256 amount,
        Eip3009Authorization calldata auth
    ) external whenNotPaused nonReentrant {
        if (from == address(0)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();
        _pullViaAuthorization(from, amount, auth);
        emit Deposited(from, amount);
    }

    /// @notice Atomically pull payer tUSD8 via EIP-3009 and settle after on-chain Confirmation of Payee verification.
    function settleWithAuthorization(
        bytes32 invoiceId,
        address payer,
        address payee,
        bytes32 expectedNormalizedNameHash,
        uint256 amount,
        string calldata memo,
        Eip3009Authorization calldata auth
    ) external whenNotPaused nonReentrant {
        if (payer == address(0) || payee == address(0)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();
        if (settledInvoices[invoiceId]) revert InvoiceAlreadySettled(invoiceId);

        uint256 payeeAgentId = _verifyCoP(payee, expectedNormalizedNameHash);
        _recordDirectReceipt(invoiceId, msg.sender, payee, payeeAgentId, amount, memo);
        _pullViaAuthorization(payer, amount, auth);
        if (!token.transfer(payee, amount)) revert TokenTransferFailed();
        _emitDirectSettled(invoiceId, payer, payee, payeeAgentId, amount, memo);
    }

    function withdrawUnused(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();
        bool ok = token.transfer(to, amount);
        if (!ok) revert TokenTransferFailed();
        emit Withdrawn(to, amount);
    }

    function setPaused(bool nextPaused) external onlyOwner {
        paused = nextPaused;
        emit PauseToggled(nextPaused);
    }

    function createSession(
        bytes32 sessionId,
        address agent,
        uint256 perTxCap,
        uint256 totalBudgetCap,
        uint64 expiresAt,
        string calldata label
    ) external onlyOwner {
        if (agent == address(0)) revert InvalidAddress();
        if (perTxCap == 0 || totalBudgetCap == 0 || perTxCap > totalBudgetCap) revert InvalidAmount();
        if (expiresAt <= uint64(block.timestamp)) revert InvalidExpiry();
        if (sessions[sessionId].agent != address(0)) revert SessionAlreadyExists(sessionId);

        sessions[sessionId] = AgentSession({
            agent: agent,
            perTxCap: perTxCap,
            totalBudgetCap: totalBudgetCap,
            spent: 0,
            expiresAt: expiresAt,
            active: true,
            revoked: false,
            label: label
        });

        emit SessionCreated(sessionId, agent, perTxCap, totalBudgetCap, expiresAt, label);
    }

    function revokeSession(bytes32 sessionId) external onlyOwner {
        AgentSession storage s = sessions[sessionId];
        if (s.agent == address(0) || s.revoked) revert SessionInactive(sessionId);
        s.active = false;
        s.revoked = true;
        emit SessionRevoked(sessionId, s.agent);
    }

    /// @notice Execute a Confirmation-of-Payee protected tUSD8 settlement under a scoped agent session.
    function settleInvoice(
        bytes32 sessionId,
        bytes32 invoiceId,
        address payee,
        bytes32 expectedNormalizedNameHash,
        uint256 amount,
        string calldata memo
    ) external whenNotPaused nonReentrant {
        if (payee == address(0)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();
        if (settledInvoices[invoiceId]) revert InvoiceAlreadySettled(invoiceId);

        AgentSession storage s = sessions[sessionId];
        if (!s.active || s.revoked || (msg.sender != s.agent && msg.sender != owner)) {
            revert SessionInactive(sessionId);
        }
        if (uint64(block.timestamp) > s.expiresAt) {
            revert SessionExpired(sessionId, s.expiresAt);
        }
        if (amount > s.perTxCap) {
            revert PerTxCapExceeded(amount, s.perTxCap);
        }
        uint256 remaining = s.totalBudgetCap - s.spent;
        if (amount > remaining) {
            revert TotalBudgetExceeded(amount, remaining);
        }

        // On-chain Confirmation of Payee check (prevents misdirected or prompt-injected payouts)
        (bool copOk, AevumPayeeRegistry.MatchStatus status, uint256 payeeAgentId, , ) = registry.preflightCheck(
            payee,
            expectedNormalizedNameHash
        );
        if (!copOk) {
            revert PayeeVerificationFailed(payee, status);
        }

        // Effects before interaction (CEI)
        s.spent += amount;
        settledInvoices[invoiceId] = true;
        totalSettledVolume += amount;
        totalSettlementCount += 1;

        receipts[invoiceId] = SettlementReceipt({
            invoiceId: invoiceId,
            sessionId: sessionId,
            executor: msg.sender,
            payee: payee,
            payeeAgentId: payeeAgentId,
            amount: amount,
            settledAt: uint64(block.timestamp),
            memo: memo
        });

        bool transferred = token.transfer(payee, amount);
        if (!transferred) revert TokenTransferFailed();

        emit InvoiceSettled(invoiceId, sessionId, payee, payeeAgentId, msg.sender, amount, memo);
    }

    function vaultBalance() external view returns (uint256) {
        return token.balanceOf(address(this));
    }

    function remainingSessionBudget(bytes32 sessionId) external view returns (uint256) {
        AgentSession storage s = sessions[sessionId];
        if (!s.active || s.revoked || uint64(block.timestamp) > s.expiresAt) {
            return 0;
        }
        return s.totalBudgetCap - s.spent;
    }
}
