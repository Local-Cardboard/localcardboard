import { useEffect, useRef, useState } from "react";
import { SearchIcon, type SearchIconState } from "@/components/search-icon/SearchIcon";
import { addsText } from "./adds-text";

// The deck-search icon (src/components/search-icon/) beside a field, so it can
// be seen and tried now that it has no page of its own. Not the site's search
// bar, which isn't designed: just enough of a field to drive every state. Tap
// the field for the fan, type for the shuffle, Enter to "search" (it loads for
// 1.2s, then finds), tap the field again for the hint. A press on the icon
// puts the cursor in the field, as a search bar's would.

// One letter is one shuffle; more letters, more.
const TYPING_MS = 300;
const SEARCH_MS = 1200;

export function SearchIconDemo() {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const [typing, setTyping] = useState(false);
  const [status, setStatus] = useState<"idle" | "searching" | "found">("idle");
  const timers = useRef<{
    typing?: ReturnType<typeof setTimeout>;
    search?: ReturnType<typeof setTimeout>;
  }>({});
  useEffect(() => {
    const t = timers.current;
    return () => {
      clearTimeout(t.typing);
      clearTimeout(t.search);
    };
  }, []);

  // As the search bar drew it: in use and empty, the fan; typing or loading,
  // the shuffle; a match while still in the field, the hint; left with a
  // result, the found card.
  let icon: SearchIconState;
  if (focused) {
    if (status === "searching" || typing) icon = "load";
    else if (status === "found") icon = "hint";
    else if (value !== "") icon = "stack";
    else icon = "deck";
  } else if (status !== "idle") {
    icon = status === "searching" ? "load" : "found";
  } else {
    icon = value === "" ? "rest" : "stack";
  }

  return (
    <div className="search-icon-demo">
      <form
        role="search"
        className="search-icon-field"
        onSubmit={(e) => {
          e.preventDefault();
          input.current?.blur();
          clearTimeout(timers.current.search);
          setStatus("searching");
          timers.current.search = setTimeout(() => setStatus("found"), SEARCH_MS);
        }}
        onMouseDown={(e) => {
          if ((e.target as Element).closest("input")) return;
          e.preventDefault();
          input.current?.focus();
        }}
      >
        <SearchIcon state={icon} />
        <input
          ref={input}
          type="text"
          aria-label="Search cards"
          placeholder="Search cards"
          value={value}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            // Leaving the field ends any typing in progress, as the search bar's did.
            clearTimeout(timers.current.typing);
            setTyping(false);
            setFocused(false);
          }}
          onChange={(e) => {
            const next = e.target.value;
            const adding = addsText(next, (e.nativeEvent as InputEvent).inputType);
            clearTimeout(timers.current.typing);
            setTyping(adding);
            if (adding) timers.current.typing = setTimeout(() => setTyping(false), TYPING_MS);
            clearTimeout(timers.current.search);
            setStatus("idle");
            setValue(next);
          }}
        />
      </form>
    </div>
  );
}
