"use client";

import { useEffect, useState } from "react";
import { Check, Loader2, Pencil, X } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { renameProofOfDeliveryFileClient } from "@/lib/proof-of-delivery-client";
import type { ProofOfDeliveryFile } from "@/lib/proof-of-delivery";

type Props = {
  file: ProofOfDeliveryFile;
  canRename: boolean;
  onRenamed: (file: ProofOfDeliveryFile) => void;
};

export function ProofOfDeliveryFileName({ file, canRename, onRenamed }: Props) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(file.fileName);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(file.fileName);
  }, [file.fileName, editing]);

  async function save() {
    if (!user || saving) return;
    const next = draft.trim();
    if (!next) {
      toast({
        variant: "destructive",
        title: "Name required",
        description: "Enter a file name.",
      });
      return;
    }
    if (next === file.fileName) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      const updated = await renameProofOfDeliveryFileClient(user, file.id, next);
      onRenamed(updated);
      setEditing(false);
      toast({ title: "File renamed" });
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not rename",
        description: error instanceof Error ? error.message : "Try again",
      });
    } finally {
      setSaving(false);
    }
  }

  if (!canRename) {
    return <p className="font-medium truncate">{file.fileName}</p>;
  }

  if (editing) {
    return (
      <div className="flex min-w-0 items-center gap-1">
        <Input
          value={draft}
          disabled={saving}
          className="h-8 font-medium"
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setEditing(false);
              setDraft(file.fileName);
            }
          }}
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-8 w-8 shrink-0"
          disabled={saving}
          title="Save name"
          onClick={() => void save()}
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Check className="h-4 w-4" />
          )}
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-8 w-8 shrink-0"
          disabled={saving}
          title="Cancel"
          onClick={() => {
            setEditing(false);
            setDraft(file.fileName);
          }}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-1">
      <p className="min-w-0 flex-1 truncate font-medium" title={file.fileName}>
        {file.fileName}
      </p>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="h-7 w-7 shrink-0"
        title="Rename file"
        onClick={() => {
          setDraft(file.fileName);
          setEditing(true);
        }}
      >
        <Pencil className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
