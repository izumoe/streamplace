import { formatHandle } from "@streamplace/core";
import {
  IconHome,
  IconLayoutDashboard,
  IconLogin,
  IconSettings,
  IconUsers,
} from "@tabler/icons-react";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import useAvatars from "../hooks/use-avatars";
import { useLiveUsers } from "../hooks/use-live-users";
import { brandingLinks } from "../lib/branding";
import { formatViewers, isPositiveCount } from "../lib/format";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
} from "./ui/sidebar";

export default function SidebarComponent() {
  const { t } = useTranslation("common");
  const { state } = useSession();
  const isAuthenticated = state.status === "authenticated";
  const matchRoute = useMatchRoute();
  const socialData = useStore((state) => state.branding?.socialLinks?.data);
  const legalData = useStore((state) => state.branding?.legalLinks?.data);
  const socialLinks = brandingLinks(socialData);
  const legalLinks = brandingLinks(legalData);

  const { data: liveStreams } = useLiveUsers();
  const visibleLive = (liveStreams ?? []).slice(0, 5);
  const liveAvatars = useAvatars(visibleLive.map((s) => s.author.did));

  // Active state follows the current route. Home matches exactly (the
  // root route is an ancestor of every page); the others match their
  // sub-routes too (e.g. /settings/account highlights Settings).
  const isHomeActive = matchRoute({ to: "/", fuzzy: false }) !== false;
  const isDashboardActive =
    matchRoute({ to: "/dashboard", fuzzy: true }) !== false;
  const isSettingsActive =
    matchRoute({ to: "/settings", fuzzy: true }) !== false;

  return (
    <Sidebar side="left" collapsible="icon" variant="sidebar">
      <SidebarHeader className="h-12 shrink-0 border-b border-(--color-border)" />
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem>
              <Link to="/" className="w-full">
                <SidebarMenuButton
                  tooltip={t("nav-home")}
                  isActive={isHomeActive}
                >
                  <IconHome stroke={1.8} />
                  <span>{t("nav-home")}</span>
                </SidebarMenuButton>
              </Link>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton tooltip={t("nav-following")} disabled>
                <IconUsers stroke={1.8} />
                <span>{t("nav-following")}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            {isAuthenticated && (
              <SidebarMenuItem>
                <Link to="/dashboard" className="w-full">
                  <SidebarMenuButton
                    tooltip={t("nav-dashboard", { defaultValue: "Dashboard" })}
                    isActive={isDashboardActive}
                  >
                    <IconLayoutDashboard stroke={1.8} />
                    <span>
                      {t("nav-dashboard", { defaultValue: "Dashboard" })}
                    </span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
        </SidebarGroup>

        {visibleLive.length > 0 && (
          <>
            <SidebarSeparator />
            <SidebarGroup>
              <SidebarGroupLabel>
                {t("live-now", { defaultValue: "Live now" })}
              </SidebarGroupLabel>
              <SidebarMenu>
                {visibleLive.map((stream) => {
                  const user = formatHandle(stream.author);
                  const avatarUrl = liveAvatars[stream.author.did]?.avatar;
                  const viewers = stream.viewerCount?.count;
                  return (
                    <SidebarMenuItem key={stream.uri}>
                      <Link
                        to="/$user"
                        params={{ user }}
                        className="w-full"
                      >
                        <SidebarMenuButton
                          tooltip={user}
                          className="h-9 gap-2.5 px-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:overflow-visible group-data-[collapsible=icon]:p-0!"
                        >
                          <div className="relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-(--color-surface-elevated) ring-2 ring-(--color-live)">
                            {avatarUrl ? (
                              <img
                                src={avatarUrl}
                                alt=""
                                className="size-full object-cover"
                              />
                            ) : (
                              <span className="text-xs font-medium text-(--color-fg-muted)">
                                {user[0]?.toUpperCase() ?? "?"}
                              </span>
                            )}
                          </div>
                          <span className="min-w-0 flex-1 truncate text-sm group-data-[collapsible=icon]:hidden">
                            {user}
                          </span>
                          {isPositiveCount(viewers) && (
                            <span className="shrink-0 font-mono text-xs text-(--color-fg-muted) tabular-nums group-data-[collapsible=icon]:hidden">
                              {formatViewers(viewers)}
                            </span>
                          )}
                        </SidebarMenuButton>
                      </Link>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroup>
          </>
        )}

        <SidebarSeparator />

        <SidebarGroup>
          <SidebarGroupLabel>{t("nav-account")}</SidebarGroupLabel>
          <SidebarMenu>
            {!isAuthenticated && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip={t("log-in")}
                  onClick={() => useStore.getState().openLoginModal()}
                >
                  <IconLogin stroke={1.8} />
                  <span>{t("log-in")}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
            <SidebarMenuItem>
              <Link to="/settings" className="w-full">
                <SidebarMenuButton
                  tooltip={t("nav-settings")}
                  isActive={isSettingsActive}
                >
                  <IconSettings stroke={1.8} />
                  <span>{t("nav-settings")}</span>
                </SidebarMenuButton>
              </Link>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      {(socialLinks.length > 0 || legalLinks.length > 0) && (
        <SidebarFooter className="group-data-[collapsible=icon]:hidden">
          {socialLinks.length > 0 && (
            <nav
              aria-label={t("site-social-links", "Social links")}
              className="flex flex-wrap gap-x-4 gap-y-2 px-2 text-sm"
            >
              {socialLinks.map((link, index) => (
                <a
                  key={index}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="focus-visible:outline-ring hover:underline focus-visible:outline"
                >
                  {link.label}
                </a>
              ))}
            </nav>
          )}
          {legalLinks.length > 0 && (
            <nav
              aria-label={t("site-legal-links", "Legal links")}
              className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-2 px-2 text-xs"
            >
              {legalLinks.map((link, index) => (
                <a
                  key={index}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="focus-visible:outline-ring hover:underline focus-visible:outline"
                >
                  {link.label}
                </a>
              ))}
            </nav>
          )}
        </SidebarFooter>
      )}
    </Sidebar>
  );
}
