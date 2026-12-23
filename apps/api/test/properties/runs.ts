// Property tests stay quick in a normal run. Set LCB_PROPERTY_SCALE=100 to try that many
// times more inputs, for example after changing the code a property covers.
const scale = Number(process.env.LCB_PROPERTY_SCALE || 1);

export const runs = (count: number) => ({ numRuns: Math.ceil(count * scale) });
