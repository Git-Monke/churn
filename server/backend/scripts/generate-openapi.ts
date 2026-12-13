import { writeFileSync } from "node:fs";

import { buildOpenApi, OPENAPI_PATH } from "./openapi.js";

writeFileSync(OPENAPI_PATH, await buildOpenApi());
console.log(`wrote ${OPENAPI_PATH}`);
