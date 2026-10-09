import { mkdirSync, writeFileSync } from "node:fs";
import { planSchema, exportSchema } from "../shared/schemas.js";
mkdirSync("public/schemas", { recursive: true });
writeFileSync(
  "public/schemas/training-plan.schema.json",
  JSON.stringify(planSchema, null, 2) + "\n",
);
writeFileSync(
  "public/schemas/training-export.schema.json",
  JSON.stringify(exportSchema, null, 2) + "\n",
);
