"use client";

import type { CardFound, PrintingShop, PrintingSummary } from "@localcardboard/contracts";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type FilterName,
  type Filters,
  filterOptions,
  matchingShops,
  NO_FILTERS,
  type Sort,
  SORTS,
} from "./listings";

export type ShopContact = { phone: string | null; address: string };

/** A printing in the modal's list. The API also sends its listings, which the website doesn't use. */
export type ModalPrinting = Omit<PrintingSummary, "listings">;
type ModalCard = Pick<
  CardFound["card"],
  | "cardKey"
  | "name"
  | "typeLine"
  | "manaCost"
  | "power"
  | "toughness"
  | "loyalty"
  | "defense"
  | "oracleText"
>;
type ModalCardPrinting = Pick<
  CardFound["printing"],
  | "scryfallId"
  | "setCode"
  | "collectorNumber"
  | "releasedAt"
  | "language"
  | "setName"
  | "setSymbol"
  | "setType"
  | "rarity"
  | "layout"
  | "legalities"
  | "finishes"
  | "marketPrices"
  | "artist"
  | "flavorText"
  | "images"
>;
type ModalFace = Pick<
  CardFound["faces"][number],
  | "name"
  | "typeLine"
  | "manaCost"
  | "power"
  | "toughness"
  | "loyalty"
  | "defense"
  | "oracleText"
  | "artist"
  | "flavorText"
  | "image"
>;
/** What the card modal reads for one card, leaving out fields the site never shows. */
export type CardDetails = {
  card: ModalCard;
  printing: ModalCardPrinting;
  faces: ModalFace[];
  rulings: CardFound["rulings"];
  shops: CardFound["shops"];
  coverage: CardFound["coverage"];
  printings: ModalPrinting[];
  nextCursor: CardFound["nextCursor"];
};

export type CardModalProps = {
  /** Shown until the card's own details arrive. */
  name?: string;
  /** The result tile's card image, if it pictures the selected printing. It shows until the large one is here. */
  picture?: string;
  /** Notifies when the selected printing's large card image has decoded and can be drawn. */
  onPictureDrawn?: (id: string) => void;
  /**
   * The last details that loaded. They can belong to the printing the player just left, so the
   * card stays readable while the next one loads.
   */
  details?: CardDetails;
  /** Every printing loaded so far. */
  printings: ModalPrinting[];
  /** There are printings still to load. */
  more?: boolean;
  /** The last request for more printings failed. Asking again can work. */
  moreFailed?: boolean;
  /** Load more printings. */
  onMore?: () => void;
  /** The selected printing's ID. */
  printing?: string;
  /** "gone" means the card exists but the printing doesn't. "missing" means neither does. */
  status: "ready" | "loading" | "failed" | "gone" | "missing";
  /** Why it failed, in the API's words. */
  message?: string;
  onRetry: () => void;
  onPrintingChange: (id: string) => void;
  /** How to reach each shop, by slug. */
  contacts?: Record<string, ShopContact>;
  /** This printing's own link, to copy. Leave out locations, filters and searches. */
  link: string;
  /** Another way to find the card, for a link that leads nowhere. */
  search?: ReactNode;
  /** Runs once the modal has finished closing. Go back to the page's own link here. */
  onClose: () => void;
};

const SORT_KEY = "card-modal-sort";
const EMPTY_SHOPS: PrintingShop[] = [];
const EMPTY_FINISHES: string[] = [];

/** Browsers that block site storage throw on any use of it. The sort then lasts until the modal closes. */
function savedSort(): Sort {
  try {
    return SORTS.find((one) => one === localStorage.getItem(SORT_KEY)) ?? "shop";
  } catch {
    return "shop";
  }
}
function saveSort(sort: Sort) {
  try {
    localStorage.setItem(SORT_KEY, sort);
  } catch {
    // It still applies while the modal is open.
  }
}

type Face = Pick<
  CardFound["faces"][number],
  | "name"
  | "typeLine"
  | "manaCost"
  | "oracleText"
  | "flavorText"
  | "artist"
  | "power"
  | "toughness"
  | "loyalty"
  | "defense"
>;

/** The faces one picture shows. A split card has two on its only side. */
function facesOn({ card, printing, faces }: CardDetails, side: number): Face[] {
  if (faces.length === 0) {
    return [{ ...card, artist: printing.artist, flavorText: printing.flavorText }];
  }
  if (printing.images.length < 2) return faces;
  return faces.slice(printing.images[side]?.face, printing.images[side + 1]?.face);
}

type SelectionSlice = {
  details: CardDetails;
  current: CardDetails | undefined;
  printings: ModalPrinting[];
  printing: string | undefined;
  selected: ModalPrinting | undefined;
  more: boolean | undefined;
  moreFailed: boolean | undefined;
  onMore: (() => void) | undefined;
  status: CardModalProps["status"];
  message: string | undefined;
  onRetry: () => void;
  onPrintingChange: (id: string) => void;
  link: string;
  picture: string | undefined;
  onPictureDrawn: ((id: string) => void) | undefined;
  onClose: () => void;
};

type FaceSlice = {
  side: number;
  hasBack: boolean;
  turn: () => void;
  faces: Face[];
};

