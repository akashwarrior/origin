import { route } from "@/lib/http.server";
import {
  getProjectChat,
  startProjectChat,
} from "@/lib/project-chat/run.server";

export const maxDuration = 300;

export const GET = route(getProjectChat);
export const POST = route(startProjectChat);
