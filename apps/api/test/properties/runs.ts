import fc from "fast-check";

// Property tests stay quick in a normal run. Set LCB_PROPERTY_SCALE=100 to try that many
// times more inputs, for example after changing the code a property covers.
const scale = Number(process.env.LCB_PROPERTY_SCALE || 1);

export const runs = (count: number) => ({ numRuns: Math.ceil(count * scale) });

// The text in random capitals, one choice per letter.
export const inAnyCapitals = (text: string) =>
  fc
    .array(fc.boolean(), { minLength: text.length, maxLength: text.length })
    .map((upper) =>
      Array.from(text, (letter, i) =>
        upper[i] ? letter.toUpperCase() : letter.toLowerCase(),
      ).join(""),
    );
