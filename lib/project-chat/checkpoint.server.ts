import "server-only";

import { isRecord, visitContextValues } from "@/ai/context/estimate";
import type { ModelMessage } from "@/ai/model/messages";
import type { AssetStore } from "@/ai/environment";

function assetIdsIn(messages: unknown) {
  const ids = new Set<string>();
  visitContextValues(messages, (value) => {
    if (isRecord(value) && value.type === "file" && typeof value.assetId === "string") {
      ids.add(value.assetId);
    }
  });
  return [...ids];
}

function isModelMessages(value: unknown): value is ModelMessage[] {
  return (
    Array.isArray(value) &&
    value.every(
      (message) => isRecord(message) && ["user", "assistant", "tool"].includes(String(message.role)),
    )
  );
}

/** The stored compacted context, once its attachments are known to still exist. */
export async function checkpointMessages(messages: unknown, assets: AssetStore): Promise<ModelMessage[]> {
  if (!isModelMessages(messages)) {
    throw new Error("Stored context checkpoint does not contain valid model messages");
  }
  const ids = assetIdsIn(messages);
  if (ids.length && (await assets.describe(ids)).length !== ids.length) {
    throw new Error("Stored context checkpoint references unavailable assets");
  }
  return messages;
}
