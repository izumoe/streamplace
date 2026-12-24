import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SidebarComponent from "./sidebar";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../hooks/use-live-users", () => ({
  useLiveUsers: () => ({ data: [] }),
}));
vi.mock("../hooks/use-avatars", () => ({
  default: () => ({}),
}));
vi.mock("../lib/session", () => ({
  useSession: () => ({ state: { status: "unauthenticated" } }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

async function renderAt(path: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <SidebarComponent />
        <Outlet />
      </SidebarProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const videosRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/videos",
    component: () => null,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    component: () => <Outlet />,
  });
  const settingsAccountRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: "/account",
    component: () => null,
  });
  const userRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$user",
    component: () => null,
  });

  const routeTree = rootRoute.addChildren([
    indexRoute,
    videosRoute,
    settingsRoute.addChildren([settingsAccountRoute]),
    userRoute,
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(<RouterProvider router={router} />));
  return { container, root };
}

describe("SidebarComponent active route highlighting", () => {
  let mounted: { container: HTMLDivElement; root: Root } | null = null;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  });

  afterEach(async () => {
    if (mounted) {
      await act(async () => mounted!.root.unmount());
      mounted.container.remove();
      mounted = null;
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["/", ["nav-home"]],
    ["/videos", []],
    ["/settings", ["nav-settings"]],
    ["/settings/account", ["nav-settings"]],
    ["/alice.example", []],
  ])("highlights %j on %s", async (path, expected) => {
    mounted = await renderAt(path);
    const activeLabels = Array.from(
      mounted.container.querySelectorAll(
        '[data-sidebar="menu-button"][data-active]',
      ),
    ).map((el) => el.textContent);
    expect(activeLabels).toEqual(expected);
  });
});
