"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RichTextEditor } from "@/components/admin/rich-text-editor";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import type { PlatformDocumentSection } from "@/lib/platform-documents-types";
import {
  parseDocumentVersionInput,
  suggestNextDocumentVersion,
} from "@/lib/document-version-utils";
import { formatPlatformVersionLabel } from "@/lib/platform-document-control";
import {
  WHITE_LABEL_PARTNER_DOCUMENT_LABELS,
  WHITE_LABEL_PARTNER_DOCUMENT_SLUGS,
  type WhiteLabelPartnerDocument,
  type WhiteLabelPartnerDocumentSlug,
} from "@/lib/white-label-partner-types";
import { ExternalLink, Loader2, Plus, Save, Trash2 } from "lucide-react";

export function WhiteLabelPartnerDocumentsManagement() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [slug, setSlug] = useState<WhiteLabelPartnerDocumentSlug>("msa");
  const [configured, setConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [sections, setSections] = useState<PlatformDocumentSection[]>([]);
  const [version, setVersion] = useState(1);
  const [newVersionInput, setNewVersionInput] = useState("1.0");

  const loadDocument = useCallback(
    async (nextSlug: WhiteLabelPartnerDocumentSlug) => {
      setLoading(true);
      try {
        const res = await fetch(`/api/white-label-partner-documents/${nextSlug}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load document");
        const doc = data.document as WhiteLabelPartnerDocument;
        const isConfigured = Boolean(data.configured);
        setConfigured(isConfigured);
        setTitle(doc.title);
        setSubtitle(doc.subtitle || "");
        setSections(doc.sections.length ? doc.sections : [{ title: "Section 1", body: "" }]);
        setVersion(doc.version || 1);
        setNewVersionInput(isConfigured ? suggestNextDocumentVersion(doc.version) : "1.0");
      } catch (e) {
        toast({
          variant: "destructive",
          title: "Could not load white-label document",
          description: e instanceof Error ? e.message : "Unknown error",
        });
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    void loadDocument(slug);
  }, [slug, loadDocument]);

  async function handleSave() {
    if (!user) return;
    let nextVersion: number;
    try {
      nextVersion = parseDocumentVersionInput(newVersionInput);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Invalid version",
        description: e instanceof Error ? e.message : "Enter a valid version number.",
      });
      return;
    }
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/white-label-partner-documents/${slug}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ title, subtitle, sections, version: nextVersion }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save");
      toast({
        title: "White-label document saved",
        description: `${formatPlatformVersionLabel(data.document.version)} is now live on the partner apply page.`,
      });
      await loadDocument(slug);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Save failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>White-label partner documents</CardTitle>
        <CardDescription>
          These MSA, Terms, and Privacy Policy versions are shown on the public partner apply page.
          They are separate from PrepCorex client legal templates and from each partner&apos;s own client documents.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="w-full max-w-md space-y-1">
            <Label>Document</Label>
            <Select value={slug} onValueChange={(v) => setSlug(v as WhiteLabelPartnerDocumentSlug)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WHITE_LABEL_PARTNER_DOCUMENT_SLUGS.map((item) => (
                  <SelectItem key={item} value={item}>
                    {WHITE_LABEL_PARTNER_DOCUMENT_LABELS[item].shortLabel}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => window.open(`/api/white-label-partner-documents/${slug}/pdf`, "_blank")}>
              <ExternalLink className="mr-2 h-4 w-4" />
              Preview PDF
            </Button>
            <Button type="button" onClick={() => void handleSave()} disabled={saving || loading}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Save version
            </Button>
          </div>
        </div>

        {!configured && !loading ? (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Starter text is live on the apply page. Save a version to publish your edited copy.
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Current live version: <strong>{formatPlatformVersionLabel(version)}</strong>
          </p>
        )}

        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1">
            <Label>Title</Label>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} disabled={loading} />
          </div>
          <div className="space-y-1">
            <Label>Version for next save</Label>
            <Input value={newVersionInput} onChange={(e) => setNewVersionInput(e.target.value)} disabled={loading} />
          </div>
        </div>
        <div className="space-y-1">
          <Label>Subtitle</Label>
          <Input value={subtitle} onChange={(e) => setSubtitle(e.target.value)} disabled={loading} />
        </div>

        {loading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-4">
            {sections.map((section, index) => (
              <div key={`${slug}-${index}`} className="space-y-2 rounded-lg border p-3">
                <div className="flex items-center gap-2">
                  <Input
                    value={section.title}
                    onChange={(e) =>
                      setSections((prev) =>
                        prev.map((row, i) => (i === index ? { ...row, title: e.target.value } : row))
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={() => setSections((prev) => prev.filter((_, i) => i !== index))}
                    disabled={sections.length <= 1}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <RichTextEditor
                  value={section.body}
                  onChange={(body) =>
                    setSections((prev) => prev.map((row, i) => (i === index ? { ...row, body } : row)))
                  }
                />
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              onClick={() => setSections((prev) => [...prev, { title: `Section ${prev.length + 1}`, body: "" }])}
            >
              <Plus className="mr-2 h-4 w-4" />
              Add section
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
