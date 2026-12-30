import "server-only";

import { isRecord, visitContextValues } from "@/ai/context/estimate";
import type { ModelMessage } from "@/ai/model/messages";
import type { AssetStore } from "@/ai/environment";
import type { Prisma } from "@/generated/prisma/client";

/**
 * A compacted context is stored so the next turn can start from it instead of the full history.
 * Model messages are plain JSON with attachments as asset references, so it is stored as is.
 */

type StoredContextCheckpoint = {
  throughMessageId: string;
  checkpointMessages: Prisma.JsonValue;
  retainedAssetIds: string[];
};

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
export async function checkpointMessages(
  checkpoint: StoredContextCheckpoint,
  assets: AssetStore,
): Promise<ModelMessage[]> {
  const messages = checkpoint.checkpointMessages;
  if (!isModelMessages(messages)) {
    throw new Error("Stored context checkpoint does not contain valid model messages");
  }
  const ids = assetIdsIn(messages);
  if (ids.length && (await assets.describe(ids)).length !== ids.length) {
    throw new Error("Stored context checkpoint references unavailable assets");
  }
  return messages;
}

/** A compacted context, ready to store. */
export function checkpointForStorage(messages: ModelMessage[]) {
  return {
    checkpointMessages: JSON.parse(JSON.stringify(messages)) as Prisma.InputJsonValue,
    retainedAssetIds: assetIdsIn(messages),
  };
}
