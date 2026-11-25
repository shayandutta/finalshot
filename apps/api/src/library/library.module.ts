import { Module } from "@nestjs/common";
import { BrandKitController } from "./brandKit.controller";
import { FaceModelController } from "./faceModel.controller";
import { LibraryController } from "./library.controller";

// BrandKitController first: its fixed path ("library/brand-kit") must win over LibraryController's ":id" routes
@Module({ controllers: [BrandKitController, FaceModelController, LibraryController] })
export class LibraryModule {}
