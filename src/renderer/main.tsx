// One bundle for every window; the hash route picks the window's UI.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  Outlet,
  RouterProvider,
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { Chat } from "./routes/Chat.js";
import { Control } from "./routes/Control.js";
import { DashboardAbout, DashboardHome, DashboardLayout, DashboardSession } from "./routes/Dashboard.js";
import { Notification, Onboarding, Splash } from "./routes/Popups.js";
import "./styles.css";

const rootRoute = createRootRoute({ component: Outlet });

const controlRoute = createRoute({ getParentRoute: () => rootRoute, path: "/control", component: Control });
const chatRoute = createRoute({ getParentRoute: () => rootRoute, path: "/chat", component: Chat });
const notificationRoute = createRoute({ getParentRoute: () => rootRoute, path: "/notification", component: Notification });
const onboardingRoute = createRoute({ getParentRoute: () => rootRoute, path: "/onboarding", component: Onboarding });
const splashRoute = createRoute({ getParentRoute: () => rootRoute, path: "/splash", component: Splash });

const dashboardRoute = createRoute({ getParentRoute: () => rootRoute, path: "/dashboard", component: DashboardLayout });
const dashboardIndexRoute = createRoute({ getParentRoute: () => dashboardRoute, path: "/", component: DashboardHome });
const dashboardSessionRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/session/$sessionId",
  component: DashboardSession,
});
const dashboardAboutRoute = createRoute({ getParentRoute: () => dashboardRoute, path: "/about", component: DashboardAbout });

const routeTree = rootRoute.addChildren([
  controlRoute,
  chatRoute,
  notificationRoute,
  onboardingRoute,
  splashRoute,
  dashboardRoute.addChildren([dashboardIndexRoute, dashboardSessionRoute, dashboardAboutRoute]),
]);

const router = createRouter({ routeTree, history: createHashHistory() });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

// Lets CSS pick transparent (overlay) vs opaque (app) backgrounds per window.
document.documentElement.dataset.window = location.hash.replace(/^#\//, "").split("/")[0] || "dashboard";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
