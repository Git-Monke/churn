// Types only: lets route schemas carry operationId, tags and summary.
import type {} from "@fastify/swagger";
import type { FastifyInstance } from "fastify";
import { Type, type Static, type TSchema } from "typebox";

const models = new Map<string, TSchema>();

/** Name a schema so it becomes a reusable component in the OpenAPI document. */
export function model<T extends TSchema>(name: string, schema: T): T {
  if (models.has(name)) {
    throw new Error(`Duplicate schema name: ${name}`);
  }
  const named = Object.assign(schema, { $id: name });
  models.set(name, named);
  return named;
}

/** Point at a named schema instead of inlining it, keeping its static type. */
export function ref<T extends TSchema>(schema: T) {
  const id = (schema as { $id?: string }).$id;
  if (!id) {
    throw new Error("ref() needs a schema created with model()");
  }
  return Type.Unsafe<Static<T>>({ $ref: `${id}#` });
}

/** Make every named schema resolvable; call before registering routes. */
export function registerModels(app: FastifyInstance): void {
  for (const schema of models.values()) {
    app.addSchema(schema);
  }
}

/** `Type.Enum` omits `type`, which some client generators need. */
export function stringEnum<const T extends readonly string[]>(
  values: T,
  options: { description?: string } = {},
) {
  return Type.Unsafe<T[number]>({ type: "string", enum: [...values], ...options });
}

/** A timestamp churn produced itself with `toISOString()`. */
export const Timestamp = Type.String({ format: "date-time" });

export const ErrorResponse = model(
  "ErrorResponse",
  Type.Object(
    {
      error: Type.Object({
        code: Type.String({ description: "Stable, machine-readable reason." }),
        message: Type.String({ description: "Explanation that is safe to show to a person." }),
      }),
    },
    { description: "The request failed." },
  ),
);
export type ErrorResponse = Static<typeof ErrorResponse>;

export const ArrServiceState = stringEnum(["ok", "unconfigured", "unauthorized", "unreachable"]);
export type ArrServiceState = Static<typeof ArrServiceState>;

export const RequestKind = stringEnum(["movie", "series"]);
export type RequestKind = Static<typeof RequestKind>;
