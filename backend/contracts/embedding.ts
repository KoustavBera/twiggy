import { z } from "zod";

export const embeddingModel = Object.freeze({
  id: "gemini-embedding-001",
  revision: "v1beta",
  dimensions: 384,
});

export const embeddingVectorSchema = z
  .array(z.number())
  .length(embeddingModel.dimensions)
  .refine((values) => values.some((value) => value !== 0), {
    message: "Cosine distance requires a nonzero vector",
  });
