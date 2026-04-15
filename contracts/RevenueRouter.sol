// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IUniversalCreditVault {
    function repayFor(address borrower, uint256 amount) external;
    function debt(address borrower) external view returns (uint256);
}

/**
 * @title RevenueRouter
 * @notice Account Abstraction-compatible module that intercepts agent revenue
 *         and automatically routes a configurable slice to repay outstanding
 *         credit debt in any compliant UniversalCreditVault.
 *
 * Design:
 *   - Each Smart Account (agent) registers with a vault + repayment rate.
 *   - Any revenue deposited via `receiveRevenue()` triggers automatic
 *     pro-rata repayment.
 *   - The router is vault-agnostic; the vault address is stored per agent.
 *   - Repayment is capped at the outstanding debt, preventing over-payment.
 *   - Remaining revenue after repayment is forwarded to the agent address.
 *
 * Security:
 *   - ReentrancyGuard on all state-mutating paths
 *   - Vault must be pre-approved by owner to prevent rogue vault attacks
 *   - Repay rate capped at 100% (MAX_BPS)
 */
contract RevenueRouter is ReentrancyGuard, Ownable {
    using SafeERC20 for IERC20;
    // ─────────────────────────────────────────────────────────────────────────
    // Events
    // ─────────────────────────────────────────────────────────────────────────

    event AgentRegistered(
        address indexed agent,
        address indexed vault,
        address indexed asset,
        uint256 repayBps
    );
    event AgentDeregistered(address indexed agent);
    event RevenueReceived(address indexed agent, uint256 gross);
    event RepaymentRouted(
        address indexed agent,
        address indexed vault,
        uint256 repaid
    );
    event RemainderForwarded(address indexed agent, uint256 amount);
    event VaultApproved(address indexed vault, bool approved);

    // ─────────────────────────────────────────────────────────────────────────
    // Errors
    // ─────────────────────────────────────────────────────────────────────────

    error ZeroAddress();
    error ZeroAmount();
    error AgentNotRegistered(address agent);
    error VaultNotApproved(address vault);
    error RepayBpsOutOfRange(uint256 bps);
    error AssetMismatch();

    // ─────────────────────────────────────────────────────────────────────────
    // Types
    // ─────────────────────────────────────────────────────────────────────────

    struct AgentConfig {
        address vault;    // Target UniversalCreditVault
        address asset;    // ERC20 repayment token
        uint256 repayBps; // Slice of revenue routed to repayment (0–10000)
        bool registered;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // State
    // ─────────────────────────────────────────────────────────────────────────

    uint256 public constant MAX_BPS = 10_000;

    mapping(address => AgentConfig) public agentConfigs;
    mapping(address => bool) public approvedVaults;

    // ─────────────────────────────────────────────────────────────────────────
    // Constructor
    // ─────────────────────────────────────────────────────────────────────────

    constructor() Ownable(msg.sender) {}

    // ─────────────────────────────────────────────────────────────────────────
    // Agent registration (callable by the agent's Smart Account)
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Register an agent (Smart Account) with a vault and repayment rate.
     * @param vault     Address of a pre-approved UniversalCreditVault
     * @param asset     ERC20 token the vault expects for repayment
     * @param repayBps  Basis points of each revenue deposit to route (0–10000)
     */
    function register(
        address vault,
        address asset,
        uint256 repayBps
    ) external {
        if (vault == address(0) || asset == address(0)) revert ZeroAddress();
        if (!approvedVaults[vault]) revert VaultNotApproved(vault);
        if (repayBps > MAX_BPS) revert RepayBpsOutOfRange(repayBps);

        agentConfigs[msg.sender] = AgentConfig({
            vault: vault,
            asset: asset,
            repayBps: repayBps,
            registered: true
        });

        emit AgentRegistered(msg.sender, vault, asset, repayBps);
    }

    /// @notice Remove an agent registration
    function deregister() external {
        delete agentConfigs[msg.sender];
        emit AgentDeregistered(msg.sender);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Revenue reception + automatic repayment
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Receive revenue on behalf of an agent and route repayment slice.
     *
     * @dev Call flow:
     *   1. Transfer `amount` of `asset` from caller to this contract
     *   2. Compute repayment slice = amount * repayBps / 10000
     *   3. If agent has outstanding debt, cap slice to min(slice, debt)
     *   4. Approve vault + call vault.repayFor(agent, slice)
     *   5. Forward remainder to agent address
     *
     * @param agent   The registered agent whose revenue is being deposited
     * @param amount  Gross revenue amount (in asset's smallest unit)
     */
    function receiveRevenue(address agent, uint256 amount) external nonReentrant {
        if (agent == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        AgentConfig storage cfg = agentConfigs[agent];
        if (!cfg.registered) revert AgentNotRegistered(agent);

        IERC20 token = IERC20(cfg.asset);

        // Pull revenue from caller
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit RevenueReceived(agent, amount);

        // Compute desired repayment slice
        uint256 desiredRepay = (amount * cfg.repayBps) / MAX_BPS;

        if (desiredRepay > 0) {
            // Cap at outstanding debt so we never over-pay
            uint256 outstanding = IUniversalCreditVault(cfg.vault).debt(agent);
            uint256 actualRepay = desiredRepay > outstanding ? outstanding : desiredRepay;

            if (actualRepay > 0) {
                // Approve vault to pull repayment from this contract
                token.forceApprove(cfg.vault, actualRepay);
                IUniversalCreditVault(cfg.vault).repayFor(agent, actualRepay);
                emit RepaymentRouted(agent, cfg.vault, actualRepay);
            }

            // Forward remainder to agent
            uint256 remainder = amount - actualRepay;
            if (remainder > 0) {
                token.safeTransfer(agent, remainder);
                emit RemainderForwarded(agent, remainder);
            }
        } else {
            // repayBps == 0: pass through all revenue
            token.safeTransfer(agent, amount);
            emit RemainderForwarded(agent, amount);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Owner administration
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Whitelist or blacklist a vault address
    function setVaultApproval(address vault, bool approved) external onlyOwner {
        if (vault == address(0)) revert ZeroAddress();
        approvedVaults[vault] = approved;
        emit VaultApproved(vault, approved);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // View helpers
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Preview repayment amount for a given gross revenue deposit
    function previewRepayment(
        address agent,
        uint256 grossAmount
    ) external view returns (uint256 repaySlice, uint256 remainder) {
        AgentConfig storage cfg = agentConfigs[agent];
        if (!cfg.registered) return (0, grossAmount);

        repaySlice = (grossAmount * cfg.repayBps) / MAX_BPS;
        uint256 outstanding = IUniversalCreditVault(cfg.vault).debt(agent);
        if (repaySlice > outstanding) repaySlice = outstanding;

        remainder = grossAmount - repaySlice;
    }
}
