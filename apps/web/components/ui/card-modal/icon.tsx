const PATHS = {
  back: "M10 3L5 8l5 5",
  forward: "M6 3l5 5-5 5",
  copy: "M6 6h7v7H6zM10 6V3H3v7h3",
  link: "M6.5 9.5l3-3M7.5 4.5L9 3a2.8 2.8 0 0 1 4 4l-1.5 1.5M8.5 11.5L7 13a2.8 2.8 0 0 1-4-4l1.5-1.5",
  done: "M3 8.5l3.5 3.5L13 4.5",
  sort: "M5 3v10M2.5 10.5L5 13l2.5-2.5M11 13V3M8.5 5.5L11 3l2.5 2.5",
};

/** Never says anything to screen readers, so the button around it needs a name. */
export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Points down, or up while the fold it belongs to is open. */
export function Caret() {
  return (
    <span
      aria-hidden="true"
      className="mx-1 -mt-1 block size-2 shrink-0 rotate-45 border-r-[1.5px] border-b-[1.5px] border-current transition-[rotate] duration-feedback ease-feedback group-open/fold:mt-1 group-open/fold:rotate-225 motion-reduce:transition-none"
    />
  );
}
