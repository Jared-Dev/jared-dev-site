/**
 * The action every Turnstile widget on the site renders with
 * (components/Turnstile.tsx). Siteverify echoes it back and
 * lib/turnstile.ts refuses any other, so a token minted for another
 * action or site sharing the widget doesn't pass the gate. Its own module
 * so the client widget doesn't import server code.
 */
export const TURNSTILE_ACTION = "gate";
