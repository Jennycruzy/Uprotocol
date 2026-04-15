# skill_get_underwriting

**Version:** 1.0.0  
**Standard:** SKILL.md v1  
**Author:** Universal Credit Protocol

---

## Purpose

Obtain a cryptographically signed credit approval from the Judge AI underwriter for a given borrower/vault pair.

---

## Inputs

| Parameter          | Type    | Required | Description                                              |
|--------------------|---------|----------|----------------------------------------------------------|
| `borrowerAddress`  | string  | yes      | EVM address of the borrowing agent (no hardcoded value)  |
| `vaultAddress`     | string  | yes      | Address of the target `UniversalCreditVault`             |
| `requestedAmount`  | bigint  | yes      | Credit draw-down in asset's smallest unit (e.g. µUSDT)   |

---

## Outputs

```typescript
{
  status: "approved" | "rejected";
  approval?: {           // only when status === "approved"
    borrower: string;
    vault: string;
    amount: bigint;
    score: number;
    nonce: bigint;
    signature: string;   // 65-byte hex — pass directly to skill_execute_claim
    expiresAt: number;   // unix timestamp; signature invalid after this
  };
  score: number;         // 0–100
  approvedAmount: bigint;
  reason?: string;       // rejection reason
  flags?: string[];
}
```

---

## Logic

1. Validate `borrowerAddress` and `vaultAddress` (strict EVM checks)
2. Read `debt(borrower)` and `availableCredit(borrower)` from vault
3. If `availableCredit === 0` → return rejection (ceiling reached)
4. Cap `requestedAmount` to `availableCredit` if needed
5. Call Judge MCP `underwrite_credit` tool
6. Parse and validate response
7. Return approval (with signature) or rejection

---

## Vault-Agnostic Design

`vaultAddress` is **always** a runtime parameter. This skill contains **no hardcoded addresses**. The same skill can underwrite credit from any compliant `UniversalCreditVault` deployment on any network.

---

## Dependencies

- Judge MCP server (`judge/src/index.ts`)
- X Layer RPC (configurable via `X_LAYER_RPC` env var)

---

## Error Handling

| Condition                    | Behaviour                            |
|------------------------------|--------------------------------------|
| Invalid address              | Throws immediately                   |
| Ceiling reached              | Returns rejection without Judge call |
| Judge MCP unreachable        | Throws with descriptive message      |
| Non-JSON Judge response      | Throws parse error                   |
| Score below minimum          | Returns rejection                    |

---

## Example

```typescript
const result = await skillGetUnderwriting(
  {
    borrowerAddress: "0xAgentAddress...",
    vaultAddress:    "0xVaultAddress...",
    requestedAmount: 5_000_000n, // 5 USDT
  },
  judgeUnderwrite // injected MCP caller
);

if (result.status === "approved") {
  // Pass result.approval to skill_execute_claim
}
```
