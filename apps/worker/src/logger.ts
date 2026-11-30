import pino from "pino";

// Child loggers will add jobId / nodeId / projectId.
export const logger = pino({ name: "worker" });
