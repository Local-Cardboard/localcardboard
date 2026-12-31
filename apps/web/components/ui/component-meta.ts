/** What an agent or developer needs to know before using a component. */
export interface ComponentMeta {
  component: string;
  /** Choices between this component and another one. */
  whenNotToUse: { when: string; why: string; instead: string }[];
  /** What to do instead of restyling it. Needed when it has no variants, which the error lists. */
  restyle?: string;
  limits?: {
    maxLabelChars?: number;
    /** Counted per file. Set isDefault when leaving the prop out gives this value. */
    maxPerView?: { prop: string; value: string; max: number; isDefault?: true };
  };
  /** Other names people use for it. */
  aliases: string[];
  /** Plain HTML elements it takes the place of. */
  replaces: string[];
  /** The call to copy. */
  example: string;
}
