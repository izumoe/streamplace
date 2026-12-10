import {
  Button,
  Text,
  useIsAdmin,
  usePDSAgent,
  useToast,
  useTranslation,
} from "@streamplace/components";
import { useSyndication } from "@streamplace/core";

// Admin-only control to syndicate an account on this node.
export function SyndicateButton({ did }: { did: string }) {
  const { t } = useTranslation("common");
  const isAdmin = useIsAdmin();
  const agent = usePDSAgent();
  const toast = useToast();
  const { state, syndicate } = useSyndication({
    did,
    isAdmin,
    agent,
    onError: (e) => {
      const message = e instanceof Error ? e.message : undefined;
      toast.show(t("syndicate-failed"), message, { variant: "error" });
    },
  });

  if (!isAdmin || !agent) return null;

  if (state === "syndicated") {
    return (
      <Text color="muted" testID="syndicate-status">
        {t("syndicate-status")}
      </Text>
    );
  }
  if (state !== "available" && state !== "submitting") return null;

  return (
    <Button
      size="sm"
      variant="secondary"
      width="min"
      testID="syndicate-button"
      loading={state === "submitting"}
      onPress={syndicate}
    >
      {t("syndicate")}
    </Button>
  );
}