type ShopsSlice = {
  filters: Filters;
  filtering: boolean;
  options: Filters;
  toggle: (name: FilterName, value: string) => void;
  clear: () => void;
  sort: Sort;
  setSort: (next: Sort) => void;
  shops: PrintingShop[];
};

const SelectionContext = createContext<SelectionSlice | null>(null);
const FaceContext = createContext<FaceSlice | null>(null);
const ShopsContext = createContext<ShopsSlice | null>(null);
const ContactsContext = createContext<Record<string, ShopContact> | undefined>(undefined);

/** Keeps a stable callback identity while always calling the latest handler. */
function useStableCallback<Args extends unknown[]>(
  fn: ((...args: Args) => void) | undefined,
): ((...args: Args) => void) | undefined {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  const stable = useCallback((...args: Args) => {
    ref.current?.(...args);
  }, []);
  return fn ? stable : undefined;
}

export function CardProvider({
  children,
  ...props
}: CardModalProps & { details: CardDetails; children: ReactNode }) {
  const {
    details,
    printing,
    printings,
    more,
    moreFailed,
    status,
    message,
    link,
    picture,
    contacts,
    onMore: onMoreProp,
    onRetry: onRetryProp,
    onPrintingChange: onPrintingChangeProp,
    onPictureDrawn: onPictureDrawnProp,
    onClose: onCloseProp,
  } = props;
  const [filters, setFilters] = useState(NO_FILTERS);
  // Only ever runs in the browser, because the modal renders in a portal.
  const [sort, setSortState] = useState(savedSort);
  const [turned, setTurned] = useState(false);

  const onMore = useStableCallback(onMoreProp);
  const onRetry = useStableCallback(onRetryProp)!;
  const onPrintingChange = useStableCallback(onPrintingChangeProp)!;
  const onPictureDrawn = useStableCallback(onPictureDrawnProp);
  const onClose = useStableCallback(onCloseProp)!;

  /** The selected printing's details, or nothing until they load. */
  const current = details.printing.scryfallId === printing ? details : undefined;
  const selected = useMemo(
    () => printings.find(({ scryfallId }) => scryfallId === printing),
    [printings, printing],
  );

  const selectionValue = useMemo<SelectionSlice>(
    () => ({
      details,
      current,
      printings,
      printing,
      selected,
      more,
      moreFailed,
      onMore,
      status,
      message,
      onRetry,
      onPrintingChange,
      link,
      picture,
      onPictureDrawn,
      onClose,
    }),
    [
      details,
      current,
      printings,
      printing,
      selected,
      more,
      moreFailed,
      onMore,
      status,
      message,
      onRetry,
      onPrintingChange,
      link,
      picture,
      onPictureDrawn,
      onClose,
    ],
  );

  const turn = useCallback(() => setTurned((was) => !was), []);
  const faceValue = useMemo<FaceSlice>(() => {
    const hasBack = details.printing.images.length > 1;
    // The side stays turned while browsing, and one-sided printings ignore it.
    const side = turned && hasBack ? 1 : 0;
    return { side, hasBack, turn, faces: facesOn(details, side) };
  }, [details, turned, turn]);

  const toggle = useCallback(
    (name: FilterName, value: string) =>
      setFilters((old: Filters) => ({
        ...old,
        [name]: old[name].includes(value)
          ? old[name].filter((one) => one !== value)
          : [...old[name], value],
      })),
    [],
  );
  const clear = useCallback(() => setFilters(NO_FILTERS), []);
  const setSort = useCallback((next: Sort) => {
    saveSort(next);
    setSortState(next);
  }, []);

  const filtering =
    filters.finish.length > 0 || filters.condition.length > 0 || filters.language.length > 0;
  const options = useMemo(
    () =>
      filterOptions(
        current?.shops ?? EMPTY_SHOPS,
        current?.printing.finishes ?? EMPTY_FINISHES,
        filters,
      ),
    [current, filters],
  );
  const shops = useMemo(
    () => matchingShops(current?.shops ?? EMPTY_SHOPS, filters, sort),
    [current, filters, sort],
  );
  const shopsValue = useMemo<ShopsSlice>(
    () => ({ filters, filtering, options, toggle, clear, sort, setSort, shops }),
    [filters, filtering, options, toggle, clear, sort, setSort, shops],
  );

  return (
    <SelectionContext value={selectionValue}>
      <FaceContext value={faceValue}>
        <ShopsContext value={shopsValue}>
          <ContactsContext value={contacts}>{children}</ContactsContext>
        </ShopsContext>
      </FaceContext>
    </SelectionContext>
  );
}

export function useCardSelection() {
  const value = useContext(SelectionContext);
  if (!value) throw new Error("Put this inside <CardProvider>");
  return value;
}

export function useCardFace() {
  const value = useContext(FaceContext);
  if (!value) throw new Error("Put this inside <CardProvider>");
  return value;
}

export function useCardShops() {
  const value = useContext(ShopsContext);
  if (!value) throw new Error("Put this inside <CardProvider>");
  return value;
}

export function useCardContacts() {
  return useContext(ContactsContext);
}
