// Run in the server's container, on stdin: `node --input-type=module -`. Makes the aios-meter profile and the
// provider `model` on the gateway, with the settings and the client certificate the server itself uses.
import { readFileSync } from "node:fs";
import { OpenShellClient } from "@ai-openshell/sdk";
import {
  NetworkAccessPreset,
  NetworkEnforcementMode,
  ProviderProfileCategory,
} from "@ai-openshell/sdk/raw";

const env = process.env;
const workspace = {
  workspaceScope: { selection: { case: "workspace", value: "default" } },
};
const meter = new URL(env.ASSISTANT_METER_URL);
const client = await OpenShellClient.connect({
  gateway: env.ASSISTANT_OPENSHELL_URL,
  caCert: readFileSync(env.ASSISTANT_OPENSHELL_CA),
  clientCert: readFileSync(env.ASSISTANT_OPENSHELL_CERT),
  clientKey: readFileSync(env.ASSISTANT_OPENSHELL_KEY),
});
const imported = await client.raw.importProviderProfiles({
  ...workspace,
  profiles: [
    {
      source: "deployment/provider.mjs",
      profile: {
        id: "aios-meter",
        displayName: "AI OS model meter",
        description: "The server's model meter",
        category: ProviderProfileCategory.INFERENCE,
        inferenceCapable: true,
        credentials: [
          {
            name: "api_key",
            envVars: ["ANTHROPIC_API_KEY"],
            required: true,
            authStyle: "header",
            headerName: "x-api-key",
          },
        ],
        discovery: { credentials: ["api_key"] },
        endpoints: [
          {
            host: meter.hostname,
            port: Number(meter.port),
            protocol: "rest",
            access: NetworkAccessPreset.READ_WRITE,
            enforcement: NetworkEnforcementMode.ENFORCE,
          },
        ],
        binaries: [
          {
            path: "/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe",
          },
        ],
      },
    },
  ],
});
if (!imported.imported)
  throw new Error(`profile: ${JSON.stringify(imported.diagnostics)}`);
await client.raw.createProvider({
  ...workspace,
  provider: {
    metadata: { name: "model" },
    type: "aios-meter",
    profileWorkspace: "default",
    credentials: {
      ANTHROPIC_API_KEY: readFileSync(
        env.ASSISTANT_METER_KEY_FILE,
        "utf8",
      ).trim(),
    },
  },
});
console.log("provider made");
process.exit(0);
