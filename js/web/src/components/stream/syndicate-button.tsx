import { Button } from "@/components/ui/button";
import { useNodeAccess } from "@/hooks/use-node-access";
import { useToast } from "@/hooks/use-toast";
import { usePDSAgent, useStreamplaceUrl } from "@/lib/store/hooks";
import { useSyndication } from "@streamplace/core";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

// Admin-only control to syndicate an account on this node.
export function SyndicateButton({ did }: { did: string }) {
  const { t } = useTranslation("common");
  const { isAdmin } = useNodeAccess();
  const agent = usePDSAgent();
  const url = useStreamplaceUrl();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { state, syndicate } = useSyndication({
    did,
    isAdmin,
    agent,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["node-access", url] }),
        queryClient.invalidateQueries({
          queryKey: ["node-access-grants", url],
        }),
      ]);
    },
    onError: (e) => {
      const message = e instanceof Error ? e.message : undefined;
      toast.show(t("syndicate-failed"), message, { variant: "error" });
    },
  });

  if (!isAdmin || !agent) return null;

  if (state === "syndicated") {
    return (
      <p
        className="text-muted-foreground text-xs"
        data-testid="syndicate-status"
      >
        {t("syndicate-status")}
      </p>
    );
  }
  if (state !== "available" && state !== "submitting") return null;

  return (
    <Button
      size="sm"
      variant="secondary"
      data-testid="syndicate-button"
      disabled={state === "submitting"}
      onClick={syndicate}
    >
      {t("syndicate")}
    </Button>
  );
}
