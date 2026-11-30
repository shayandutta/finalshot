import pino from "pino";

// One root logger. Child loggers add jobId / nodeId / projectId.
export const logger = pino({
  name: "api",
  redact: ["req.headers.authorization", "*.apiKey", "*.token"],
});
