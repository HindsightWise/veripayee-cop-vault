// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../contracts/AevumPayeeRegistry.sol";
import "../contracts/AevumScopedPaymentVault.sol";
import "../contracts/mocks/MockTUSD8.sol";

/// @notice Minimal zero-dependency Foundry-compatible test harness (works with `forge test` without forge-std).
contract AevumCoPVaultTest {
    MockTUSD8 internal token;
    AevumPayeeRegistry internal registry;
    AevumScopedPaymentVault internal vault;

    address internal constant MERCHANT = address(0x1001);
    address internal constant ATTACKER = address(0xBEEF);

    function setUp() public {
        token = new MockTUSD8();
        registry = new AevumPayeeRegistry();
        vault = new AevumScopedPaymentVault(address(token), address(registry));

        token.mint(address(this), 500_000_000); // 500 tUSD8 (6 decimals)
        token.approve(address(vault), 500_000_000);
        vault.deposit(500_000_000);

        bytes32 nameHash = keccak256("acme logistics llc");
        registry.registerPayee(
            MERCHANT,
            "Acme Logistics LLC",
            "acme-logistics.example",
            "ipfs://bafybeicopcard",
            nameHash
        );
    }

    function testPreflightAndSettlement() public {
        bytes32 nameHash = keccak256("acme logistics llc");
        (bool ok, AevumPayeeRegistry.MatchStatus status, uint256 agentId, , ) = registry.preflightCheck(
            MERCHANT,
            nameHash
        );
        require(ok && status == AevumPayeeRegistry.MatchStatus.MATCH && agentId == 1, "COP_MATCH_FAILED");

        bytes32 sessionId = keccak256("session-1");
        vault.createSession(
            sessionId,
            address(this),
            100_000_000,
            250_000_000,
            uint64(block.timestamp + 3600),
            "treasury-agent"
        );

        bytes32 inv1 = keccak256("ACME::INV-001");
        vault.settleInvoice(sessionId, inv1, MERCHANT, nameHash, 75_500_000, "Freight #44005");
        require(token.balanceOf(MERCHANT) == 75_500_000, "MERCHANT_BALANCE_MISMATCH");
        require(vault.settledInvoices(inv1), "INVOICE_NOT_MARKED");
    }

    function testSpoofedPayeeBlocked() public {
        bytes32 nameHash = keccak256("acme logistics llc");
        (bool ok, AevumPayeeRegistry.MatchStatus status, , , ) = registry.preflightCheck(ATTACKER, nameHash);
        require(!ok && status == AevumPayeeRegistry.MatchStatus.UNREGISTERED, "SPOOF_NOT_BLOCKED");
    }
}
