import { UploadForm } from "@/components/dashboard/upload-form";
import { buttonVariants } from "@/components/ui/button";
import { useNodeAccess } from "@/hooks/use-node-access";
import { useUpload } from "@/hooks/use-upload";
import { useIsReady, useUserProfile } from "@/lib/store/hooks";
import { IconLoader2, IconLock } from "@tabler/icons-react";
import { createFileRoute, Link } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/upload")({
  component: DashboardUploadPage,
});

function DashboardUploadPage() {
  const isReady = useIsReady();
  const userProfile = useUserProfile();
  const nodeAccess = useNodeAccess();
  const upload = useUpload();

  if (!isReady) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <IconLoader2
          stroke={1.8}
          className="animate-spin text-(--color-fg-muted)"
        />
      </div>
    );
  }
  if (!userProfile) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center px-6">
        <p className="text-sm text-(--color-fg-muted)">
          Please log in to upload videos.
        </p>
      </div>
    );
  }

  const canUpload =
    !nodeAccess.nodeMatchesSession ||
    !nodeAccess.data ||
    nodeAccess.data.capabilities.some(
      (capability) => capability.capability === "vod" && capability.allowed,
    );

  if (!canUpload) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
        <div className="mb-4 flex size-12 items-center justify-center rounded-full border border-(--color-border) bg-(--color-surface)">
          <IconLock stroke={1.8} className="size-5 text-(--color-fg-muted)" />
        </div>
        <h1 className="font-display text-lg font-semibold text-(--color-fg)">
          You don't have permission to access this page
        </h1>
        <p className="mt-1.5 max-w-sm text-sm text-(--color-fg-muted)">
          Video uploads are restricted on this node. Reach out to an admin if
          you need access.
        </p>
        <Link
          to="/"
          className={buttonVariants({
            variant: "outline",
            size: "sm",
            className: "mt-5 rounded-full",
          })}
        >
          Back to Home
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-240 px-4 py-4">
      <UploadForm upload={upload} />
    </div>
  );
}
