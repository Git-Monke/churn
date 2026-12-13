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

/** A success response with no body. */
export function noContent(description: string) {
  return Type.Unsafe<void>({ type: "null", description });
}

/** A success response that is a file or stream rather than JSON. */
export function fileContent(contentType: string, description: string) {
  return {
    description,
    content: { [contentType]: { schema: { type: "string", format: "binary" } } },
  };
}

export const PositiveInteger = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const NonNegativeInteger = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

// Path and query values are validated as the strings they arrive as.

/** A Sonarr or Radarr id in a path or query. */
export const ArrIdParam = Type.String({
  pattern: "^0*[1-9][0-9]*$",
  maxLength: 10,
  description: "Positive integer.",
});

/** A season or episode number in a path or query. Season 0 is Specials. */
export const EpisodeNumberParam = Type.String({
  pattern: "^[0-9]{1,3}$",
  description: "Non-negative integer.",
});

export const JellyfinIdParam = Type.String({
  pattern: "^[A-Za-z0-9-]{1,64}$",
  description: "Jellyfin item id.",
});

/** Jellyfin's media source and play session ids. */
export const PlaybackIdParam = Type.String({ pattern: "^[A-Za-z0-9._~-]{1,128}$" });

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
