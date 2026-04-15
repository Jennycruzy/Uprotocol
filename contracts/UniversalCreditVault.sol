// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/**
 * @title UniversalCreditVault
 * @notice ERC4626-compliant vault that extends liquidity to AI agents via
 *         AI-signed underwriting approvals.  Implements the "Visa for
 *         autonomous AI agents on X Layer" credit primitive.
 *
 * Security properties:
 *   - Replay protection via per-borrower nonces
 *   - Judge signature verification via ECDSA.recover
 *   - Reentrancy guard on all mutating external calls
 *   - Amount + debt ceiling bounds checking
 *   - Strict address validation at every entry point
 */
contract UniversalCreditVault is ERC4626, ReentrancyGuard, Ownable {
    using SafeERC20 for IERC20;

    // ─────────────────────────────────────────────────────────────────────────
    // Events
    // ─────────────────────────────────────────────────────────────────────────

    event CreditClaimed(
        address indexed borrower,
        uint256 amount,
        uint256 score,
        uint256 nonce
    );
    event Repaid(address indexed borrower, uint256 amount, uint256 remaining);
    event JudgeUpdated(address indexed oldJudge, address indexed newJudge);
    event CreditCeilingUpdated(uint256 oldCeiling, uint256 newCeiling);
    event RevenueRouterSet(address indexed router);
    event ProtocolFeeCollected(address indexed from, uint256 fee);

    // ─────────────────────────────────────────────────────────────────────────
    // Errors
    // ─────────────────────────────────────────────────────────────────────────

    error ZeroAddress();
    error ZeroAmount();
    error InvalidSignature();
    error NonceAlreadyUsed();
    error ExceedsCreditCeiling(uint256 requested, uint256 ceiling);
    error InsufficientDebt(uint256 repayAmount, uint256 outstanding);
    error InsufficientVaultLiquidity(uint256 requested, uint256 available);
    error UnauthorizedRouter();
    error ScoreBelowMinimum(uint256 score, uint256 minimum);
    error AmountExceedsApproved(uint256 requested, uint256 approved);

    // ─────────────────────────────────────────────────────────────────────────
    // State
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice The Judge AI underwriter; only its signature unlocks credit
    address public judge;

    /// @notice Maximum credit any single borrower may carry at one time
    uint256 public creditCeiling;

    /// @notice Minimum risk score required for credit approval (0–100)
    uint256 public minScore;

    /// @notice Protocol fee in basis points (e.g. 50 = 0.5 %)
    uint256 public feeBps;

    /// @notice Authorised RevenueRouter contract
    address public revenueRouter;

    /// @notice Cumulative outstanding debt per borrower
    mapping(address => uint256) public debt;

    /// @notice Replay-protection nonces (monotonically increasing)
    mapping(address => uint256) public nonces;

    /// @notice Total protocol fees accumulated (redeemable by owner)
    uint256 public accumulatedFees;

    // ─────────────────────────────────────────────────────────────────────────
    // Constructor
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @param _asset        Underlying ERC20 token (e.g. USDT on X Layer)
     * @param _judge        Address whose private key signs underwriting approvals
     * @param _creditCeiling Max credit per borrower (in asset's smallest unit)
     * @param _minScore     Minimum risk score (0–100) for approval
     * @param _feeBps       Protocol fee in basis points on each draw-down
     */
    constructor(
        IERC20 _asset,
        address _judge,
        uint256 _creditCeiling,
        uint256 _minScore,
        uint256 _feeBps
    )
        ERC4626(_asset)
        ERC20("Universal Credit Vault Share", "ucvSHARE")
        Ownable(msg.sender)
    {
        if (_judge == address(0)) revert ZeroAddress();
        if (_creditCeiling == 0) revert ZeroAmount();

        judge = _judge;
        creditCeiling = _creditCeiling;
        minScore = _minScore;
        feeBps = _feeBps;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Core Credit Primitive
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Claim an undercollateralized credit line.
     *
     * @dev    The Judge signs:
     *           keccak256(abi.encodePacked(
     *               borrower, vault, amount, score, nonce
     *           ))
     *         The recovered signer MUST equal `judge`.
     *
     * @param amount    Requested draw-down in asset's smallest unit
     * @param score     AI risk score (0–100) returned by the Judge
     * @param signature 65-byte ECDSA signature from the Judge
     */
    function claimCredit(
        uint256 amount,
        uint256 score,
        bytes calldata signature
    ) external nonReentrant {
        address borrower = msg.sender;

        // ── Validation ────────────────────────────────────────────────────────
        if (amount == 0) revert ZeroAmount();
        if (score < minScore) revert ScoreBelowMinimum(score, minScore);

        uint256 currentNonce = nonces[borrower];

        // Reconstruct the message the Judge signed
        bytes32 messageHash = keccak256(
            abi.encodePacked(borrower, address(this), amount, score, currentNonce)
        );
        bytes32 ethSignedHash = MessageHashUtils.toEthSignedMessageHash(messageHash);
        address recovered = ECDSA.recover(ethSignedHash, signature);

        if (recovered != judge) revert InvalidSignature();

        // ── Debt ceiling check ────────────────────────────────────────────────
        uint256 newDebt = debt[borrower] + amount;
        if (newDebt > creditCeiling) {
            revert ExceedsCreditCeiling(newDebt, creditCeiling);
        }

        // ── Liquidity check ───────────────────────────────────────────────────
        uint256 available = IERC20(asset()).balanceOf(address(this));
        if (amount > available) {
            revert InsufficientVaultLiquidity(amount, available);
        }

        // ── State mutation (CEI pattern) ──────────────────────────────────────
        nonces[borrower] = currentNonce + 1;
        debt[borrower] = newDebt;

        // ── Protocol fee ──────────────────────────────────────────────────────
        uint256 fee = (amount * feeBps) / 10_000;
        uint256 disbursed = amount - fee;
        accumulatedFees += fee;

        // ── Transfer ──────────────────────────────────────────────────────────
        IERC20(asset()).safeTransfer(borrower, disbursed);

        emit CreditClaimed(borrower, disbursed, score, currentNonce);
        if (fee > 0) emit ProtocolFeeCollected(borrower, fee);
    }

    /**
     * @notice Repay outstanding debt.
     * @param amount Amount of asset to repay (must be <= outstanding debt)
     */
    function repay(uint256 amount) external nonReentrant {
        address borrower = msg.sender;
        _repayFor(borrower, borrower, amount);
    }

    /**
     * @notice Called by the RevenueRouter to repay on behalf of an agent.
     * @param borrower  The agent whose debt is being reduced
     * @param amount    Amount of asset to repay
     */
    function repayFor(address borrower, uint256 amount) external nonReentrant {
        if (msg.sender != revenueRouter) revert UnauthorizedRouter();
        if (borrower == address(0)) revert ZeroAddress();
        _repayFor(borrower, msg.sender, amount);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Internal helpers
    // ─────────────────────────────────────────────────────────────────────────

    function _repayFor(address borrower, address payer, uint256 amount) internal {
        if (amount == 0) revert ZeroAmount();
        uint256 outstanding = debt[borrower];
        if (amount > outstanding) revert InsufficientDebt(amount, outstanding);

        debt[borrower] = outstanding - amount;
        IERC20(asset()).safeTransferFrom(payer, address(this), amount);

        emit Repaid(borrower, amount, debt[borrower]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // View helpers
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Returns the current nonce for a borrower (next nonce to be used)
    function nextNonce(address borrower) external view returns (uint256) {
        return nonces[borrower];
    }

    /// @notice Returns the available credit headroom for a borrower
    function availableCredit(address borrower) external view returns (uint256) {
        uint256 outstanding = debt[borrower];
        if (outstanding >= creditCeiling) return 0;
        return creditCeiling - outstanding;
    }

    /// @notice Replicates the exact hash the Judge must sign
    function buildMessageHash(
        address borrower,
        uint256 amount,
        uint256 score,
        uint256 nonce
    ) external view returns (bytes32) {
        return keccak256(
            abi.encodePacked(borrower, address(this), amount, score, nonce)
        );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Owner administration
    // ─────────────────────────────────────────────────────────────────────────

    function setJudge(address _judge) external onlyOwner {
        if (_judge == address(0)) revert ZeroAddress();
        emit JudgeUpdated(judge, _judge);
        judge = _judge;
    }

    function setCreditCeiling(uint256 _ceiling) external onlyOwner {
        if (_ceiling == 0) revert ZeroAmount();
        emit CreditCeilingUpdated(creditCeiling, _ceiling);
        creditCeiling = _ceiling;
    }

    function setMinScore(uint256 _minScore) external onlyOwner {
        minScore = _minScore;
    }

    function setFeeBps(uint256 _feeBps) external onlyOwner {
        require(_feeBps <= 1000, "fee > 10%");
        feeBps = _feeBps;
    }

    function setRevenueRouter(address _router) external onlyOwner {
        if (_router == address(0)) revert ZeroAddress();
        revenueRouter = _router;
        emit RevenueRouterSet(_router);
    }

    /// @notice Withdraw accumulated protocol fees to owner
    function withdrawFees() external onlyOwner {
        uint256 fees = accumulatedFees;
        accumulatedFees = 0;
        IERC20(asset()).safeTransfer(owner(), fees);
    }
}
