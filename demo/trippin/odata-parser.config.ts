import { defineConfig } from "@mkja/o-data/parser";

export default defineConfig({
  inputPath: "metadata.xml",
  outputPath: ".",
  wantedEntities: "ALL",
  wantedUnboundActions: "ALL",
  wantedUnboundFunctions: "ALL",
});
