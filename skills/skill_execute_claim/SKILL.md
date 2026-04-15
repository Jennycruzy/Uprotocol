# skill_execute_claim

**Version:** 1.0.0  
**Standard:** SKILL.md v1  
**Author:** Universal Credit Protocol

---

## Purpose

Execute the on-chain `claimCredit()` transaction against any compliant `UniversalCreditVault`. Handles X Layer confirmation delays (up to 60 seconds) with exponential backoff polling.

---

## Inputs

| Parameter          | Type    | Required | Description                                              |
|--------------------|---------|----------|----------------------------------------------------------|
| `vaultAddress`     | string  | yes      | Target vault address (vault-agnostic, no hardcode)       |
| `amount`           | bigint  | yes      | Approved credit amount (from Judge approval)             |
| `score`            | number  | yes      | Risk score from Judge (0–100)                            |
| `signature`        | string  | yes      | 65-byte hex signature from Judge                         |

---

## Outputs

```typescript
{
  success: boolean;
  transactionHash?: string;
  receipt?: {
    transactionHash: string;
    blockNumber: number;
    status: 0 | 1;         // 0 = reverted, 1 = success
    gasUsed: bigint;
    confirmations: number;
  };
  newDebt?: bigint;        // agent's debt after claim
  error?: string;
}
```

---

## Logic

1. Validate all inputs (address, amount bounds, signature format)
2. Read pre-tx state: `nextNonce`, `debt(agent)` from vault
3. Estimate gas + 20% headroom
4. Submit `claimCredit(amount, score, signature)` transaction
5. Emit `submitted` status update
6. **Exponential backoff polling loop:**
   - Initial delay: 2s
   - Multiplier: ×2 per retry
   - Max delay: 16s per attempt
   - Timeout: 60s total (X Layer SLA)
   - Emit `pending` status on each retry
7. On receipt: validate status = 1 (success)
8. Read post-tx `debt(agent)` to confirm accounting
9. Emit `confirmed` status with block number

---

## Polling Configuration

| Setting              | Default | Description                        |
|----------------------|---------|------------------------------------|
| `maxWaitMs`          | 60000   | Total timeout (X Layer max delay)  |
| `initialBackoffMs`   | 2000    | First retry delay                  |
| `maxBackoffMs`       | 16000   | Cap on any single retry delay      |
| `backoffMultiplier`  | 2       | Exponential growth factor          |

---

## Vault-Agnostic Design

`vaultAddress` is always a runtime parameter. No addresses are hardcoded.

---

## Error Handling

| Condition                  | Behaviour                                  |
|----------------------------|--------------------------------------------|
| Invalid signature format   | Throws before submitting tx                |
| Vault state read failure   | Returns `{ success: false, error }`        |
| TX submission failure      | Returns `{ success: false, error }`        |
| TX reverts on-chain        | Returns `{ success: false, receipt }`      |
| Confirmation timeout (60s) | Returns `{ success: false, error }`        |
| RPC errors during polling  | Logs warning, continues polling            |

---

## Example

```typescript
const result = await skillExecuteClaim(
  {
    vaultAddress: "0xVaultAddress...",
    amount:       5_000_000n,
    score:        80,
    signature:    "0x...65bytes...",
  },
  process.env.AGENT_PRIVATE_KEY!
);

if (result.success) {
  console.log("Credit claimed! tx:", result.transactionHash);
  console.log("New debt:", result.newDebt);
}
```
