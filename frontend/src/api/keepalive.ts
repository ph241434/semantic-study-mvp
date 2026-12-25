/** Browsers finish a "keepalive" request after its page closes, up to 64 KB of them: a last save goes out as one. */
const KEEPALIVE_BYTES = 60_000;
export const survivesClosing = (body: string) => new TextEncoder().encode(body).length <= KEEPALIVE_BYTES;
