import { Module } from "@nestjs/common";
import { MediaController } from "../media/media.controller";
import { EventsController } from "./events.controller";
import { EventsService } from "./events.service";

@Module({ controllers: [EventsController, MediaController], providers: [EventsService] })
export class RealtimeModule {}
