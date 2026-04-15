// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "../RevenueRouter.sol";
import "../UniversalCreditVault.sol";

contract MockUSDT is ERC20 {
    constructor() ERC20("Mock USDT", "USDT") {}
    function mint(address to, uint256 amount) external { _mint(to, amount); }
}

contract RevenueRouterTest is Test {
    // ── Fixtures ──────────────────────────────────────────────────────────────
    MockUSDT             internal usdt;
    UniversalCreditVault internal vault;
    RevenueRouter        internal router;

    address internal owner   = address(this);
    uint256 internal judgePk = 0xA11CE;
    address internal judge;
    address internal agent   = makeAddr("agent");
    address internal payer   = makeAddr("payer");
    address internal lp      = makeAddr("lp");

    uint256 constant CEILING   = 1_000e6;
    uint256 constant REPAY_BPS = 3_000; // 30 %

    function setUp() public {
        judge = vm.addr(judgePk);

        usdt   = new MockUSDT();
        vault  = new UniversalCreditVault(
            IERC20(address(usdt)), judge, CEILING, 0, 0
        );
        router = new RevenueRouter();

        // Wire vault ↔ router
        vault.setRevenueRouter(address(router));
        router.setVaultApproval(address(vault), true);

        // Seed vault liquidity
        usdt.mint(lp, 10_000e6);
        vm.startPrank(lp);
        usdt.approve(address(vault), type(uint256).max);
        vault.deposit(10_000e6, lp);
        vm.stopPrank();

        // Register agent
        vm.prank(agent);
        router.register(address(vault), address(usdt), REPAY_BPS);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    function _giveAgentDebt(uint256 amount) internal {
        bytes32 msgHash = keccak256(
            abi.encodePacked(agent, address(vault), amount, uint256(0), uint256(0))
        );
        bytes32 ethHash = MessageHashUtils.toEthSignedMessageHash(msgHash);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(judgePk, ethHash);
        vm.prank(agent);
        vault.claimCredit(amount, 0, abi.encodePacked(r, s, v));
    }

    // ── setVaultApproval ──────────────────────────────────────────────────────

    function test_setVaultApproval_OnlyOwner() public {
        vm.prank(makeAddr("attacker"));
        vm.expectRevert();
        router.setVaultApproval(address(vault), false);
    }

    function test_setVaultApproval_ZeroReverts() public {
        vm.expectRevert(RevenueRouter.ZeroAddress.selector);
        router.setVaultApproval(address(0), true);
    }

    // ── register ──────────────────────────────────────────────────────────────

    function test_register_HappyPath() public {
        address newAgent = makeAddr("newAgent");
        vm.prank(newAgent);
        vm.expectEmit(true, true, true, true);
        emit RevenueRouter.AgentRegistered(newAgent, address(vault), address(usdt), REPAY_BPS);
        router.register(address(vault), address(usdt), REPAY_BPS);

        (address v, address a, uint256 bps, bool registered) = router.agentConfigs(newAgent);
        assertEq(v, address(vault));
        assertEq(a, address(usdt));
        assertEq(bps, REPAY_BPS);
        assertTrue(registered);
    }

    function test_register_UnapprovedVaultReverts() public {
        address badVault = makeAddr("badVault");
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(RevenueRouter.VaultNotApproved.selector, badVault)
        );
        router.register(badVault, address(usdt), REPAY_BPS);
    }

    function test_register_BpsOverMaxReverts() public {
        vm.prank(makeAddr("a2"));
        vm.expectRevert(
            abi.encodeWithSelector(RevenueRouter.RepayBpsOutOfRange.selector, 10_001)
        );
        router.register(address(vault), address(usdt), 10_001);
    }

    function test_register_ZeroAddressReverts() public {
        vm.prank(makeAddr("a3"));
        vm.expectRevert(RevenueRouter.ZeroAddress.selector);
        router.register(address(0), address(usdt), REPAY_BPS);

        vm.prank(makeAddr("a4"));
        vm.expectRevert(RevenueRouter.ZeroAddress.selector);
        router.register(address(vault), address(0), REPAY_BPS);
    }

    // ── deregister ────────────────────────────────────────────────────────────

    function test_deregister() public {
        vm.prank(agent);
        vm.expectEmit(true, false, false, false);
        emit RevenueRouter.AgentDeregistered(agent);
        router.deregister();

        (, , , bool registered) = router.agentConfigs(agent);
        assertFalse(registered);
    }

    // ── receiveRevenue — happy path ───────────────────────────────────────────

    function test_receiveRevenue_PartialRepayment() public {
        _giveAgentDebt(100e6);

        uint256 gross = 200e6;
        usdt.mint(payer, gross);
        vm.startPrank(payer);
        usdt.approve(address(router), gross);

        vm.expectEmit(true, false, false, true);
        emit RevenueRouter.RevenueReceived(agent, gross);

        uint256 agentBefore = usdt.balanceOf(agent);
        router.receiveRevenue(agent, gross);
        vm.stopPrank();

        uint256 expectedRepay  = (gross * REPAY_BPS) / 10_000; // 60 USDT
        uint256 expectedRemain = gross - expectedRepay;          // 140 USDT

        assertEq(vault.debt(agent),                        100e6 - expectedRepay, "debt reduced");
        assertEq(usdt.balanceOf(agent) - agentBefore,      expectedRemain,        "remainder forwarded");
    }

    function test_receiveRevenue_RepaymentCappedAtDebt() public {
        uint256 debtAmt = 10e6; // small debt
        _giveAgentDebt(debtAmt);

        // Send large revenue; 30 % = 60 USDT, but debt is only 10 USDT
        uint256 gross = 200e6;
        usdt.mint(payer, gross);
        vm.startPrank(payer);
        usdt.approve(address(router), gross);

        uint256 agentBefore = usdt.balanceOf(agent);
        router.receiveRevenue(agent, gross);
        vm.stopPrank();

        // Debt fully cleared; remainder = 200 - 10 = 190
        assertEq(vault.debt(agent),                   0,             "debt fully cleared");
        assertEq(usdt.balanceOf(agent) - agentBefore, gross - debtAmt, "capped remainder forwarded");
    }

    function test_receiveRevenue_ZeroRepayBps_PassThrough() public {
        // Register with 0 % repay rate
        address agent2 = makeAddr("agent2");
        vm.prank(agent2);
        router.register(address(vault), address(usdt), 0);

        uint256 gross = 100e6;
        usdt.mint(payer, gross);
        vm.startPrank(payer);
        usdt.approve(address(router), gross);
        router.receiveRevenue(agent2, gross);
        vm.stopPrank();

        assertEq(usdt.balanceOf(agent2), gross, "full pass-through");
    }

    function test_receiveRevenue_NoDebt_FullRemainder() public {
        // Agent is registered but has no debt
        uint256 gross = 100e6;
        usdt.mint(payer, gross);
        vm.startPrank(payer);
        usdt.approve(address(router), gross);
        router.receiveRevenue(agent, gross);
        vm.stopPrank();

        uint256 expectedRepay = 0; // no outstanding debt
        assertEq(usdt.balanceOf(agent), gross - expectedRepay);
    }

    // ── receiveRevenue — revert cases ─────────────────────────────────────────

    function test_receiveRevenue_ZeroAgentReverts() public {
        usdt.mint(payer, 1e6);
        vm.startPrank(payer);
        usdt.approve(address(router), 1e6);
        vm.expectRevert(RevenueRouter.ZeroAddress.selector);
        router.receiveRevenue(address(0), 1e6);
        vm.stopPrank();
    }

    function test_receiveRevenue_ZeroAmountReverts() public {
        vm.prank(payer);
        vm.expectRevert(RevenueRouter.ZeroAmount.selector);
        router.receiveRevenue(agent, 0);
    }

    function test_receiveRevenue_UnregisteredAgentReverts() public {
        address unregistered = makeAddr("unregistered");
        usdt.mint(payer, 1e6);
        vm.startPrank(payer);
        usdt.approve(address(router), 1e6);
        vm.expectRevert(
            abi.encodeWithSelector(RevenueRouter.AgentNotRegistered.selector, unregistered)
        );
        router.receiveRevenue(unregistered, 1e6);
        vm.stopPrank();
    }

    // ── previewRepayment ──────────────────────────────────────────────────────

    function test_previewRepayment_WithDebt() public {
        _giveAgentDebt(50e6);

        (uint256 repaySlice, uint256 remainder) = router.previewRepayment(agent, 100e6);
        uint256 desired = (100e6 * REPAY_BPS) / 10_000; // 30 USDT
        assertEq(repaySlice, desired);
        assertEq(remainder,  100e6 - desired);
    }

    function test_previewRepayment_CappedAtDebt() public {
        _giveAgentDebt(5e6); // 5 USDT debt, but desired repay = 30 USDT

        (uint256 repaySlice, uint256 remainder) = router.previewRepayment(agent, 100e6);
        assertEq(repaySlice, 5e6);
        assertEq(remainder,  95e6);
    }

    function test_previewRepayment_UnregisteredAgent() public {
        address unknown = makeAddr("unknown");
        (uint256 repaySlice, uint256 remainder) = router.previewRepayment(unknown, 100e6);
        assertEq(repaySlice, 0);
        assertEq(remainder,  100e6);
    }

    // ── Fuzz ──────────────────────────────────────────────────────────────────

    function testFuzz_receiveRevenue_FundsConserved(uint64 gross, uint64 debtAmt) public {
        vm.assume(gross > 0);
        vm.assume(debtAmt > 0 && debtAmt <= CEILING);

        _giveAgentDebt(uint256(debtAmt));

        usdt.mint(payer, uint256(gross));
        vm.startPrank(payer);
        usdt.approve(address(router), uint256(gross));
        uint256 agentBefore = usdt.balanceOf(agent);
        router.receiveRevenue(agent, uint256(gross));
        vm.stopPrank();

        uint256 agentReceived = usdt.balanceOf(agent) - agentBefore;
        uint256 debtRepaid    = uint256(debtAmt) - vault.debt(agent);

        // Total accounted for = what agent received this tx + what was repaid to vault
        assertEq(agentReceived + debtRepaid, uint256(gross), "funds conserved");
    }
}
