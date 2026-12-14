import { afterEach, expect, it, vi } from "vitest";
import { resolvePublishedModelCatalogOwner } from "../agents/prepared-model-catalog-owner.js";
import { getPublishedPreparedModelCatalogOwnerSnapshot } from "../agents/prepared-model-catalog.js";
import { getPreparedModelRuntimeAuthMaterializations } from "../agents/prepared-model-runtime-auth.js";
import { closePreparedModelRuntimeSnapshots } from "../agents/prepared-model-runtime.lifecycle.js";
import { createTestModelDefinition } from "../commands/test-runtime-config-helpers.js";
import { setRuntimeConfigSnapshot } from "../config/runtime-snapshot.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { GatewayModelCatalogContext } from "../gateway/server-methods/models-list-context.js";
import { buildModelsListResult } from "../gateway/server-methods/models-list-result.js";
import {
  registerGatewayModelCatalogPrivateAccess,
  type PreparedGatewayModelCatalogSnapshot,
} from "../gateway/server-model-catalog-auth.js";
import { WITHOUT_OPENAI_ENV_AUTH } from "../gateway/test-helpers.env.js";
import { withEnvAsync } from "../test-utils/env.js";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";
import { EmbeddedTuiBackend } from "./embedded-backend.js";

afterEach(async () => {
  vi.unstubAllGlobals();
  await closePreparedModelRuntimeSnapshots();
});

it("matches Gateway catalog facts after cold local startup and one catalog refresh", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      requests.push(url.toString());
      if (url.hostname !== "api.openai.com" || url.pathname !== "/v1/models") {
        throw new Error(`Unexpected test network request: ${url.origin}${url.pathname}`);
      }
      return Response.json({
        data: [
          {
            id: "gpt-6-astra",
            service_tiers: [{ id: "priority" }, { id: "ultrafast" }],
          },
          { id: "gpt-6.1-sol" },
        ],
      });
    }),
  );

  await withOpenClawTestState(
    {
      layout: "state-only",
      prefix: "embedded-model-catalog-",
      agentEnv: "main",
      env: WITHOUT_OPENAI_ENV_AUTH,
    },
    async (state) =>
      withEnvAsync(WITHOUT_OPENAI_ENV_AUTH, async () => {
        const config: OpenClawConfig = {
          gateway: { controlUi: { enabled: false } },
          agents: {
            defaults: {
              workspace: state.workspaceDir,
              model: "openai/gpt-6-astra",
              models: { "openai/gpt-6-astra": { agentRuntime: { id: "openclaw" } } },
            },
          },
          models: {
            providers: {
              fixture: {
                baseUrl: "https://fixture.invalid/v1",
                api: "openai-completions",
                models: [createTestModelDefinition("unknown", { name: "Unknown" })],
              },
            },
          },
        };
        await state.writeConfig(config);
        setRuntimeConfigSnapshot(config);
        await state.writeAuthProfiles({
          version: 1,
          order: { openai: ["openai:synthetic"] },
          profiles: {
            "openai:synthetic": {
              type: "api_key",
              provider: "openai",
              key: "synthetic-openai-key",
            },
          },
        });

        const backend = new EmbeddedTuiBackend();
        backend.start();
        try {
          const coldLocal = await backend.listModels();
          expect(coldLocal.find((row) => row.id === "gpt-6-astra")).toMatchObject({
            available: true,
            serviceTiers: ["priority", "ultrafast"],
          });

          const owner = getPublishedPreparedModelCatalogOwnerSnapshot({
            agentId: "main",
            config,
          });
          expect(owner).toBeDefined();
          await owner?.loadFullModelCatalog?.({ changedOnly: true, providerIds: ["openai"] });

          const published = getPublishedPreparedModelCatalogOwnerSnapshot({
            agentId: "main",
            config,
          });
          expect(published).toBeDefined();
          const resolved = resolvePublishedModelCatalogOwner(published!);
          const gatewaySnapshot = {
            ...resolved.modelCatalog,
            ...resolved,
            catalogComplete: true,
            authMaterializations: getPreparedModelRuntimeAuthMaterializations(published!),
          } as PreparedGatewayModelCatalogSnapshot;
          const loadGatewayModelCatalogSnapshot = async () => gatewaySnapshot;
          const context: GatewayModelCatalogContext = {
            getRuntimeConfig: () => config,
            loadGatewayModelCatalogSnapshot,
            logGateway: { debug: () => undefined },
          };
          registerGatewayModelCatalogPrivateAccess(loadGatewayModelCatalogSnapshot, {
            readPrepared: async () => gatewaySnapshot,
            loadDeferred: async () => gatewaySnapshot,
          });
          const gateway = await buildModelsListResult({
            source: { kind: "gateway", context },
            agentId: "main",
            params: { includeDetails: true },
          });
          const tierModel = gateway.models.find((row) => row.id === "gpt-6-astra");
          expect(tierModel).toMatchObject({
            available: true,
            serviceTiers: ["priority", "ultrafast"],
          });
          expect(gateway.models.find((row) => row.id === "gpt-6.1-sol")).toBeDefined();
          expect(gateway.models.find((row) => row.id === "unknown")).not.toHaveProperty(
            "available",
          );
          expect(requests).toHaveLength(1);
        } finally {
          await backend.stop();
        }
      }),
  );
});
