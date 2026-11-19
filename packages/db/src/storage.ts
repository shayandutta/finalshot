import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * MinIO (S3-compatible) object storage. All media lives here; provider URLs
 * expire, so outputs are copied in immediately after generation.
 */
export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  presignedUrl(key: string, expiresInSec?: number, opts?: { downloadName?: string }): Promise<string>;
  /** URL the browser can PUT a file to directly (the API never streams big uploads). */
  presignedPutUrl(key: string, contentType: string, expiresInSec?: number): Promise<string>;
  head(key: string): Promise<{ size: number; contentType?: string } | null>;
  remove(key: string): Promise<void>;
}

export function createStorage(env: { S3_ENDPOINT: string; S3_BUCKET: string; S3_ACCESS_KEY: string; S3_SECRET_KEY: string }): Storage {
  const client = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: "us-east-1", // MinIO ignores it, the SDK requires it
    forcePathStyle: true, // http://host:9000/bucket/key instead of bucket.host
    credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
  });
  const Bucket = env.S3_BUCKET;

  return {
    async put(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }));
    },
    async get(key) {
      const res = await client.send(new GetObjectCommand({ Bucket, Key: key }));
      return Buffer.from(await res.Body!.transformToByteArray());
    },
    presignedUrl(key, expiresInSec = 3600, opts = {}) {
      // downloadName: the browser saves the file under this name instead of the storage key
      const disposition = opts.downloadName ? `attachment; filename="${opts.downloadName.replace(/["\\\r\n]/g, "")}"` : undefined;
      return getSignedUrl(client, new GetObjectCommand({ Bucket, Key: key, ResponseContentDisposition: disposition }), { expiresIn: expiresInSec });
    },
    presignedPutUrl(key, contentType, expiresInSec = 900) {
      return getSignedUrl(client, new PutObjectCommand({ Bucket, Key: key, ContentType: contentType }), { expiresIn: expiresInSec });
    },
    async head(key) {
      try {
        const r = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return { size: Number(r.ContentLength ?? 0), contentType: r.ContentType };
      } catch {
        return null;
      }
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
  };
}

/** Where a node's output for one job attempt is stored. */
export function outputKey(projectId: string, nodeId: string, jobId: string, ext: string): string {
  return `projects/${projectId}/nodes/${nodeId}/${jobId}.${ext}`;
}
