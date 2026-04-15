// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title SigVerify
 * @notice Standalone signature-parity test contract.
 *
 * PURPOSE: Prove that a message signed in TypeScript with ethers.js
 *          can be correctly recovered in Solidity using ecrecover.
 *
 * This MUST pass before UniversalCreditVault is deployed.
 *
 * Hash construction mirrors UniversalCreditVault.buildMessageHash():
 *   keccak256(abi.encodePacked(borrower, vault, amount, score, nonce))
 * then wrapped in the Ethereum signed message prefix.
 */
contract SigVerify {

    event SignerRecovered(
        address indexed expected,
        address indexed recovered,
        bool matched
    );

    /**
     * @notice Rebuild the signed hash and recover the signer.
     *
     * @param borrower  Borrower address (must match TypeScript test input)
     * @param vault     Vault address   (must match TypeScript test input)
     * @param amount    Credit amount   (must match TypeScript test input)
     * @param score     Risk score      (must match TypeScript test input)
     * @param nonce     Nonce           (must match TypeScript test input)
     * @param signature 65-byte signature produced by TypeScript
     * @return recovered The signer address extracted from the signature
     * @return matched   true if recovered == expected signer
     */
    function verify(
        address borrower,
        address vault,
        uint256 amount,
        uint256 score,
        uint256 nonce,
        address expectedSigner,
        bytes calldata signature
    ) external returns (address recovered, bool matched) {
        // Step 1: pack exactly as TypeScript does
        bytes32 msgHash = keccak256(
            abi.encodePacked(borrower, vault, amount, score, nonce)
        );

        // Step 2: apply Ethereum signed message prefix
        bytes32 ethHash = keccak256(
            abi.encodePacked("\x19Ethereum Signed Message:\n32", msgHash)
        );

        // Step 3: recover signer
        recovered = _recover(ethHash, signature);
        matched = (recovered == expectedSigner);

        emit SignerRecovered(expectedSigner, recovered, matched);
    }

    /**
     * @notice Pure view version — no event emitted, safe for off-chain calls.
     */
    function verifyView(
        address borrower,
        address vault,
        uint256 amount,
        uint256 score,
        uint256 nonce,
        bytes calldata signature
    ) external pure returns (address recovered) {
        bytes32 msgHash = keccak256(
            abi.encodePacked(borrower, vault, amount, score, nonce)
        );
        bytes32 ethHash = keccak256(
            abi.encodePacked("\x19Ethereum Signed Message:\n32", msgHash)
        );
        recovered = _recover(ethHash, signature);
    }

    // ─── internal ────────────────────────────────────────────────────────────

    function _recover(
        bytes32 hash,
        bytes calldata sig
    ) internal pure returns (address) {
        require(sig.length == 65, "SigVerify: bad sig length");

        bytes32 r;
        bytes32 s;
        uint8   v;

        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }

        // Normalise v
        if (v < 27) v += 27;
        require(v == 27 || v == 28, "SigVerify: invalid v");

        address signer = ecrecover(hash, v, r, s);
        require(signer != address(0), "SigVerify: zero signer");
        return signer;
    }
}
