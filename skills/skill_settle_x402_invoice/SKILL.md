# skill_settle_x402_invoice

**Version:** 1.0.0  
**Standard:** SKILL.md v1  
**Author:** Universal Credit Protocol

---

## Purpose

Meta-skill that intercepts HTTP 402 Payment Required errors and automatically settles them using:
1. Agent's existing balance (if sufficient)
2. Credit drawn from a `UniversalCreditVault` (if balance insufficient)
3. A hybrid of both

This is the "Visa moment" — an agent with zero balance can still complete a payment, then repay via `RevenueRouter` as revenue arrives.

---

## Inputs

| Parameter          | Type    | Required | Description                                              |
|--------------------|---------|----------|----------------------------------------------------------|
| `url`              | string  | yes      | URL or endpoint that returned 402                        |
| `amount`           | bigint  | yes      | Invoice amount in asset's smallest unit                  |
| `asset`            | string  | yes      | ERC20 token address for payment                          |
| `vaultAddress`     | string  | yes      | Credit vault to draw from (vault-agnostic)               |
| `agentAddress`     | string  | yes      | Agent's EVM address                                      |
| `currentBalance`   | bigint  | yes      | Agent's current asset balance                            |

---

## Outputs

```typescript
{
  success: boolean;
  fundingSource: "existing_balance" | "credit_claimed" | "hybrid";
  creditClaimed?: bigint;     // amount drawn from vault
  paymentTxHash?: string;     // settlement transaction hash
  claimTxHash?: string;       // credit claim tx hash (if credit used)
  error?: string;
}
```

---

## Full Flow

```
HTTP 402 Detected
      │
      ▼
Check agent balance
      │
      ├─ balance >= amount ──────────────────► Pay directly
      │
      └─ balance < amount
            │
            ▼
      Compute shortfall = amount - balance
            │
            ▼
      skill_get_underwriting(shortfall)
            │
            ├─ rejected ──────────────────────► Return failure
            │
            └─ approved
                  │
                  ▼
            skill_execute_claim(approval)
                  │
                  ├─ failed ────────────────────► Return failure
                  │
                  └─ success
                        │
                        ▼
                  Verify post-claim balance
                        │
                        ▼
                  Execute payment
                        │
                        ▼
                  ✓ Settlement complete
```

---

## Helper: withX402Handling

Wraps any async operation with automatic 402 interception:

```typescript
const result = await withX402Handling(
  () => fetch("https://api.xlayer.service/premium"),
  { url, asset, vaultAddress, agentAddress, currentBalance: 0n },
  agentPrivateKey,
  judgeUnderwrite,
  paymentExecutor
);
// If the fetch returned 402, credit was claimed and payment was made.
// result.data contains the response from the retried request.
```

---

## x402 Protocol Parsing

Parses payment requirements from:
- `x-payment-required` header
- `x-accepts-payment` header  
- JSON body with fields: `amount`, `asset`, `payTo`, `description`

---

## Vault-Agnostic Design

`vaultAddress` is a runtime parameter. This skill works with any deployed `UniversalCreditVault` on any chain.

---

## Error Handling

| Condition                      | Behaviour                                    |
|--------------------------------|----------------------------------------------|
| Balance sufficient             | Skip credit path, pay directly               |
| Underwriting rejected          | Return failure with rejection reason         |
| Credit claim tx reverts        | Return failure with on-chain error           |
| Post-claim balance insufficient| Return failure (shortfall > credit ceiling)  |
| Payment execution fails        | Return failure with payment error            |
| 402 with unparseable amount    | Throw descriptive error                      |
