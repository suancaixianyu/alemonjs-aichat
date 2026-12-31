// src/response/mw.ts
var mw_default = onMiddleware(onSelects(["message.create", "private.message.create"]), async () => true);

export { mw_default as default };