import { consolidate, type ReviewMemory } from "./memory-review";
import path from "node:path";
import { createHash } from "node:crypto";
import type { MemoryVectorStore } from "mem0ai/oss";
import type { redis } from "./redis";

type Source = Pick<typeof redis, "get" | "scan">;
type Embed = (text: string) => Promise<number[]>;
const prefixes = [
  "ai:user:",
  "ai:summary:",
  "ai:summary_detail:",
  "ai:memory:chat:",
];
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const vectorId = (key: string, index: number) => digest(key) + ":" + index;

export class LocalMemory {
  private retryAfter = new Map<string, number>();
  private pending = new Map<string, Promise<void>>();
  constructor(
    private source: Source,
    private store: MemoryVectorStore,
    private embed: Embed,
    private review?: ReviewMemory,
  ) {}

  // Read the latest Redis value inside the queue, including during startup.
  sync(key: string, guid?: string) {
    const previous = this.pending.get(key) || Promise.resolve();
    const task = previous
      .catch(() => {})
      .then(() => this.replace(key, guid))
      .finally(() => {
        if (this.pending.get(key) === task) this.pending.delete(key);
      });
    this.pending.set(key, task);
    return task;
  }

  private async replace(key: string, guid?: string) {
    const raw = await this.source.get(key);
    const head = await this.store.get(vectorId(key, 0));
    const oldCount = Number(head?.payload.count || 0);
    const revision = raw === null ? null : digest(raw);
    const user = key.startsWith("ai:user:");
    const shouldReview = user && this.review && raw;
    if (
      head &&
      revision === head.payload.revision &&
      (!shouldReview || head.payload.reviewed)
    )
      return;
    let view = raw;
    let reviewed = false;
    if (raw && user && this.review) {
      const prior = head?.payload;
      const offset = prior?.rawLength;
      const appended =
        prior?.reviewed &&
        raw[offset] === "\n" &&
        digest(raw.slice(0, offset)) === prior.revision;
      try {
        if (
          appended &&
          (prior.view.length > 8000 || prior.view.split("\n").length > 64)
        ) {
          const added = raw.slice(offset + 1);
          const hits = await this.store.search(
            await this.embed(added.slice(0, 320)),
            32,
            { key },
          );
          const lines: string[] = prior.view.split("\n");
          const selected = new Set<number>();
          let budget = 8000;
          for (const hit of hits) {
            const fragment = String(hit.payload.data).trim();
            if (!fragment) continue;
            const index = lines.findIndex((line) => line.includes(fragment));
            if (
              index < 0 ||
              selected.has(index) ||
              lines[index].length > budget
            )
              continue;
            selected.add(index);
            budget -= lines[index].length;
          }
          const matches = lines.filter((_, i) => selected.has(i));
          const merged = await consolidate(
            [...matches, added].join("\n"),
            this.review,
            guid,
          );
          const remaining = new Set(merged.split("\n"));
          const retained = lines.filter((line, i) => {
            const unchanged = remaining.delete(line);
            return !selected.has(i) || unchanged;
          });
          view = [...retained, ...remaining].join("\n");
        } else {
          view = await consolidate(
            appended ? prior.view + raw.slice(offset) : raw,
            this.review,
            guid,
          );
        }
        reviewed = true;
        this.retryAfter.delete(key);
      } catch {
        if (guid) this.retryAfter.set(key, Date.now() + 300000);
        console.warn("[Mem0] 记忆整理未完成，保留原文，下次同步重试");
      }
    }
    const prefix = prefixes.find((p) => key.startsWith(p));
    if (!prefix) throw new Error("Unknown memory key");
    const scope = user
      ? key.slice(prefix.length)
      : key.slice(prefix.length, key.lastIndexOf(":"));
    const chunks =
      view === null
        ? []
        : view.match(user ? /[^\n]{1,320}\n?|\n/gu : /[\s\S]{1,320}/gu) || [""];
    const vectors: number[][] = [];
    const rows: {
      key: string;
      data: string;
      index: number;
      scope: string;
      kind: string;
      revision?: string | null;
      count?: number;
      reviewed?: boolean;
      view?: string | null;
      rawLength?: number;
    }[] = [];
    for (const [index, data] of chunks.entries()) {
      const id = vectorId(key, index);
      const old = await this.store.get(id);
      if (old?.payload.data === data && index > 0) continue;
      vectors.push(await this.embed(data || " "));
      rows.push({
        key,
        data,
        index,
        scope,
        kind: user ? "user" : "archive",
        ...(index === 0
          ? {
              revision,
              count: chunks.length,
              ...(reviewed ? { reviewed, view, rawLength: raw?.length } : {}),
            }
          : {}),
      });
    }
    if (user && (await this.source.get(key)) !== raw) return;
    if (rows.length)
      await this.store.insert(
        vectors,
        rows.map((row) => vectorId(key, row.index)),
        rows,
      );
    for (let i = oldCount - 1; i >= chunks.length; i--)
      await this.store.delete(vectorId(key, i));
  }

