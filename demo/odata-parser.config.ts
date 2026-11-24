import { defineConfig } from "@mkja/o-data/parser";

export default defineConfig({
  inputPath: "csdl.xml",
  outputPath: ".",
  wantedEntities: [
    "teams",
    "systemusers",
    "queues",
    "contacts",
    "incidents",
    "emails",
    "activitymimeattachments",
    "activityparties",
  ],
  excludeFilters: {
    enums: [/^Internal/i],
    properties: [/^adx_/i, /^lms_/i, /^msdyn_/i, /^_.*_value$/],
    navigations: [/^msdyn_/i],
    actions: [/^adx_/i, /^msdyn_/i],
    functions: ["RetrieveMetadataChanges"],
  },
  wantedUnboundActions: ["CloseIncident"],
  wantedUnboundFunctions: ["WhoAmI"],
  mask: {
    boundActionsByEntity: {
      crmbaseentity: "ALL",
      teams: "ALL",
      systemuser: "ALL",
    },
    boundFunctionsByEntity: {
      crmbaseentity: "ALL",
    },
    onlyBoundActionsByEntity: {
      emails: ["SendEmail"],
      queues: ["AddToQueue"],
    },
    onlyBoundFunctionsByEntity: {
      incidents: ["CalculateTotalTime"],
    },
  },
});
