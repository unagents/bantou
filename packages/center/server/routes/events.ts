import { handleEvents } from "../../src/http-handlers";
import { defineCenterRoute } from "../utils/center-route";

// GET /events（SSE。node の res に直に書く）
export default defineCenterRoute("events", (ctx, req, res) => handleEvents(ctx, req, res));
