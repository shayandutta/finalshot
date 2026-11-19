import { Injectable } from "@nestjs/common";
import { createStorage, type Storage } from "@frameloop/db";
import { env } from "./env";

/** MinIO access for the API (presigned URLs for the browser). */
@Injectable()
export class StorageService {
  readonly storage: Storage = createStorage(env);
}
