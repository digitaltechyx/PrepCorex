/**
 * API Route: upload an outbound shipping label.
 *
 * Form fields (same as /api/onedrive/upload, plus clientUserId):
 *   file, clientName, folderPath, fileName?, clientUserId?
 * Header: Authorization: Bearer <Firebase ID token>
 *
 * - White-label partner org (resolved from the client's organizationId) →
 *   Firebase Storage `shipping-labels/{orgId}/{client}/{yyyy}/{mm}/{dd}/{file}`
 * - PrepCorex master → OneDrive (existing behavior)
 */
import { NextRequest } from "next/server";
import { handleLabelUploadPost } from "@/lib/label-upload-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  return handleLabelUploadPost(request);
}
