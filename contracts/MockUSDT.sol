// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/// @notice Testnet-only mock USDT — 6 decimals, freely mintable by owner.
///         DO NOT deploy on mainnet.
contract MockUSDT is ERC20, Ownable {
    constructor() ERC20("Tether USD (Mock)", "USDT") Ownable(msg.sender) {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @param to      recipient
    /// @param amount  raw amount (6 decimals — e.g. 1000_000000 = 1000 USDT)
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
