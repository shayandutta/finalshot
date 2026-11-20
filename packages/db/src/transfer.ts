import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutBucketLifecycleConfigurationCommand, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Temporary transfer storage on Cloudflare R2 (Kaggle can't reach the local MinIO): a private
 * bucket, presigned URLs only, every object deleted after 1 day by a lifecycle rule. MinIO stays
 * the main store; nothing here is kept.
 */
export interface Transfer {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  exists(key: string): Promise<boolean>;
  remove(key: string): Promise<void>;
  /** Kaggle reads with this (valid for `seconds`). Works before the object exists. */
  getUrl(key: string, seconds: number): Promise<string>;
  /** Kaggle uploads a finished clip with this. */
  putUrl(key: string, contentType: string, seconds: number): Promise<string>;
  /** Lifecycle rule: delete everything after 1 day. */
  expireAfterOneDay(): Promise<void>;
}

export interface TransferEnv { R2_ACCOUNT_ID: string; R2_ACCESS_KEY_ID: string; R2_SECRET_ACCESS_KEY: string; R2_BUCKET: string }

export const transferConfigured = (env: Partial<TransferEnv>) => !!(env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET);

export function createTransfer(env: TransferEnv): Transfer {
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
  });
  const Bucket = env.R2_BUCKET;
  return {
    async put(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }));
    },
    async get(key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket, Key: key }));
        return Buffer.from(await res.Body!.transformToByteArray());
      } catch (err) {
        if ((err as { name?: string }).name === "NoSuchKey") return null;
        throw err;
      }
    },
    async exists(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return true;
      } catch (err) {
        if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return false;
        throw err;
      }
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    getUrl(key, seconds) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket, Key: key }), { expiresIn: seconds });
    },
    putUrl(key, contentType, seconds) {
      return getSignedUrl(client, new PutObjectCommand({ Bucket, Key: key, ContentType: contentType }), { expiresIn: seconds });
    },
    async expireAfterOneDay() {
      await client.send(new PutBucketLifecycleConfigurationCommand({
        Bucket,
        LifecycleConfiguration: { Rules: [{ ID: "frameloop-transfer-1-day", Status: "Enabled", Filter: { Prefix: "" }, Expiration: { Days: 1 } }] },
      }));
    },
  };
}

/** Object keys: keyframes go up as they pass, clips come back as they finish. */
export const transferKeys = {
  keyframe: (videoJobId: string) => `kf/${videoJobId}.png`,
  clip: (videoJobId: string) => `clip/${videoJobId}.mp4`,
  preview: (videoJobId: string) => `preview/${videoJobId}.mp4`,
};
