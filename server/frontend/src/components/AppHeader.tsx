import { ChevronDownIcon, FingerprintIcon, KeyRoundIcon, LogOutIcon, RadarIcon, TvIcon, UsersIcon } from "lucide-react";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/features/auth/AuthProvider";
import { usePasskeyAvailability } from "@/features/auth/passkeys";
import { ShareMeter } from "@/features/disk-share/ShareMeter";
import type { AppRoute } from "@/hooks/use-hash-route";
import { useSelectionUnderline } from "@/hooks/use-selection-underline";
import { cn } from "@/lib/utils";

interface AppHeaderProps {
  route: AppRoute;
  onManagePasskeys: () => void;
  onChangePassword: () => void;
}

const NAV_ITEMS = [
  { page: "library", label: "Library", href: "#/library" },
  { page: "search", label: "Search", href: "#/search" },
  { page: "discover", label: "Discover", href: "#/discover" },
  { page: "services", label: "Status", href: "#/services" },
] as const;

export function AppHeader({ route, onManagePasskeys, onChangePassword }: AppHeaderProps) {
  const { session, logout, isPending } = useAuth();
  const { available: passkeysAvailable } = usePasskeyAvailability();
  const activePage = route.page === "show" || route.page === "movie" || route.page === "play" ? "library" : route.page;
  const { track, indicator, onClick, onMouseOver, onMouseLeave } =
    useSelectionUnderline<HTMLElement>(activePage);
  const user = session?.authenticated ? session.user : undefined;
  const isAdmin = user?.isAdmin === true;

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-popover backdrop-blur-md backdrop-saturate-150">
      <div
        className="app-header-row mx-auto flex w-full max-w-content flex-wrap items-center gap-x-4 gap-y-0 px-4 sm:flex-nowrap sm:gap-x-6 sm:px-6 lg:px-10"
        data-dpad-row=""
      >
        <a
          href="#/library"
          className="fire-header-link order-1 flex h-14 items-center font-heading text-2xl font-semibold tracking-tight text-primary lowercase sm:order-none sm:h-17 fire:text-xl"
        >
          churn
        </a>

        <nav
          ref={track}
          aria-label="Primary"
          className="relative order-3 flex w-full flex-nowrap items-stretch justify-between gap-2 self-stretch sm:order-none sm:w-auto sm:justify-start sm:gap-6"
          onMouseOver={onMouseOver}
          onMouseLeave={onMouseLeave}
        >
          {NAV_ITEMS.map((item) => {
            const active = activePage === item.page;
            return (
              <a
                key={item.page}
                href={item.href}
                aria-current={active ? "page" : undefined}
                data-underline-active={active ? "" : undefined}
                data-underline-tab
                data-dpad-library={item.page === "library" ? "" : undefined}
                onClick={(event) => onClick(event, !active)}
                className={cn(
                  "fire-header-link flex h-11 items-center border-b-2 px-1 text-sm font-medium transition-colors sm:h-17 fire:text-base",
                  item.page === "discover" && "fire-compact-hide",
                  active
                    ? "border-transparent text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </a>
            );
          })}
          <span ref={indicator} hidden aria-hidden="true" className="motion-selection-underline" />
        </nav>

        {user ? (
          <div className="order-2 ml-auto flex items-center gap-2 py-1.5 sm:order-none sm:py-2 fire:gap-2 fire:py-0">
            <div className="fire-compact-hide contents">
              <ShareMeter />
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="h-auto gap-2 py-1 pr-1.5 pl-1">
                  <Avatar size="sm">
                    <AvatarFallback>{initial(user.name)}</AvatarFallback>
                  </Avatar>
                  <span className="hidden max-w-40 truncate md:inline">{user.name}</span>
                  <ChevronDownIcon className="text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52 fire:w-56">
                <DropdownMenuLabel className="truncate">{user.name}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem asChild>
                    <a href="#/pair">
                      <TvIcon />
                      Pair a device
                    </a>
                  </DropdownMenuItem>
                  {passkeysAvailable ? (
                    <DropdownMenuItem onSelect={onManagePasskeys}>
                      <FingerprintIcon />
                      Passkeys
                    </DropdownMenuItem>
                  ) : null}
                  {session?.authenticated && session.kind === "profile" ? (
                    <DropdownMenuItem onSelect={onChangePassword}>
                      <KeyRoundIcon />
                      Change password
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem
                    disabled={isPending}
                    onSelect={() => void logout()}
                  >
                    <LogOutIcon />
                    Switch person
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                {isAdmin ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuItem asChild>
                        <a href="#/people">
                          <UsersIcon />
                          People
                        </a>
                      </DropdownMenuItem>
                      <DropdownMenuItem asChild>
                        <a href="#/indexers">
                          <RadarIcon />
                          Indexers
                        </a>
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}
      </div>
    </header>
  );
}

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "?";
}
