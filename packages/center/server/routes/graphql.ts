import { handleGraphql } from "../../src/http-handlers";
import { defineCenterRoute } from "../utils/center-route";

// /graphql（graphql-yoga の handleNodeRequestAndResponse。subscription は SSE）
export default defineCenterRoute("graphql", (ctx, req, res, _route, info) => handleGraphql(ctx, req, res, info));
