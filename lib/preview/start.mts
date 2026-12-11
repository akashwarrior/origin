import { startPreviewService } from "./service.ts";

const server = startPreviewService();
server.on("listening", () => console.info("Origin preview proxy listening", server.address()));
