import type { FastifyPluginAsync } from "fastify";
import { AppError } from "../../shared/errors.js";
import {
  GetContentItemsQuerySchema,
  PutContentItemsSchema,
  WorkspaceScopeSchema,
} from "./items/schemas.js";
import {
  deleteContentItem,
  listContentItems,
  replaceContentItemsForScope,
} from "./items/store.js";
import { getContentWorkspace } from "./workspace.js";

function validationMessage(error: {
  issues: Array<{ path: PropertyKey[]; message: string }>;
}): string {
  return error.issues
    .map((i) => `${i.path.join(".")}: ${i.message}`)
    .join(", ");
}

export const contentRoutes: FastifyPluginAsync = async (app) => {
  // GET /api/v1/content/items?scope=&kind=
  app.get("/items", async (request, reply) => {
    const parsed = GetContentItemsQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError(validationMessage(parsed.error), 400, "validation_error");
    }
    const items = await listContentItems(parsed.data);
    return reply.send(items);
  });

  // PUT /api/v1/content/items body { scope, kind, items: [...] }
  app.put("/items", async (request, reply) => {
    const parsed = PutContentItemsSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError(validationMessage(parsed.error), 400, "validation_error");
    }
    const updated = await replaceContentItemsForScope(
      parsed.data.scope,
      parsed.data.kind,
      parsed.data.items
    );
    return reply.send(updated);
  });

  // DELETE /api/v1/content/items/:id
  app.delete("/items/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    await deleteContentItem(id);
    return reply.send({ success: true });
  });

  // GET /api/v1/content/workspaces/:scope
  app.get("/workspaces/:scope", async (request, reply) => {
    const { scope } = request.params as { scope?: string };
    const parsed = WorkspaceScopeSchema.safeParse(scope);
    if (!parsed.success) {
      throw new AppError(validationMessage(parsed.error), 400, "validation_error");
    }
    const workspace = await getContentWorkspace(parsed.data);
    return reply.send(workspace);
  });
};
