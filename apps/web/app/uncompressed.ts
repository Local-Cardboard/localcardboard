/**
 * Asks the player API not to compress its reply. Both run on one machine, so packing and unpacking
 * it only costs CPU time. If the API moves to another machine, measure this again.
 */
export const UNCOMPRESSED = { "Accept-Encoding": "identity" };
