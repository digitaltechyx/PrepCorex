"use client";

import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { adminBatchReceiveInboundRequests } from "@/lib/admin-warehouse-override";
import { isDefaultNj2Warehouse } from "@/lib/warehouse-display";
import { loadScopedWarehousesForCurrentUser } from "@/lib/org-warehouse-scope-client";
import { clientUsesWarehouseOps } from "@/lib/org-warehouse-scope";
import { fulfillInboundWithoutWarehouse } from "@/lib/legacy-inbound-fulfill";
import type { LexiInboundCompletePayload } from "@/lib/lexi/types";
import type { UserProfile } from "@/types";

async function pickDefaultWarehouseId(): Promise<string | null> {
  const scoped = await loadScopedWarehousesForCurrentUser();
  const active = scoped.filter((w) => w.active !== false);
  const nj2 = active.find((w) => isDefaultNj2Warehouse(w.name));
  return nj2?.id ?? active[0]?.id ?? null;
}

export async function lexiCompleteInboundOnClient(
  payload: LexiInboundCompletePayload,
  operatorId: string
): Promise<{ message: string; putawayDestination?: string }> {
  const clientSnap = await getDoc(doc(db, "users", payload.clientUserId));
  const usesWarehouseOps = clientUsesWarehouseOps((clientSnap.data() || {}) as UserProfile);
  if (!usesWarehouseOps) {
    const stocked = await fulfillInboundWithoutWarehouse({
      clientUserId: payload.clientUserId,
      requestId: payload.requestId,
      adminUid: operatorId,
    });
    return {
      message:
        stocked.quantityAdded > 0
          ? `Inbound complete for #${payload.requestId}. ${stocked.quantityAdded} unit(s) added to inventory.`
          : `Inbound #${payload.requestId} was already completed.`,
    };
  }

  const warehouseId = payload.warehouseId ?? (await pickDefaultWarehouseId());
  if (!warehouseId) {
    throw new Error("No active warehouse found. Configure a warehouse first.");
  }

  const result = await adminBatchReceiveInboundRequests({
    items: [
      {
        clientUserId: payload.clientUserId,
        requestId: payload.requestId,
        clientDisplayName: payload.clientUserName,
      },
    ],
    shared: {
      warehouseId,
      binPath: payload.useDefaultBin ? null : payload.binPath ?? null,
      stagingArea: null,
      operatorId,
      notes: "Completed via LEXI assistant",
    },
  });

  const err = result.errors[0];
  if (err) throw new Error(err.error);

  const ok = result.results[0];
  if (!ok) throw new Error("Receive did not complete.");

  return {
    message: `Receive complete for #${payload.requestId}. Putaway: ${ok.putawayDestination}.`,
    putawayDestination: ok.putawayDestination,
  };
}
