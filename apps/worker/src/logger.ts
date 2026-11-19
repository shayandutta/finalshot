import pino from "pino";

// Child loggers will add jobId / nodeId / projectId (SPEC §3).
export const logger = pino({ name: "worker" });
