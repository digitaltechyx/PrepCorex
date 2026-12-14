/**
 * API Route: Upload file to OneDrive
 * Uses same form fields as Google Drive: file, clientName, folderPath
 *
 * White-label partners have no OneDrive. Requests that carry a Firebase ID token, or that
 * arrive on a partner host, are handed to the shared label uploader which stores partner
 * labels in Firebase Storage (see /api/labels/upload). PrepCorex master behavior is unchanged.
 */

import { NextRequest, NextResponse } from "next/server";
import {
  handleLabelUploadPost,
  isAllowedLabelMimeType,
  normalizeLabelFileName,
  uploadLabelToOneDrive,
} from "@/lib/label-upload-server";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";

async function isPartnerHost(request: NextRequest): Promise<boolean> {
  try {
    const resolved = await resolveOrganizationForHost(readAppHostFromHeaders(request.headers));
    return resolved.ok && !resolved.organization.isMaster;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  try {
    const hasBearer = (request.headers.get("authorization") || "").startsWith("Bearer ");
    if (hasBearer || (await isPartnerHost(request))) {
      return handleLabelUploadPost(request);
    }

    const formData = await request.formData();
    const file = formData.get("file") as File;
    const clientName = formData.get("clientName") as string;
    const folderPath = formData.get("folderPath") as string;
    const suggestedFileName = formData.get("fileName") as string | null;

    if (!file || !clientName || !folderPath) {
      return NextResponse.json(
        { error: "Missing required fields: file, clientName, or folderPath" },
        { status: 400 }
      );
    }

    if (!isAllowedLabelMimeType(file.type)) {
      return NextResponse.json(
        { error: "Only PDF files and images (JPG, PNG) are allowed" },
        { status: 400 }
      );
    }

    const result = await uploadLabelToOneDrive({
      origin: request.nextUrl.origin,
      buffer: Buffer.from(await file.arrayBuffer()),
      contentType: file.type,
      folderPath,
      fileName: normalizeLabelFileName(file, suggestedFileName),
    });
    return NextResponse.json(result.body, { status: result.status });
  } catch (error: unknown) {
    console.error("OneDrive upload error:", error);
    return NextResponse.json({ error: "Label upload failed." }, { status: 500 });
  }
}
