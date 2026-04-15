/**
 * Universal Credit Skills — Public Entry Point
 *
 * Install:  npm install universal-credit-skills
 * Import:   import { skillGetUnderwriting, skillExecuteClaim, skillSettleX402Invoice } from "universal-credit-skills"
 *
 * All skills are vault-agnostic. Pass vault_address at runtime.
 * No hardcoded addresses anywhere.
 */

export { skillGetUnderwriting }        from "./skill_get_underwriting/index.js";
export type { UnderwritingResult }     from "./skill_get_underwriting/index.js";

export { skillExecuteClaim }           from "./skill_execute_claim/index.js";
export type { ClaimResult }            from "./skill_execute_claim/index.js";

export {
  skillSettleX402Invoice,
  withX402Handling,
  parseX402Response,
}                                      from "./skill_settle_x402_invoice/index.js";
export type {
  X402SettlementResult,
  JudgeCallerFn,
  Http402Details,
}                                      from "./skill_settle_x402_invoice/index.js";
