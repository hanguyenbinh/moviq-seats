/** Codes made by the client, not the server (contracts/api.md §Error codes): nginx 502/504 and network loss. */
export const CLIENT_CODES = ['UNKNOWN_OUTCOME'] as const;
export type ClientCode = (typeof CLIENT_CODES)[number];
