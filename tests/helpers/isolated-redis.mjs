import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import Redis from "ioredis";

const executable = process.platform === "win32" ? "redis-server.exe" : "redis-server";
const binary = process.env.AICHAT_TEST_REDIS_SERVER || [
  ...(process.env.PATH || "").split(path.delimiter),
  ...(process.platform === "win32" ? [path.join(process.env.ProgramFiles || "C:\\Program Files", "Redis")] : []),
].map((dir) => path.join(dir, executable)).find(existsSync);

export const redisTestOptions = {
  skip: binary ? false : "需要 redis-server，或设置 AICHAT_TEST_REDIS_SERVER 指向测试用可执行文件",
  timeout: 20000,
};

// 仅连接新启动的本地实例。独立临时目录和随机口令，完全不读取应用的 Redis 配置。
export const startIsolatedRedis = async (t) => {
  const host = "127.0.0.1";
  const reservation = createServer();
  reservation.listen(0, host);
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  const cwd = await mkdtemp(path.join(tmpdir(), "aichat-redis-test-"));
  const password = randomUUID();
  const server = spawn(binary, [
    "--bind", host, "--port", String(port), "--requirepass", password,
    "--save", "", "--appendonly", "no",
  ], { cwd, windowsHide: true, stdio: "ignore" });
  const client = new Redis({
    host, port, password, lazyConnect: true, connectTimeout: 1500, maxRetriesPerRequest: 60,
    retryStrategy: (attempt) => attempt < 60 ? 50 : null,
  });
  client.on("error", () => {});
  t.after(async () => {
    client.disconnect();
    if (server.pid && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  });
  await once(server, "spawn");
  await client.ping();
  return client;
};
