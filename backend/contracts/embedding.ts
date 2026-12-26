import { z } from "zod";

export const embeddingModel = Object.freeze({
  id: "sentence-transformers/all-MiniLM-L6-v2",
  revision: "1110a243fdf4706b3f48f1d95db1a4f5529b4d41",
  dimensions: 384,
});

export const embeddingVectorSchema = z
  .array(z.number())
  .length(embeddingModel.dimensions)
  .refine((values) => values.some((value) => value !== 0), {
    message: "Cosine distance requires a nonzero vector",
  });
