// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "../UniversalCreditVault.sol";

/// @dev Minimal ERC20 for testing
contract MockUSDT is ERC20 {
    constructor() ERC20("Mock USDT", "USDT") {}
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract UniversalCreditVaultTest is Test {
    // ── Fixtures ──────────────────────────────────────────────────────────────
    MockUSDT        internal usdt;
    UniversalCreditVault internal vault;

    // Forge's default test accounts
    address internal owner   = address(this);
    uint256 internal judgePk = 0xA11CE; // deterministic private key
    address internal judge;
    address internal borrower = makeAddr("borrower");
    address internal lp       = makeAddr("lp");

    uint256 constant CEILING  = 1_000e6;  // 1 000 USDT (6 dec)
    uint256 constant MIN_SCORE = 50;
    uint256 constant FEE_BPS   = 50;      // 0.5 %

    // ── Setup ─────────────────────────────────────────────────────────────────
    function setUp() public {
        judge = vm.addr(judgePk);

        usdt  = new MockUSDT();
        vault = new UniversalCreditVault(
            IERC20(address(usdt)),
            judge,
            CEILING,
            MIN_SCORE,
            FEE_BPS
        );

        // Seed vault with liquidity
        usdt.mint(lp, 10_000e6);
        vm.startPrank(lp);
        usdt.approve(address(vault), type(uint256).max);
        vault.deposit(10_000e6, lp);
        vm.stopPrank();
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    /// Sign exactly as the Judge AI does
    function _sign(
        address _borrower,
        uint256 amount,
        uint256 score,
        uint256 nonce
    ) internal view returns (bytes memory) {
        bytes32 msgHash = keccak256(
            abi.encodePacked(_borrower, address(vault), amount, score, nonce)
        );
        bytes32 ethHash = MessageHashUtils.toEthSignedMessageHash(msgHash);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(judgePk, ethHash);
        return abi.encodePacked(r, s, v);
    }

    // ── Constructor validation ─────────────────────────────────────────────────

    function test_constructor_ZeroJudgeReverts() public {
        vm.expectRevert(UniversalCreditVault.ZeroAddress.selector);
        new UniversalCreditVault(IERC20(address(usdt)), address(0), CEILING, MIN_SCORE, FEE_BPS);
    }

    function test_constructor_ZeroCeilingReverts() public {
        vm.expectRevert(UniversalCreditVault.ZeroAmount.selector);
        new UniversalCreditVault(IERC20(address(usdt)), judge, 0, MIN_SCORE, FEE_BPS);
    }

    function test_constructor_SetsState() public {
        assertEq(vault.judge(), judge);
        assertEq(vault.creditCeiling(), CEILING);
        assertEq(vault.minScore(), MIN_SCORE);
        assertEq(vault.feeBps(), FEE_BPS);
        assertEq(vault.owner(), owner);
    }

    // ── claimCredit — happy path ───────────────────────────────────────────────

    function test_claimCredit_HappyPath() public {
        uint256 amount = 100e6;
        uint256 score  = 80;
        bytes memory sig = _sign(borrower, amount, score, 0);

        vm.prank(borrower);
        vm.expectEmit(true, false, false, true);
        emit UniversalCreditVault.CreditClaimed(borrower, amount - (amount * FEE_BPS / 10_000), score, 0);
        vault.claimCredit(amount, score, sig);

        uint256 fee      = (amount * FEE_BPS) / 10_000;
        uint256 disbursed = amount - fee;

        assertEq(usdt.balanceOf(borrower), disbursed,   "borrower balance");
        assertEq(vault.debt(borrower),     amount,      "debt tracks full amount");
        assertEq(vault.nonces(borrower),   1,           "nonce incremented");
        assertEq(vault.accumulatedFees(),  fee,         "fee accumulated");
    }

    function test_claimCredit_ZeroFee() public {
        // Deploy vault with 0 fee
        UniversalCreditVault noFeeVault = new UniversalCreditVault(
            IERC20(address(usdt)), judge, CEILING, MIN_SCORE, 0
        );
        usdt.mint(address(this), 1_000e6);
        usdt.approve(address(noFeeVault), 1_000e6);
        noFeeVault.deposit(1_000e6, address(this));

        uint256 amount = 100e6;
        bytes32 msgHash = keccak256(
            abi.encodePacked(borrower, address(noFeeVault), amount, uint256(80), uint256(0))
        );
        bytes32 ethHash = MessageHashUtils.toEthSignedMessageHash(msgHash);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(judgePk, ethHash);
        bytes memory sig = abi.encodePacked(r, s, v);

        vm.prank(borrower);
        noFeeVault.claimCredit(amount, 80, sig);

        assertEq(usdt.balanceOf(borrower), amount, "full amount with zero fee");
    }

    function test_claimCredit_NonceIncrements() public {
        // First draw
        bytes memory sig0 = _sign(borrower, 50e6, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(50e6, 80, sig0);
        assertEq(vault.nonces(borrower), 1);

        // Second draw uses nonce=1
        bytes memory sig1 = _sign(borrower, 50e6, 80, 1);
        vm.prank(borrower);
        vault.claimCredit(50e6, 80, sig1);
        assertEq(vault.nonces(borrower), 2);
    }

    // ── claimCredit — revert cases ─────────────────────────────────────────────

    function test_claimCredit_ZeroAmountReverts() public {
        bytes memory sig = _sign(borrower, 0, 80, 0);
        vm.prank(borrower);
        vm.expectRevert(UniversalCreditVault.ZeroAmount.selector);
        vault.claimCredit(0, 80, sig);
    }

    function test_claimCredit_ScoreTooLowReverts() public {
        bytes memory sig = _sign(borrower, 100e6, 30, 0);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(UniversalCreditVault.ScoreBelowMinimum.selector, 30, MIN_SCORE)
        );
        vault.claimCredit(100e6, 30, sig);
    }

    function test_claimCredit_BadSignatureReverts() public {
        uint256 amount = 100e6;
        bytes memory sig = _sign(borrower, amount, 80, 0);

        // Borrower tries to claim with a different amount than was signed
        vm.prank(borrower);
        vm.expectRevert(UniversalCreditVault.InvalidSignature.selector);
        vault.claimCredit(amount + 1, 80, sig);
    }

    function test_claimCredit_ReplayReverts() public {
        // Use nonce=0 successfully
        bytes memory sig = _sign(borrower, 100e6, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(100e6, 80, sig);

        // Replaying the same sig on nonce=1 (which was signed for nonce=0) must fail
        vm.prank(borrower);
        vm.expectRevert(UniversalCreditVault.InvalidSignature.selector);
        vault.claimCredit(100e6, 80, sig);
    }

    function test_claimCredit_ExceedsCeilingReverts() public {
        // Draw right up to ceiling first
        bytes memory sig0 = _sign(borrower, CEILING, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(CEILING, 80, sig0);

        // Second draw would exceed ceiling
        bytes memory sig1 = _sign(borrower, 1, 80, 1);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(UniversalCreditVault.ExceedsCreditCeiling.selector, CEILING + 1, CEILING)
        );
        vault.claimCredit(1, 80, sig1);
    }

    function test_claimCredit_InsufficientLiquidityReverts() public {
        // Deploy underfunded vault
        UniversalCreditVault dryVault = new UniversalCreditVault(
            IERC20(address(usdt)), judge, CEILING, MIN_SCORE, FEE_BPS
        );
        // Deposit only 10 USDT
        usdt.mint(address(this), 10e6);
        usdt.approve(address(dryVault), 10e6);
        dryVault.deposit(10e6, address(this));

        uint256 amount = 500e6; // request more than available
        bytes32 msgHash = keccak256(
            abi.encodePacked(borrower, address(dryVault), amount, uint256(80), uint256(0))
        );
        bytes32 ethHash = MessageHashUtils.toEthSignedMessageHash(msgHash);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(judgePk, ethHash);

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                UniversalCreditVault.InsufficientVaultLiquidity.selector,
                amount,
                10e6
            )
        );
        dryVault.claimCredit(amount, 80, abi.encodePacked(r, s, v));
    }

    // ── repay ─────────────────────────────────────────────────────────────────

    function test_repay_FullDebt() public {
        uint256 amount = 100e6;
        bytes memory sig = _sign(borrower, amount, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(amount, 80, sig);

        uint256 debtAfterClaim = vault.debt(borrower); // = amount

        usdt.mint(borrower, debtAfterClaim);
        vm.startPrank(borrower);
        usdt.approve(address(vault), debtAfterClaim);
        vm.expectEmit(true, false, false, true);
        emit UniversalCreditVault.Repaid(borrower, debtAfterClaim, 0);
        vault.repay(debtAfterClaim);
        vm.stopPrank();

        assertEq(vault.debt(borrower), 0);
    }

    function test_repay_PartialDebt() public {
        uint256 amount = 100e6;
        bytes memory sig = _sign(borrower, amount, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(amount, 80, sig);

        uint256 partialRepay = 40e6;
        usdt.mint(borrower, partialRepay);
        vm.startPrank(borrower);
        usdt.approve(address(vault), partialRepay);
        vault.repay(partialRepay);
        vm.stopPrank();

        assertEq(vault.debt(borrower), amount - partialRepay);
    }

    function test_repay_ZeroAmountReverts() public {
        vm.prank(borrower);
        vm.expectRevert(UniversalCreditVault.ZeroAmount.selector);
        vault.repay(0);
    }

    function test_repay_OverDebtReverts() public {
        uint256 amount = 100e6;
        bytes memory sig = _sign(borrower, amount, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(amount, 80, sig);

        uint256 overRepay = amount + 1;
        usdt.mint(borrower, overRepay);
        vm.startPrank(borrower);
        usdt.approve(address(vault), overRepay);
        vm.expectRevert(
            abi.encodeWithSelector(UniversalCreditVault.InsufficientDebt.selector, overRepay, amount)
        );
        vault.repay(overRepay);
        vm.stopPrank();
    }

    // ── repayFor ──────────────────────────────────────────────────────────────

    function test_repayFor_UnauthorizedReverts() public {
        vm.prank(makeAddr("rando"));
        vm.expectRevert(UniversalCreditVault.UnauthorizedRouter.selector);
        vault.repayFor(borrower, 1e6);
    }

    function test_repayFor_ZeroBorrowerReverts() public {
        vault.setRevenueRouter(makeAddr("router"));
        vm.prank(makeAddr("router"));
        vm.expectRevert(UniversalCreditVault.ZeroAddress.selector);
        vault.repayFor(address(0), 1e6);
    }

    function test_repayFor_HappyPath() public {
        address router = makeAddr("router");
        vault.setRevenueRouter(router);

        // Give borrower some debt first
        bytes memory sig = _sign(borrower, 100e6, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(100e6, 80, sig);

        uint256 repayAmt = 60e6;
        usdt.mint(router, repayAmt);
        vm.startPrank(router);
        usdt.approve(address(vault), repayAmt);
        vault.repayFor(borrower, repayAmt);
        vm.stopPrank();

        assertEq(vault.debt(borrower), 100e6 - repayAmt);
    }

    // ── View helpers ──────────────────────────────────────────────────────────

    function test_availableCredit() public {
        assertEq(vault.availableCredit(borrower), CEILING);

        bytes memory sig = _sign(borrower, 300e6, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(300e6, 80, sig);

        assertEq(vault.availableCredit(borrower), CEILING - 300e6);
    }

    function test_nextNonce() public {
        assertEq(vault.nextNonce(borrower), 0);

        bytes memory sig = _sign(borrower, 50e6, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(50e6, 80, sig);

        assertEq(vault.nextNonce(borrower), 1);
    }

    function test_buildMessageHash_MatchesOnChain() public {
        bytes32 offchain = keccak256(
            abi.encodePacked(borrower, address(vault), uint256(100e6), uint256(80), uint256(0))
        );
        bytes32 onchain = vault.buildMessageHash(borrower, 100e6, 80, 0);
        assertEq(onchain, offchain);
    }

    // ── Owner admin ───────────────────────────────────────────────────────────

    function test_setJudge() public {
        address newJudge = makeAddr("newJudge");
        vm.expectEmit(true, true, false, false);
        emit UniversalCreditVault.JudgeUpdated(judge, newJudge);
        vault.setJudge(newJudge);
        assertEq(vault.judge(), newJudge);
    }

    function test_setJudge_ZeroReverts() public {
        vm.expectRevert(UniversalCreditVault.ZeroAddress.selector);
        vault.setJudge(address(0));
    }

    function test_setCreditCeiling() public {
        vault.setCreditCeiling(500e6);
        assertEq(vault.creditCeiling(), 500e6);
    }

    function test_setCreditCeiling_ZeroReverts() public {
        vm.expectRevert(UniversalCreditVault.ZeroAmount.selector);
        vault.setCreditCeiling(0);
    }

    function test_setFeeBps_TooHighReverts() public {
        vm.expectRevert("fee > 10%");
        vault.setFeeBps(1001);
    }

    function test_setRevenueRouter_ZeroReverts() public {
        vm.expectRevert(UniversalCreditVault.ZeroAddress.selector);
        vault.setRevenueRouter(address(0));
    }

    function test_withdrawFees() public {
        bytes memory sig = _sign(borrower, 100e6, 80, 0);
        vm.prank(borrower);
        vault.claimCredit(100e6, 80, sig);

        uint256 expectedFee = (100e6 * FEE_BPS) / 10_000;
        assertEq(vault.accumulatedFees(), expectedFee);

        uint256 ownerBefore = usdt.balanceOf(owner);
        vault.withdrawFees();
        assertEq(vault.accumulatedFees(), 0);
        assertEq(usdt.balanceOf(owner), ownerBefore + expectedFee);
    }

    function test_adminFunctions_OnlyOwner() public {
        address attacker = makeAddr("attacker");
        vm.startPrank(attacker);

        vm.expectRevert();
        vault.setJudge(attacker);

        vm.expectRevert();
        vault.setCreditCeiling(1);

        vm.expectRevert();
        vault.setMinScore(0);

        vm.expectRevert();
        vault.setFeeBps(0);

        vm.expectRevert();
        vault.setRevenueRouter(attacker);

        vm.expectRevert();
        vault.withdrawFees();

        vm.stopPrank();
    }

    // ── Fuzz ─────────────────────────────────────────────────────────────────

    function testFuzz_claimCredit_FeeNeverExceedsAmount(uint16 bps, uint64 amount) public {
        vm.assume(bps <= 1000);
        vm.assume(amount > 0 && amount <= CEILING);

        UniversalCreditVault fuzzVault = new UniversalCreditVault(
            IERC20(address(usdt)), judge, CEILING, 0, bps
        );
        usdt.mint(address(this), uint256(amount));
        usdt.approve(address(fuzzVault), uint256(amount));
        fuzzVault.deposit(uint256(amount), address(this));

        bytes32 msgHash = keccak256(
            abi.encodePacked(borrower, address(fuzzVault), uint256(amount), uint256(0), uint256(0))
        );
        bytes32 ethHash = MessageHashUtils.toEthSignedMessageHash(msgHash);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(judgePk, ethHash);

        vm.prank(borrower);
        fuzzVault.claimCredit(uint256(amount), 0, abi.encodePacked(r, s, v));

        uint256 fee = fuzzVault.accumulatedFees();
        assertLe(fee, uint256(amount), "fee must not exceed amount");
        assertEq(usdt.balanceOf(borrower) + fee, uint256(amount), "conservation of funds");
    }
}
