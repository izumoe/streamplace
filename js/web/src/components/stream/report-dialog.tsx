import { useModerationActions } from "@/hooks/use-moderation-actions";
import { useToast } from "@/hooks/use-toast";
import { useSession } from "@/lib/session";
import { useStore as useAppStore } from "@/lib/store";
import {
  ComAtprotoModerationCreateReport,
  ComAtprotoModerationDefs,
} from "@atproto/api";
import type { LivestreamStore } from "@streamplace/core";
import {
  CheckCircle2,
  Circle,
  EllipsisVertical,
  LoaderCircle,
} from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { com, StreamplaceAgent } from "streamplace";
import { useStore } from "zustand";
import { Button, buttonVariants } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Textarea } from "../ui/textarea";

export type ReportSubject =
  ComAtprotoModerationCreateReport.InputSchema["subject"];

// AT Protocol moderation reason types with labels (mirrors the mobile app).
const REPORT_REASONS = [
  {
    value: ComAtprotoModerationDefs.REASONSPAM,
    labelKey: "report-reason-spam",
    descKey: "report-reason-spam-desc",
  },
  {
    value: ComAtprotoModerationDefs.REASONVIOLATION,
    labelKey: "report-reason-violation",
    descKey: "report-reason-violation-desc",
  },
  {
    value: ComAtprotoModerationDefs.REASONMISLEADING,
    labelKey: "report-reason-misleading",
    descKey: "report-reason-misleading-desc",
  },
  {
    value: ComAtprotoModerationDefs.REASONSEXUAL,
    labelKey: "report-reason-sexual",
    descKey: "report-reason-sexual-desc",
  },
  {
    value: ComAtprotoModerationDefs.REASONRUDE,
    labelKey: "report-reason-rude",
    descKey: "report-reason-rude-desc",
  },
  {
    value: ComAtprotoModerationDefs.REASONOTHER,
    labelKey: "report-reason-other",
    descKey: "report-reason-other-desc",
  },
] as const;

/**
 * File a moderation report against a subject (chat message strongRef,
 * account repoRef, …) with an AT Protocol reason type and optional context.
 */
