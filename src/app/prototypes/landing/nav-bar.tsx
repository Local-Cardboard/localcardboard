"use client";

// Home screen prototype's top nav bar, Mirrored (Ronny's pick, Nov 27, 2026). Wordmark at
// left, search pill in the middle with advanced search beside it, and the search area in
// the right corner (decision 73: beside the search text, never in it).
import * as React from "react";
import {
  ChevronDownIcon,
  MapPinIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { Button, ButtonBase } from "@/components/ui/button";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverPortal,
  PopoverPositioner,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SlidingTabs, barTextOf, type Recent } from "../search-palette/palette";

// The pilot's only place is Tulsa, and its default search distance is 25 miles.
export type Distance = "10" | "25" | "50" | "any";
const DISTANCES: { id: Distance; label: string }[] = [
  { id: "10", label: "10 mi" },
  { id: "25", label: "25 mi" },
  { id: "50", label: "50 mi" },
  { id: "any", label: "Anywhere" },
];

// "Tulsa · 25 mi", or "Anywhere" with no search area.
function PlaceText({ distance }: { distance: Distance }) {
  if (distance === "any") {
    return <span className="truncate text-foreground">Anywhere</span>;
  }
  return (
    <span className="truncate whitespace-nowrap text-foreground">
      Tulsa <span className="text-muted-foreground">· {distance} mi</span>
    </span>
  );
}

// Search area popup using transitions.dev's Menu dropdown from top-right.
function AreaDropdown({
  distance,
  onDistance,
}: {
  distance: Distance;
  onDistance: (d: Distance) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={
          distance === "any"
            ? "Search area: anywhere"
            : `Search area: within ${distance} miles of Tulsa`
        }
        data-proto="area-trigger"
      >
        <MapPinIcon className="size-4 shrink-0 text-primary" />
        <PlaceText distance={distance} />
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverPortal>
        <PopoverPositioner sideOffset={8} align="end">
          <PopoverPopup
            data-t-dropdown=""
            data-origin="top-right"
            render={(props, state) => (
              <div
                {...props}
                data-state={
                  state.transitionStatus === "ending"
                    ? "closing"
                    : state.open && state.transitionStatus !== "starting"
                      ? "open"
                      : "closed"
                }
              />
            )}
          >
            <PopoverTitle>Search area</PopoverTitle>
            <PopoverDescription className="mt-0.5">
              Search shows stock only from shops inside it.
            </PopoverDescription>
            <div className="mt-3 flex items-center gap-2 text-sm">
              <MapPinIcon className="size-4 shrink-0 text-muted-foreground" />
              Tulsa, OK
            </div>
            <div className="mt-3">
              <SlidingTabs
                label="Distance"
                options={DISTANCES}
                value={distance}
                onChange={onDistance}
              />
            </div>
          </PopoverPopup>
        </PopoverPositioner>
      </PopoverPortal>
    </Popover>
  );
}

export function NavBar({
  chosen,
  distance,
  takingOver,
  onDistance,
  onOpen,
  onClear,
  onAdvanced,
  anchorRef,
  advancedRef,
}: {
  chosen: Recent | undefined;
  distance: Distance;
  takingOver?: boolean;
  onDistance: (d: Distance) => void;
  onOpen: (text: string, select: boolean) => void;
  onClear?: () => void;
  onAdvanced: () => void;
  anchorRef: React.Ref<HTMLDivElement>;
  advancedRef?: React.Ref<HTMLButtonElement>;
}) {
  const text = chosen ? barTextOf(chosen) : "";
  return (
    <header data-proto="nav-header">
      <span data-proto="wordmark" className="max-sm:hidden">
        Local Cardboard
      </span>
      <div className="flex min-w-0 items-center gap-2">
        <div ref={anchorRef} data-proto="search-pill" data-hidden={takingOver ? "true" : undefined}>
          {/* Clicking opens the palette with the current text selected; typing opens with that key. */}
          <ButtonBase
            type="button"
            aria-label={chosen ? undefined : "Search for a card"}
            data-proto="search-trigger"
            data-has-value={chosen ? "true" : undefined}
            onClick={() => onOpen(text, true)}
            onKeyDown={(e) => {
              if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
                e.preventDefault();
                onOpen(e.key, false);
              }
            }}
          >
            <SearchIcon className="size-4 shrink-0 opacity-50" />
            <span
              className={cn(
                "truncate",
                chosen ? "text-foreground" : "text-muted-foreground",
                chosen?.kind === "card" && "font-heading",
              )}
            >
              {chosen ? (
                text
              ) : (
                <>
                  <span className="sm:hidden">Search</span>
                  <span className="hidden sm:inline">Search for a card</span>
                </>
              )}
            </span>
          </ButtonBase>
          {chosen && onClear && (
            <ButtonBase
              type="button"
              aria-label="Clear search"
              data-proto="nav-clear"
              onClick={onClear}
            >
              <XIcon className="size-4" />
            </ButtonBase>
          )}
        </div>
        <Tooltip>
          <TooltipTrigger
            ref={advancedRef}
            aria-label="Advanced search"
            aria-haspopup="dialog"
            data-proto="advanced-trigger"
            data-hidden={takingOver ? "true" : undefined}
            onClick={onAdvanced}
          >
            <SlidersHorizontalIcon className="size-4" />
          </TooltipTrigger>
          <TooltipContent sideOffset={8}>Advanced search</TooltipContent>
        </Tooltip>
      </div>
      <div className="flex justify-end">
        <AreaDropdown distance={distance} onDistance={onDistance} />
      </div>
    </header>
  );
}

// Placeholder for the advanced search dialog, designed in a later round.
export function AdvancedDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <DialogBackdrop data-proto="advanced-backdrop" />
        <DialogPopup data-proto="advanced-popup">
          <DialogTitle>Advanced search</DialogTitle>
          <DialogDescription className="mt-1.5">
            Its form is designed in a later round. It writes search syntax into the bar, and fills
            itself in from the bar.
          </DialogDescription>
          <div className="mt-4 flex justify-end">
            <DialogClose render={<Button variant="secondary" />}>Close</DialogClose>
          </div>
        </DialogPopup>
      </DialogPortal>
    </Dialog>
  );
}
