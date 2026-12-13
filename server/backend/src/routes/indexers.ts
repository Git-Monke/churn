import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import { requireAdmin } from "../auth.js";
import type { IndexerService } from "../indexers.js";
import { ArrIdParam, ErrorResponse, noContent, ref } from "../schemas/common.js";
import {
  AddIndexerRequest,
  IndexerCatalog,
  IndexerTestResult,
  ManagedIndexer,
  UpdateIndexerRequest,
} from "../schemas/indexers.js";

const IndexerParams = Type.Object({ id: ArrIdParam });

export function registerIndexerRoutes(app: FastifyInstance, service: IndexerService): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get("/api/indexers", {
    schema: {
      operationId: "listIndexers",
      tags: ["indexers"],
      summary: "List the indexers set up in Prowlarr",
      description: "Administrators only.",
      response: {
        200: Type.Array(ref(ManagedIndexer), { description: "Enabled and disabled indexers." }),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    return service.list();
  });

  api.get("/api/indexers/catalog", {
    schema: {
      operationId: "listIndexerCatalog",
      tags: ["indexers"],
      summary: "List public indexers that can be added",
      description:
        "Administrators only. Covers public torrent sites with movies or TV; trackers that need an account are set up in Prowlarr.",
      response: { 200: ref(IndexerCatalog), default: ref(ErrorResponse) },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    return service.catalog();
  });

  api.post("/api/indexers", {
    schema: {
      operationId: "addIndexer",
      tags: ["indexers"],
      summary: "Add a public indexer",
      description:
        "Administrators only. Prowlarr tests the connection first; a failed test answers 422 `indexer_test_failed` and adds nothing unless `force` is set.",
      body: ref(AddIndexerRequest),
      response: { 201: ref(ManagedIndexer), default: ref(ErrorResponse) },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    const indexer = await service.add(request.body.definition, request.body.force === true);
    reply.code(201);
    return indexer;
  });

  api.patch("/api/indexers/:id", {
    schema: {
      operationId: "updateIndexer",
      tags: ["indexers"],
      summary: "Turn an indexer on or off",
      description: "Administrators only.",
      params: IndexerParams,
      body: ref(UpdateIndexerRequest),
      response: { 200: ref(ManagedIndexer), default: ref(ErrorResponse) },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    return service.setEnabled(Number(request.params.id), request.body.enabled);
  });

  api.post("/api/indexers/:id/test", {
    schema: {
      operationId: "testIndexer",
      tags: ["indexers"],
      summary: "Test the connection to an indexer",
      description: "Administrators only. A passing test also ends Prowlarr's back-off.",
      params: IndexerParams,
      response: { 200: ref(IndexerTestResult), default: ref(ErrorResponse) },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    return service.test(Number(request.params.id));
  });

  api.delete("/api/indexers/:id", {
    schema: {
      operationId: "removeIndexer",
      tags: ["indexers"],
      summary: "Remove an indexer from Prowlarr",
      description: "Administrators only.",
      params: IndexerParams,
      response: { 204: noContent("The indexer was removed."), default: ref(ErrorResponse) },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    await service.remove(Number(request.params.id));
    return reply.code(204).send();
  });
}
