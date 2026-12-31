import { defineRouter, lazy } from "alemonjs";

// src/routes/middleware.ts
var middleware_default = defineRouter([{
	selects: ["message.create", "private.message.create"],
	handler: lazy(() => import("../middleware/ai-config.js"))
}, {
	selects: ["message.create", "private.message.create"],
	handler: lazy(() => import("../middleware/mw.js"))
}]);

export { middleware_default as default };