"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleDashed,
  ExternalLink,
  FileText,
  FileUp,
  Loader2,
  PenLine,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { PlatformDocumentsManagement } from "@/components/admin/platform-documents-management";
import { useToast } from "@/hooks/use-toast";
import { formatPlatformVersionLabel } from "@/lib/platform-document-control";
import { uploadOrgLegalPdf, validateLegalPdfFile } from "@/lib/org-legal-pdf-client";
import {
  PLATFORM_DOCUMENT_LABELS,
  PLATFORM_DOCUMENT_SLUGS,
  type PlatformDocumentSlug,
  type PlatformDocumentSummary,
} from "@/lib/platform-documents-types";

const DESCRIPTIONS: Record<PlatformDocumentSlug, string> = {
  terms: "Pricing, service rules, and commercial terms your clients agree to.",
  privacy: "How you collect, use, and protect client data.",
  msa: "The agreement clients must sign before their account is activated.",
};

/**
 * Required company documents (Terms, Privacy, MSA).
 * Upload a PDF (stored in Firebase Storage) or write the text in the document editor.
 * Both create / update the same org-scoped record that client onboarding uses.
 */
export function PartnerLegalDocumentsPanel({
  organizationId,
  getToken,
  onChanged,
}: {
  organizationId: string;
  getToken: () => Promise<string>;
  /** Fired after any publish so a parent (wizard) can refresh its checklist. */
  onChanged?: () => void;
}) {
  const { toast } = useToast();
  const [docs, setDocs] = useState<Partial<Record<PlatformDocumentSlug, PlatformDocumentSummary>>>({});
  const [loading, setLoading] = useState(true);
  const [uploadingSlug, setUploadingSlug] = useState<PlatformDocumentSlug | null>(null);
  const [progress, setProgress] = useState(0);
  const [editorSlug, setEditorSlug] = useState<PlatformDocumentSlug | null>(null);
  const fileInputs = useRef<Partial<Record<PlatformDocumentSlug, HTMLInputElement | null>>>({});

  const load = useCallback(async () => {
    try {
      const token = await getToken();
      const res = await fetch(
        `/api/platform-documents?organizationId=${encodeURIComponent(organizationId)}`,
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load documents");
      const map: Partial<Record<PlatformDocumentSlug, PlatformDocumentSummary>> = {};
      for (const d of (data.documents || []) as PlatformDocumentSummary[]) map[d.slug] = d;
      setDocs(map);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not load documents",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [getToken, organizationId, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleUpload(slug: PlatformDocumentSlug, file: File | undefined) {
    if (!file) return;
    const problem = validateLegalPdfFile(file);
    if (problem) {
      toast({ variant: "destructive", title: "Cannot upload PDF", description: problem });
      return;
    }
    setUploadingSlug(slug);
    setProgress(0);
    try {
      await uploadOrgLegalPdf({
        organizationId,
        slug,
        file,
        getToken,
        onProgress: setProgress,
      });
      toast({
        title: `${PLATFORM_DOCUMENT_LABELS[slug].shortLabel} published`,
        description: "Clients will now see this PDF. You can also edit the text later.",
      });
      await load();
      onChanged?.();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Upload failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setUploadingSlug(null);
      setProgress(0);
    }
  }

  async function viewDocument(slug: PlatformDocumentSlug) {
    const doc = docs[slug];
    if (doc?.source === "pdf" && doc.pdfUrl) {
      window.open(doc.pdfUrl, "_blank", "noopener,noreferrer");
      return;
    }
    const popup = window.open("", "_blank");
    try {
      const token = await getToken();
      const res = await fetch(
        `/api/platform-documents/${slug}/pdf?organizationId=${encodeURIComponent(organizationId)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Could not open document");
      }
      const href = URL.createObjectURL(await res.blob());
      if (popup) popup.location.href = href;
      else window.open(href, "_blank");
    } catch (e) {
      popup?.close();
      toast({
        variant: "destructive",
        title: "Preview failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    }
  }

  return (
    <div className="space-y-4">
      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading documents…
        </div>
      ) : (
        <div className="space-y-3">
          {PLATFORM_DOCUMENT_SLUGS.map((slug) => {
            const doc = docs[slug];
            const published = Boolean(doc);
            const uploading = uploadingSlug === slug;
            return (
              <div
                key={slug}
                className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div
                    className={
                      published
                        ? "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"
                        : "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700"
                    }
                  >
                    {published ? <CheckCircle2 className="h-5 w-5" /> : <CircleDashed className="h-5 w-5" />}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">
                      {PLATFORM_DOCUMENT_LABELS[slug].shortLabel}{" "}
                      <span className="text-destructive">*</span>
                    </p>
                    <p className="text-xs text-muted-foreground">{DESCRIPTIONS[slug]}</p>
                    <p className="mt-1 text-xs">
                      {published ? (
                        <span className="text-emerald-700">
                          Published {formatPlatformVersionLabel(doc!.version)} ·{" "}
                          {doc!.source === "pdf" ? `PDF${doc!.pdfFileName ? ` (${doc!.pdfFileName})` : ""}` : "Editor text"}
                        </span>
                      ) : (
                        <span className="text-amber-700">Not published yet</span>
                      )}
                    </p>
                    {uploading ? <Progress value={progress} className="mt-2 h-1.5 w-48" /> : null}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 sm:justify-end">
                  <input
                    ref={(el) => {
                      fileInputs.current[slug] = el;
                    }}
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    onChange={(e) => {
                      void handleUpload(slug, e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant={published ? "outline" : "default"}
                    disabled={uploading}
                    onClick={() => fileInputs.current[slug]?.click()}
                  >
                    {uploading ? (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileUp className="mr-1.5 h-3.5 w-3.5" />
                    )}
                    {published ? "Replace PDF" : "Upload PDF"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setEditorSlug(editorSlug === slug ? null : slug)}
                  >
                    <PenLine className="mr-1.5 h-3.5 w-3.5" />
                    {editorSlug === slug ? "Close editor" : published ? "Edit text" : "Write in editor"}
                  </Button>
                  {published ? (
                    <Button type="button" size="sm" variant="ghost" onClick={() => void viewDocument(slug)}>
                      <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                      View
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <FileText className="h-3.5 w-3.5" />
            PDFs up to 25 MB are stored in Firebase Storage. Every upload also creates an editable record you
            can revise later (each save archives the previous version).
          </p>
        </div>
      )}

      {editorSlug ? (
        <div className="relative">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="absolute right-2 top-2 z-10 h-7 w-7"
            onClick={() => setEditorSlug(null)}
            aria-label="Close editor"
          >
            <X className="h-4 w-4" />
          </Button>
          <PlatformDocumentsManagement
            organizationId={organizationId}
            initialSlug={editorSlug}
            onSaved={() => {
              void load();
              onChanged?.();
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
