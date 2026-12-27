import {
  APICallError,
  JSONParseError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  TypeValidationError,
} from "ai";
import { z } from "zod";
import { searchFieldsSchema } from "../contracts/search";

const issueFields = new Set([
  ...Object.keys(searchFieldsSchema.shape),
  "decision",
  "action",
  "change",
  "remove",
  "use_memory",
  "input",
  "dish_query",
  "max_dish_price_inr",
  "heat",
  "bounds",
  "user_phrase",
  "restaurant_id",
  "dish_id",
  "operation",
  "position",
  "replacement_dish_id",
  "replacement_position",
  "quantity",
  "milder",
  "constraints",
  "max_order_total_inr",
  "order_id",
  "order_position",
  "reject_reason",
  "topic",
]);

export function genieErrorDetails(error: unknown) {
  const errorTypes = [];
  const issuePaths = new Set<string>();
  let statusCode: number | undefined;
  for (let depth = 0; depth < 5 && error instanceof Error; depth++) {
    if (APICallError.isInstance(error)) {
      errorTypes.push("APICallError");
      const status = error.statusCode;
      if (
        status !== undefined &&
        Number.isInteger(status) &&
        status >= 100 &&
        status <= 599
      ) {
        statusCode = status;
      }
    } else if (NoObjectGeneratedError.isInstance(error)) {
      errorTypes.push("NoObjectGeneratedError");
    } else if (NoOutputGeneratedError.isInstance(error)) {
      errorTypes.push("NoOutputGeneratedError");
    } else if (TypeValidationError.isInstance(error)) {
      errorTypes.push("TypeValidationError");
    } else if (JSONParseError.isInstance(error)) {
      errorTypes.push("JSONParseError");
    } else if (error instanceof z.ZodError) {
      errorTypes.push("ZodError");
      for (const { path } of error.issues.slice(0, 20)) {
        issuePaths.add(
          path
            .map((part) =>
              typeof part === "number"
                ? "[]"
                : typeof part === "string" && issueFields.has(part)
                  ? part
                  : "*",
            )
            .join(".") || "(root)",
        );
      }
    } else if (error instanceof DOMException) {
      errorTypes.push(
        error.name === "AbortError" || error.name === "TimeoutError"
          ? error.name
          : "DOMException",
      );
    } else {
      errorTypes.push("Error");
    }
    error = error.cause;
  }
  return { errorTypes, statusCode, issuePaths: [...issuePaths] };
}

export class GenieDecisionError extends Error {
  readonly details: ReturnType<typeof genieErrorDetails>;

  constructor(error: unknown) {
    super("Genie could not interpret the message");
    this.name = "GenieDecisionError";
    this.details = genieErrorDetails(error);
  }
}
