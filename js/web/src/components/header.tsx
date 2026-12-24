import { formatHandle, formatHandleWithAt } from "@streamplace/core";
import {
  IconArrowRight,
  IconBroadcast,
  IconFileText,
  IconLogout,
  IconSearch,
  IconSettings,
  IconShield,
  IconUpload,
  IconX,
} from "@tabler/icons-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { place } from "streamplace";
import useAvatars from "../hooks/use-avatars";
import { useNodeAccess } from "../hooks/use-node-access";
import { useNodeActorSearch } from "../hooks/use-node-actor-search";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { useSiteTitle, useUserProfile } from "../lib/store/hooks";
import StreamplaceSvg from "./svg/streamplace-bw";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import { SidebarTrigger } from "./ui/sidebar";

export default function Header() {
  const { t } = useTranslation("common");
  const { state } = useSession();
  const userProfile = useUserProfile();
  const siteTitle = useSiteTitle();
  const logo = useStore((state) => state.branding?.mainLogo?.data);
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  useAvatars(state.status === "authenticated" ? [state.session.did] : []);

  const did = state.status === "authenticated" ? state.session.did : null;
  const avatar = userProfile?.avatar;
  const handle = userProfile ? formatHandleWithAt(userProfile) : undefined;
  const displayName =
    userProfile?.displayName ||
    (userProfile ? formatHandle(userProfile) : undefined);

  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const { results, searching, error } = useNodeActorSearch(query, 8);
  const [open, setOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const resultDids = results.map((r) => r.did);
  const avatars = useAvatars(resultDids);

  const handleChange = (value: string) => {
    setQuery(value);
    setHighlightIndex(-1);
    setOpen(Boolean(value.trim()));
  };

  const selectResult = useCallback(
    (actor: place.stream.live.searchActorsTypeahead.Actor) => {
      setQuery("");
      setOpen(false);
      navigate({ to: "/$user", params: { user: formatHandle(actor) } });
    },
    [navigate],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIndex((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIndex((i) => Math.max(i - 1, -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (highlightIndex >= 0 && results[highlightIndex]) {
        selectResult(results[highlightIndex]);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  useEffect(() => setHighlightIndex(-1), [results]);

  // Scroll highlighted item into view.
  useEffect(() => {
    if (highlightIndex < 0 || !resultsRef.current) return;
    const el = resultsRef.current.children[highlightIndex] as HTMLElement;
    el?.scrollIntoView({ block: "nearest" });
  }, [highlightIndex]);

  const clearSearch = () => {
    setQuery("");
    setOpen(false);
    inputRef.current?.focus();
  };

  return (
    <>
      <header className="bg-sidebar sticky top-0 z-40 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-(--color-border) px-3">
        {/* logo */}
        <div className="fixed top-2.5 left-3.5 z-50 flex items-center gap-2">
          {logo && failedLogo !== logo ? (
            <img
              src={logo}
              alt=""
              className="h-6 w-6 object-contain"
              onError={() => setFailedLogo(logo)}
            />
          ) : (
            <StreamplaceSvg className="h-6 w-6" />
          )}
          <h1 className="font-display hidden text-base font-semibold md:block">
            {siteTitle}
          </h1>
          <SidebarTrigger />
        </div>

        {/* search bar */}
        <div
          ref={containerRef}
          className="ml-20 flex flex-1 justify-end sm:ml-40 sm:justify-center"
        >
          <Link
            to="/search"
            search={{ q: undefined }}
            aria-label={t("search-placeholder")}
            className="flex size-8 items-center justify-center rounded-full border border-(--color-border) bg-(--color-bg) text-(--color-fg-muted) transition-colors hover:border-(--color-border-strong) hover:text-(--color-fg) sm:hidden"
          >
            <IconSearch stroke={1.8} className="size-4" />
          </Link>

          <div className="relative hidden w-full max-w-sm sm:block">
            <div className="relative flex items-center">
              <IconSearch
                stroke={1.8}
                className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-(--color-fg-muted)"
              />
              <Input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(e) => handleChange(e.target.value)}
                onKeyDown={handleKeyDown}
                onFocus={() => {
                  if (query.trim() && results.length > 0) setOpen(true);
                }}
                placeholder={t("search-placeholder")}
                aria-label={t("search-placeholder")}
                role="combobox"
                aria-expanded={open && Boolean(query.trim())}
                aria-controls="header-search-results"
                aria-activedescendant={
                  highlightIndex >= 0
                    ? `header-search-result-${highlightIndex}`
                    : undefined
                }
                className="h-8 rounded-full border-(--color-border) bg-(--color-bg) pr-8 pl-8 text-sm focus-visible:border-(--color-border-strong) [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={clearSearch}
                  aria-label={t("close")}
                  className="absolute right-1.5 text-(--color-fg-muted) hover:text-(--color-fg)"
                >
                  <IconX stroke={1.8} className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>

            {/* results dropdown */}
            {open && Boolean(query.trim()) && (
              <div
                ref={resultsRef}
                id="header-search-results"
                role="listbox"
                className="absolute top-full right-0 left-0 z-50 mt-1 max-h-80 overflow-hidden overflow-y-auto rounded-md border border-(--color-border) bg-(--color-bg-elevated) shadow-md"
              >
                {searching && results.length === 0 && (
                  <div
                    className="flex items-center justify-center py-6"
                    role="status"
                    aria-label={t("loading")}
                  >
                    <div className="h-4 w-4 animate-spin rounded-full border-2 border-(--color-border) border-t-(--color-accent)" />
                  </div>
                )}
                {error && (
                  <p role="alert" className="px-3 py-2 text-sm">
                    {t("search-failed")}
                  </p>
                )}
                {!searching && !error && results.length === 0 && (
                  <p className="px-3 py-2 text-sm">
                    {t("no-results-for", { query })}
                  </p>
                )}
                {results.map((actor, i) => (
                  <Button
                    key={actor.did}
                    id={`header-search-result-${i}`}
                    type="button"
                    role="option"
                    aria-selected={i === highlightIndex}
                    variant="ghost"
                    onClick={() => selectResult(actor)}
                    onMouseEnter={() => setHighlightIndex(i)}
                    className={`h-auto w-full justify-start gap-2.5 rounded-none px-3 py-2 text-left font-normal ${
                      i === highlightIndex
                        ? "bg-(--color-bg-overlay)"
                        : "hover:bg-(--color-bg-overlay)"
                    }`}
                  >
                    {avatars[actor.did]?.avatar ? (
                      <img
                        src={avatars[actor.did].avatar}
                        alt=""
                        className="h-7 w-7 shrink-0 rounded-full bg-(--color-bg) object-cover"
                      />
                    ) : (
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-(--color-border) bg-(--color-bg-overlay) text-xs font-medium text-(--color-fg-muted)">
                        {(
                          avatars[actor.did]?.displayName?.[0] ||
                          formatHandle(actor)[0] ||
                          "?"
                        ).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-(--color-fg)">
                        {avatars[actor.did]?.displayName || formatHandle(actor)}
                      </div>
                      <div className="truncate text-xs text-(--color-fg-muted)">
                        {formatHandleWithAt(actor)}
                      </div>
                    </div>
                  </Button>
                ))}
                <div className="flex w-full items-center justify-center border-t">
                  <Link
                    to="/search"
                    search={{ q: query || undefined }}
                    onClick={() => setOpen(false)}
                    className="flex items-center gap-2 py-2 text-center text-sm text-(--color-accent) transition-colors hover:bg-(--color-bg-overlay)"
                  >
                    {t("more-results")}{" "}
                    <IconArrowRight
                      stroke={1.8}
                      className="inline h-3.5 w-3.5"
                    />
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>

        <UserProfile
          did={did}
          displayName={displayName}
          t={t}
          handle={handle}
          avatar={avatar}
        />
      </header>
    </>
  );
}

export function UserProfile({
  did,
  displayName,
  t,
  handle,
  avatar,
}: {
  did: string | null;
  displayName: string | undefined;
  t: any;
  handle: string | undefined;
  avatar: string | undefined;
}) {
  const { signOut } = useSession();
  const navigate = useNavigate();
  const nodeAccess = useNodeAccess();
  const capabilities = nodeAccess.data?.capabilities;
  const canStream =
    !nodeAccess.nodeMatchesSession || !capabilities
      ? true
      : capabilities.some((c) => c.capability === "streamer" && c.allowed);
  const canUpload =
    capabilities?.some((c) => c.capability === "vod" && c.allowed) === true;

  return (
    <div className="flex shrink-0 items-center gap-2">
      <nav className="flex items-center gap-2">
        {did ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  data-testid="user-menu-trigger"
                  className="focus-visible:outline-ring flex size-8 items-center justify-center rounded-full border border-(--color-border) bg-(--color-bg) transition-colors hover:border-(--color-border-strong) focus-visible:outline-2 focus-visible:outline-offset-2"
                  title={
                    displayName ? t("signed-in-as", { handle }) : t("profile")
                  }
                  aria-label={
                    displayName ? t("signed-in-as", { handle }) : t("profile")
                  }
                >
                  {avatar ? (
                    <img
                      src={avatar}
                      alt=""
                      className="size-8 rounded-full bg-(--color-bg) object-cover"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display =
                          "none";
                      }}
                    />
                  ) : (
                    <span className="text-xs font-medium text-(--color-fg-muted)">
                      {(displayName?.[0] || handle?.[0] || "?").toUpperCase()}
                    </span>
                  )}
                </button>
              }
            />
            <DropdownMenuContent
              align="end"
              sideOffset={8}
              className="w-56 border border-(--color-border) bg-(--color-surface-elevated)"
            >
              <DropdownMenuGroup>
                <DropdownMenuLabel className="px-2 py-1.5">
                  <div className="truncate text-sm font-medium text-(--color-fg)">
                    {displayName || handle}
                  </div>
                  {handle && (
                    <div className="truncate text-xs font-normal text-(--color-fg-muted)">
                      {handle}
                    </div>
                  )}
                </DropdownMenuLabel>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                {canStream && (
                  <DropdownMenuItem
                    onClick={() => void navigate({ to: "/dashboard" })}
                  >
                    <IconBroadcast stroke={1.8} />
                    <span>{t("nav-studio", { defaultValue: "Studio" })}</span>
                  </DropdownMenuItem>
                )}
                {canUpload && (
                  <DropdownMenuItem
                    onClick={() => void navigate({ to: "/dashboard/upload" })}
                  >
                    <IconUpload stroke={1.8} />
                    <span>
                      {t("nav-upload-video", { defaultValue: "Upload video" })}
                    </span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() => void navigate({ to: "/settings" })}
                >
                  <IconSettings stroke={1.8} />
                  <span>{t("nav-settings")}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => void navigate({ to: "/terms" })}
                >
                  <IconFileText stroke={1.8} />
                  <span>{t("nav-terms", { defaultValue: "Terms" })}</span>
                </DropdownMenuItem>
                {nodeAccess.isAdmin && (
                  <DropdownMenuItem
                    onClick={() => void navigate({ to: "/settings/access" })}
                  >
                    <IconShield stroke={1.8} />
                    <span>
                      {t("nav-node-access", { defaultValue: "Node access" })}
                    </span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => void signOut()}
              >
                <IconLogout stroke={1.8} />
                <span>{t("log-out", { defaultValue: "Log out" })}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <>
            <Button
              onClick={() => useStore.getState().openLoginModal()}
              variant="outline"
              size="sm"
              className="rounded-full text-xs"
            >
              {t("log-in")}
            </Button>
            <Button
              onClick={() => useStore.getState().openPdsModal()}
              size="sm"
              className="hidden rounded-full text-xs sm:inline-flex"
            >
              {t("sign-up", { defaultValue: "Sign up" })}
            </Button>
          </>
        )}
      </nav>
    </div>
  );
}