  async readUser(userKey: string, raw: string, guid?: string) {
    const head = await this.store.get(vectorId("ai:user:" + userKey, 0));
    const data = head?.payload;
    if (
      data?.reviewed &&
      data.revision === digest(raw) &&
      typeof data.view === "string"
    )
      return data.view;
    const key = "ai:user:" + userKey;
    if (
      guid &&
      this.review &&
      !this.pending.has(key) &&
      Date.now() >= (this.retryAfter.get(key) || 0)
    ) {
      void this.sync(key, guid).catch(() =>
        this.retryAfter.set(key, Date.now() + 300000),
      );
    }
    return raw;
  }

  async migrate() {
    let checked = 0;
    let failed = 0;
    const check = async (key: string) => {
      try {
        await this.sync(key);
        checked++;
      } catch {
        failed++;
      }
    };
    const [existing] = await this.store.list({}, Number.MAX_SAFE_INTEGER);
    // A crash between replacing a shorter record and removing its tail can leave orphan rows.
    const counts = new Map(
      existing
        .filter((row) => row.payload.index === 0)
        .map((row) => [String(row.payload.key), Number(row.payload.count)]),
    );
    for (const { id, payload } of existing) {
      if (payload.index >= (counts.get(payload.key) || 0))
        await this.store.delete(id);
    }
    const stale = new Set(existing.map((item) => String(item.payload.key)));
    for (const prefix of prefixes) {
      let cursor = "0";
      do {
        const page = await this.source.scan(
          cursor,
          "MATCH",
          prefix + "*",
          "COUNT",
          100,
        );
        cursor = page[0];
        for (const key of page[1]) {
          stale.delete(key);
          await check(key);
        }
      } while (cursor !== "0");
    }
    for (const key of stale) await check(key);
    return { checked, failed };
  }

  async search(query: string, kind: "user" | "archive", scope?: string) {
    if (!query.trim()) return [];
    const hits = await this.store.search(
      await this.embed(query.slice(0, 320)),
      24,
      { kind, ...(scope ? { scope } : {}) },
    );
    const valid = new Map<string, boolean>();
    const results: { key: string; data: string; score: number }[] = [];
    for (const hit of hits) {
      if ((hit.score || 0) < 0.55) continue;
      const key = String(hit.payload.key);
      if (!valid.has(key)) {
        const raw = await this.source.get(key);
        const head = await this.store.get(vectorId(key, 0));
        valid.set(
          key,
          raw !== null &&
            digest(raw) === head?.payload.revision &&
            userKeyMatches(key, kind, scope),
        );
      }
      if (valid.get(key))
        results.push({
          key,
          data: String(hit.payload.data),
          score: hit.score || 0,
        });
    }
    return results;
  }
}

function userKeyMatches(key: string, kind: string, scope?: string) {
  return kind === "user"
    ? !!scope && key === "ai:user:" + scope
    : !key.startsWith("ai:user:");
}

let active: LocalMemory | undefined;
export async function startMemory(
  source: Source,
  root = path.resolve("data/mem0"),
  review?: ReviewMemory,
) {
  process.env.MEM0_TELEMETRY = "false";
  const { MemoryVectorStore } = await import("mem0ai/oss");
  const { pipeline } = await import("@huggingface/transformers");
  const model = await pipeline(
    "feature-extraction",
    "Xenova/bge-small-zh-v1.5",
    {
      cache_dir: path.join(root, "models"),
      dtype: "q8",
      local_files_only: process.env.AICHAT_MEMORY_OFFLINE === "1",
      session_options: { intraOpNumThreads: 2 },
    },
  );
  const store = new MemoryVectorStore({
    dimension: 512,
    dbPath: path.join(root, "bge-zh.sqlite"),
  });
  active = new LocalMemory(
    source,
    store,
    async (text) =>
      Array.from(
        (await model(text, { pooling: "cls", normalize: true }))
          .data as Float32Array,
      ),
    review,
  );
  return active.migrate();
}

export async function readUserMemory(
  userKey: string,
  raw: string | null,
  guid?: string,
) {
  if (!raw || !active) return raw;
  try {
    return await active.readUser(userKey, raw, guid);
  } catch {
    return raw;
  }
}

export function syncMemory(key: string, guid?: string) {
  void active
    ?.sync(key, guid)
    .catch(() => console.warn("[Mem0] 同步失败，下次启动重试"));
}

export async function searchMemory(
  query: string,
  kind: "user" | "archive",
  scope?: string,
) {
  try {
    return (await active?.search(query, kind, scope)) || [];
  } catch {
    console.warn("[Mem0] 检索失败，使用 Redis");
    return [];
  }
}
