// The request detail of the changes list: the center's `sessionRequest`, `sessionRequestArtifact` and `deleteSessionRequest`
// (design: add-request-detail-to-changes-view). The center reads OpenSpec MCP; the screens only call these. A center that
// does not know them answers a schema rejection, which is thrown as a `RequestDetailError` with `unsupported` (never an empty detail).
import { graphql } from "./graphql";
import {
  deleteSessionRequest as deleteWith,
  fetchSessionRequest,
  fetchSessionRequestArtifact,
} from "./session-changes-util";
import type { DeletedSessionRequest, SessionRequestArtifact, SessionRequestDetail } from "../types";

const send = (query: string, variables: Record<string, unknown>) => graphql.request<unknown>(query, variables);

/** The detail of one request, read from OpenSpec MCP now (nothing is kept). */
export const getSessionRequest = (session: string, id: string): Promise<SessionRequestDetail> => fetchSessionRequest(send, session, id);

/** The content of one artifact of the request (read each time). */
export const getSessionRequestArtifact = (session: string, id: string, name: string, capability?: string): Promise<SessionRequestArtifact> =>
  fetchSessionRequestArtifact(send, session, id, name, capability);

/** Deletes the request (and its change). Sent once; a failure is not sent again. */
export const deleteSessionRequest = (session: string, id: string): Promise<DeletedSessionRequest> => deleteWith(send, session, id);
