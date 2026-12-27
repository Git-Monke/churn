import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { fetchStatus } from "@/api/client";
import { installFireTvDpadFocus } from "@/lib/fire-tv-dpad";
import { Toaster } from "@/components/ui/sonner";
import { Skeleton } from "@/components/ui/skeleton";
import { AppHeader } from "@/components/AppHeader";
import { AuthProvider, useAuth } from "@/features/auth/AuthProvider";
import { PasskeySettings } from "@/features/auth/PasskeySettings";
import { PasswordSettings } from "@/features/auth/PasswordSettings";
import { BlockedDownloadNotice } from "@/features/library/BlockedDownloadNotice";
import { useLibraryPosterNavigation } from "@/features/library/use-library-poster-navigation";
import type { AppRoute } from "@/hooks/use-hash-route";
import { LibraryPage } from "@/pages/LibraryPage";
import { LoginPage } from "@/pages/LoginPage";
import { DeviceSignInPage, useDeviceSignIn } from "@/pages/DeviceSignInPage";

const DiscoverPage = lazy(() => import("@/pages/DiscoverPage").then((m) => ({ default: m.DiscoverPage })));
const IndexersPage = lazy(() => import("@/pages/IndexersPage").then((m) => ({ default: m.IndexersPage })));
const MoviePage = lazy(() => import("@/pages/MoviePage").then((m) => ({ default: m.MoviePage })));
const PairPage = lazy(() => import("@/pages/PairPage").then((m) => ({ default: m.PairPage })));
const PeoplePage = lazy(() => import("@/pages/PeoplePage").then((m) => ({ default: m.PeoplePage })));
const PlayPage = lazy(() => import("@/pages/PlayPage").then((m) => ({ default: m.PlayPage })));
const SearchPage = lazy(() => import("@/pages/SearchPage").then((m) => ({ default: m.SearchPage })));
const ServicesPage = lazy(() => import("@/pages/ServicesPage").then((m) => ({ default: m.ServicesPage })));
const ShowPage = lazy(() => import("@/pages/ShowPage").then((m) => ({ default: m.ShowPage })));

export default function App() {
  useEffect(() => installFireTvDpadFocus(), []);
  return (
    <>
      <AuthProvider>
        <AppShell />
      </AuthProvider>
      <Toaster theme="dark" />
    </>
  );
}

function AppShell() {
  const { session, isLoading } = useAuth();
  const [showPasskeys, setShowPasskeys] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const deviceSignIn = useDeviceSignIn();
  const authenticated = session?.authenticated === true;

  useEffect(() => {
    if (!authenticated) {
      setShowPasskeys(false);
      setShowPassword(false);
    }
  }, [authenticated]);

  if (isLoading) {
    return <AppLoading />;
  }
  if (deviceSignIn) return <DeviceSignInPage key={deviceSignIn.code} {...deviceSignIn} />;
  if (!authenticated) {
    return <LoginPage />;
  }
  return (
    <>
      <Dashboard
        onManagePasskeys={() => setShowPasskeys(true)}
        onChangePassword={() => setShowPassword(true)}
      />
      {showPasskeys ? <PasskeySettings onClose={() => setShowPasskeys(false)} /> : null}
      {showPassword ? <PasswordSettings onClose={() => setShowPassword(false)} /> : null}
    </>
  );
}

function Dashboard({ onManagePasskeys, onChangePassword }: {
  onManagePasskeys: () => void;
  onChangePassword: () => void;
}) {
  const { route, poster, keepLibrary, main, onLibraryClick } = useLibraryPosterNavigation();
  const { session, signedIn } = useAuth();
  const isAdmin = session?.authenticated === true && session.user.isAdmin;
  const previousPage = useRef(route.page);

  useLayoutEffect(() => {
    const previous = previousPage.current;
    previousPage.current = route.page;
    if (!isTabPage(previous) || !isTabPage(route.page) || previous === route.page) return;
    const element = main.current;
    if (!element) return;
    element.dataset.tabDirection =
      TAB_ORDER.indexOf(route.page) > TAB_ORDER.indexOf(previous) ? "forward" : "back";
    element.classList.remove("motion-tab-enter");
    void element.offsetWidth;
    element.classList.add("motion-tab-enter");
  }, [main, route.page]);

  useEffect(() => {
    if ((route.page === "people" || route.page === "indexers") && !isAdmin) {
      window.location.hash = "#/services";
    }
  }, [route.page, isAdmin]);
  const statusQuery = useQuery({
    queryKey: ["status"],
    queryFn: fetchStatus,
    refetchInterval: 30_000,
  });

  const jellyfinUrl = useMemo(
    () => statusQuery.data?.services.find((service) => service.id === "jellyfin")?.url,
    [statusQuery.data],
  );

  return (
    <div className={`app-frame flex min-h-dvh w-full flex-col${signedIn ? " motion-signin-arrive" : ""}`}>
      <AppHeader
        route={route}
        onManagePasskeys={onManagePasskeys}
        onChangePassword={onChangePassword}
      />
      <main ref={main} tabIndex={-1} data-title-from-library={poster ? "" : undefined} className="app-main mx-auto flex w-full max-w-content flex-1 flex-col gap-8 px-4 py-6 sm:px-6 lg:px-10">
        <BlockedDownloadNotice />
        {keepLibrary ? (
          <div hidden={route.page !== "library"} onClick={onLibraryClick}>
            <LibraryPage jellyfinUrl={jellyfinUrl} />
          </div>
        ) : null}
        <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
          {route.page === "services" ? (
            <ServicesPage
              status={statusQuery.data}
              loading={statusQuery.isLoading}
              error={statusQuery.error}
            />
          ) : null}
          {route.page === "show" ? (
            <ShowPage
              key={`${route.source}:${route.id}`}
              source={route.source}
              id={route.id}
              season={route.season}
              pendingPosterUrl={poster?.imageUrl}
            />
          ) : null}
          {route.page === "movie" ? (
            <MoviePage key={`${route.source}:${route.id}`} source={route.source} id={route.id} pendingPosterUrl={poster?.imageUrl} />
          ) : null}
          {route.page === "search" ? <SearchPage /> : null}
          {route.page === "discover" ? <DiscoverPage /> : null}
          {route.page === "pair" ? <PairPage key={route.code ?? ""} code={route.code} /> : null}
          {route.page === "people" && isAdmin ? <PeoplePage /> : null}
          {route.page === "indexers" && isAdmin ? <IndexersPage /> : null}
          {route.page === "play" ? (
            <PlayPage
              key={route.id}
              id={route.id}
              from={route.from}
              restart={route.restart}
            />
          ) : null}
        </Suspense>
      </main>
    </div>
  );
}

const TAB_ORDER = ["library", "search", "discover", "services"] as const;

type TabPage = (typeof TAB_ORDER)[number];

function isTabPage(page: AppRoute["page"]): page is TabPage {
  return (TAB_ORDER as readonly string[]).includes(page);
}

function AppLoading() {
  return (
    <div className="app-frame flex min-h-dvh w-full flex-col">
      <div className="app-header-row flex h-17 items-center border-b">
        <div className="mx-auto flex w-full max-w-content items-center gap-8 px-4 sm:px-6 lg:px-10">
          <Skeleton className="h-6 w-20" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="ml-auto h-8 w-32" />
        </div>
      </div>
      <div className="app-main mx-auto flex w-full max-w-content flex-col gap-8 px-4 py-6 sm:px-6 lg:px-10">
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    </div>
  );
}