export function ReportDialog({
  subject,
  onClose,
}: {
  subject: ReportSubject;
  onClose: () => void;
}) {
  const { t } = useTranslation("common");
  const toast = useToast();
  const { submitReport } = useModerationActions();
  const [selectedReason, setSelectedReason] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = useCallback(async () => {
    if (!selectedReason || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await submitReport(subject, selectedReason, comment.trim() || undefined);
      toast.show(t("report-submitted"), "", { duration: 3000 });
      onClose();
    } catch (error) {
      console.error("Failed to submit report:", error);
      setError(t("report-failed"));
    } finally {
      setIsSubmitting(false);
    }
  }, [
    comment,
    isSubmitting,
    onClose,
    selectedReason,
    subject,
    submitReport,
    t,
    toast,
  ]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("report-title")}</DialogTitle>
          <DialogDescription>{t("report-description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          {REPORT_REASONS.map((reason) => {
            const selected = selectedReason === reason.value;
            return (
              <button
                key={reason.value}
                type="button"
                onClick={() => setSelectedReason(reason.value)}
                className={`flex w-full items-center gap-3 rounded-md p-2.5 text-left transition-colors hover:bg-(--color-bg-overlay) ${
                  selected ? "bg-(--color-bg-overlay)" : ""
                }`}
              >
                {selected ? (
                  <CheckCircle2 className="size-5 shrink-0" />
                ) : (
                  <Circle className="size-5 shrink-0 text-(--color-fg-muted)" />
                )}
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">
                    {t(reason.labelKey)}
                  </span>
                  <span className="block text-sm text-(--color-fg-muted)">
                    {t(reason.descKey)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="space-y-2">
          <label
            htmlFor="report-comment"
            className="text-sm text-(--color-fg-muted)"
          >
            {t("report-comments-label")}
          </label>
          <Textarea
            id="report-comment"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={500}
            rows={3}
            placeholder={t("report-comments-placeholder")}
          />
          {error && <p className="text-destructive text-sm">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isSubmitting}>
            {t("cancel")}
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={!selectedReason || isSubmitting}
          >
            {isSubmitting ? (
              <>
                <LoaderCircle className="animate-spin" />{" "}
                {t("report-submitting")}
              </>
            ) : (
              t("report-submit")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type StreamReportMenuProps = (
  | { store: LivestreamStore; livestreamUri?: never; userUri?: never }
  | { store?: never; livestreamUri: string; userUri?: never }
  | { store?: never; livestreamUri?: never; userUri: string }
) & { variant?: "icon" | "button" };

type LivestreamRef = { uri: string; cid?: string };

type ParsedLivestreamUri = {
  repo: com.atproto.repo.getRecord.$Params["repo"];
  collection: "place.stream.livestream";
  rkey: string;
};

function parseLivestreamAtUri(uri: string): ParsedLivestreamUri | null {
  const match = uri.match(/^at:\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)$/);
  if (!match) return null;
  const [, repo, collection, rkey] = match;
  if (
    collection !== "place.stream.livestream" ||
    rkey === "." ||
    rkey === ".." ||
    !repo.startsWith("did:")
  ) {
    return null;
  }
  return {
    repo: repo as ParsedLivestreamUri["repo"],
    collection,
    rkey,
  };
}

function parseUserAtUri(uri: string): string | null {
  const match = uri.match(/^at:\/\/([^/?#]+)$/);
  return match && match[1].startsWith("did:") ? match[1] : null;
}

function ReportMenu({
  children,
  variant = "icon",
}: {
  children: ReactNode;
  variant?: "icon" | "button";
}) {
  const { t } = useTranslation("common");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={buttonVariants({
          variant: variant === "icon" ? "ghost" : "outline",
          size: variant === "icon" ? "icon-sm" : "icon-lg",
        })}
        aria-label={t("report-title")}
        title={t("report-title")}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <EllipsisVertical />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function StreamReportMenuContent({
  authorDid,
  livestream,
  variant,
}: {
  authorDid?: string;
  livestream?: LivestreamRef;
  variant?: "icon" | "button";
}) {
  const { t } = useTranslation("common");
  const { did } = useSession();
  const toast = useToast();
  const nodeUrl = useAppStore((s) => s.url);
  const anonPDSAgent = useAppStore((s) => s.anonPDSAgent);
  const [subject, setSubject] = useState<ReportSubject | null>(null);
  const [resolving, setResolving] = useState(false);

  if (!did) {
    return (
      <ReportMenu variant={variant}>
        <DropdownMenuItem
          onClick={() => useAppStore.getState().openLoginModal()}
        >
          {t("log-in-to-report", {
            defaultValue: "Log in to report this stream",
          })}
        </DropdownMenuItem>
        <DropdownMenuItem className="text-muted-foreground text-xs">
          {t("log-in-to-report-urgent", {
            defaultValue:
              "For urgent matters please contact the node administrator.",
          })}
        </DropdownMenuItem>
      </ReportMenu>
    );
  }

  if (did === authorDid) return null;
  if (!authorDid && !livestream) return null;

  const reportLivestream = async () => {
    if (!livestream || resolving) return;
    let cid = livestream.cid;
    if (!cid) {
      const parsed = parseLivestreamAtUri(livestream.uri);
      if (!parsed) return;
      setResolving(true);
      try {
        const agent = anonPDSAgent ?? new StreamplaceAgent(nodeUrl);
        const record = await agent.client.call(
          com.atproto.repo.getRecord,
          parsed,
        );
        if (!record.cid) {
          throw new Error("Livestream record is missing its CID");
        }
        cid = record.cid;
      } catch (error) {
        console.error("Failed to resolve livestream record:", error);
        toast.show(t("report-failed"), "", { duration: 3000 });
        return;
      } finally {
        setResolving(false);
      }
    }
    setSubject({
      $type: "com.atproto.repo.strongRef",
      uri: livestream.uri,
      cid,
    });
  };

  return (
    <>
      <ReportMenu variant={variant}>
        {livestream && (
          <DropdownMenuItem
            disabled={resolving}
            onClick={() => void reportLivestream()}
          >
            {t("report-live-stream")}
          </DropdownMenuItem>
        )}
        {authorDid && (
          <DropdownMenuItem
            onClick={() =>
              setSubject({
                $type: "com.atproto.admin.defs#repoRef",
                did: authorDid,
              })
            }
          >
            {t("report-something-else")}
          </DropdownMenuItem>
        )}
      </ReportMenu>
      {subject && (
        <ReportDialog subject={subject} onClose={() => setSubject(null)} />
      )}
    </>
  );
}

function StreamReportMenuFromStore({
  store,
  variant = "button",
}: {
  store: LivestreamStore;
  variant?: "icon" | "button";
}) {
  const livestream = useStore(store, (s) => s.livestream);
  return (
    <StreamReportMenuContent
      authorDid={livestream?.author.did}
      livestream={
        livestream ? { uri: livestream.uri, cid: livestream.cid } : undefined
      }
      variant={variant}
    />
  );
}

/**
 * Kebab on a stream with report entry points for the livestream record
 * (strongRef) and channel account (repoRef). Accepts a live LivestreamStore,
 * a livestream AT URI, or a user (repo) AT URI. Hidden from the streamer
 * themselves; logged-out viewers get a login prompt.
 */
export function StreamReportMenu(props: StreamReportMenuProps) {
  const variant = props.variant ?? "button";
  if (props.store) {
    return <StreamReportMenuFromStore store={props.store} variant={variant} />;
  }
  if (props.livestreamUri) {
    const livestream = parseLivestreamAtUri(props.livestreamUri);
    return (
      <StreamReportMenuContent
        authorDid={livestream?.repo}
        livestream={livestream ? { uri: props.livestreamUri } : undefined}
        variant={variant}
      />
    );
  }
  if (props.userUri) {
    return (
      <StreamReportMenuContent
        authorDid={parseUserAtUri(props.userUri) ?? undefined}
        variant={variant}
      />
    );
  }
  return null;
}
