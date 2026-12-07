import { getTransport } from "~/tauri";
import { createChannelFetch, type ChannelFetchHost } from "./channel-fetch";
import { createGraphqlClient, type GraphqlClient, type GraphqlTarget } from "./graphql-client";

// The one GraphQL client of the screens. Where it sends is the seam's business (`getTransport().graphqlTarget()`:
// desktop = the center in use, web = the backend's `/api/graphql`). When the transport has a `graphqlHost` (desktop), the
// request is made by the host app instead of the webview's `fetch`: the webview blocks a plain-http center that is not
// loopback (mixed content), the host app does not.
let hostFetch: typeof fetch | undefined;

async function target(): Promise<GraphqlTarget> {
  const t = getTransport();
  const base = await t.graphqlTarget();
  // Read as an optional extra: the web's transport does not have it (and its type is left as it is).
  const host = (t as { graphqlHost?: ChannelFetchHost }).graphqlHost;
  if (!host) return base;
  hostFetch ??= createChannelFetch(host);
  return { ...base, fetch: hostFetch };
}

export const graphql: GraphqlClient = createGraphqlClient({ target });

export { GraphqlError } from "./graphql-client";

/** Which center the client sends to (the endpoint's URL): what is learned about a center's schema is kept per this. */
export const targetKey = async (): Promise<string> => (await target()).url;
