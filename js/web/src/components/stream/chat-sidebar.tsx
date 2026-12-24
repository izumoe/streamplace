import type { LivestreamStore } from "@streamplace/core";
import { formatHandle } from "@streamplace/core";
import { IconChevronRight, IconExternalLink } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { SidebarContent, SidebarFooter, SidebarHeader } from "../ui/sidebar";
import { ChatInput } from "./chat-input";
import { ChatPanel } from "./chat-panel";

export function ChatSidebar({
  store,
  onClose,
  avatar,
}: {
  store: LivestreamStore;
  onClose?: () => void;
  avatar?: string;
}) {
  const { t } = useTranslation("common");
  const state = useStore(
    store,
    useShallow((s) => ({
      livestream: s.livestream,
      viewers: s.viewers,
    })),
  );

  const author = state.livestream?.author;
  return (
    <div className="wide:border-l wide:border-(--color-border) flex min-h-0 flex-1 flex-col bg-(--color-surface)">
      <SidebarHeader className="wide:flex hidden h-10 justify-center border-b border-(--color-border) bg-(--color-surface) px-3 py-0">
        <div className="flex items-center gap-2">
          <div className="flex-1 text-sm font-medium text-(--color-fg)">
            {t("chat", { defaultValue: "Chat" })}
          </div>
          <div className="flex items-center gap-1">
            <a
              href={`/chat-popout/${encodeURIComponent(author ? formatHandle(author) : "")}`}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded p-1 text-(--color-fg-muted) transition-colors hover:bg-(--color-surface-hover) hover:text-(--color-fg)"
              title={t("chat-pop-out")}
              aria-label={t("chat-pop-out")}
            >
              <IconExternalLink stroke={1.8} className="size-3.5" />
            </a>

            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="shrink-0 rounded p-1 text-(--color-fg-muted) transition-colors hover:bg-(--color-surface-hover) hover:text-(--color-fg)"
                aria-label={t("chat-close")}
              >
                <IconChevronRight stroke={1.8} className="size-4" />
              </button>
            )}
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent className="overflow-hidden p-0!">
        <ChatPanel store={store} />
      </SidebarContent>

      <SidebarFooter className="border-t border-(--color-border)">
        <ChatInput store={store} />
      </SidebarFooter>
    </div>
  );
}
