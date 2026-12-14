/**
 * Back-compat re-export. Partner/client auth lives in partner-client-auth.ts
 * so inbound, returns, shipments, and other white-label ops share one gate.
 */
export {
  assertCanManageClientUser,
  assertCanSubmitInboundForUser,
} from "@/lib/partner-client-auth";
