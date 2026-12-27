import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import type { CreatorLogoService } from "../creator-logos.js";
import { ApiError } from "../errors.js";
import { sendImage } from "../image-loader.js";
import { ErrorResponse, fileContent, ref } from "../schemas/common.js";

export function registerCreatorLogoRoutes(
  app: FastifyInstance,
  creatorLogos: CreatorLogoService,
): void {
  app.get<{ Querystring: { name: string } }>(
    "/api/creator-logos",
    {
      schema: {
        operationId: "getCreatorLogo",
        tags: ["library"],
        summary: "Get a company logo for a creator",
        description: "Resolves a studio or network name through Brandfetch and caches the image.",
        querystring: Type.Object({
          name: Type.String({
            minLength: 1,
            maxLength: 120,
            description: "Studio, network, or creator name.",
          }),
        }),
        response: {
          200: fileContent("image/*", "The logo image."),
          304: { description: "Not modified." },
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      const image = await creatorLogos.getLogo(request.query.name);
      if (!image) {
        throw new ApiError(404, "creator_logo_not_found", "No logo found for this creator");
      }
      return sendImage(request, reply, image);
    },
  );
}
