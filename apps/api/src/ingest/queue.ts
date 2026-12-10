import { pool } from "../db/pool.js";
import { ingestVersion } from "./pipeline.js";

type Job = Parameters<typeof ingestVersion>[0];

/**
 * In-process, one-at-a-time queue. Embedding is CPU-bound, so running jobs in parallel
 * would only slow every upload down. A restart loses queued jobs; since we don't keep
 * original files, those versions are marked failed on boot and the user re-uploads.
 */
const jobs: Job[] = [];
let running = false;
let idleWaiters: (() => void)[] = [];

export function enqueueIngest(job: Job) {
  jobs.push(job);
  void drain();
}

async function drain() {
  if (running) return;
  running = true;
  try {
    while (jobs.length) await ingestVersion(jobs.shift()!);
  } finally {
    running = false;
    idleWaiters.forEach((fn) => fn());
    idleWaiters = [];
  }
}

/** For tests: resolves when the queue is empty. */
export function whenIdle(): Promise<void> {
  if (!running && jobs.length === 0) return Promise.resolve();
  return new Promise((r) => idleWaiters.push(r));
}

export async function failInterruptedJobs() {
  await pool.query(
    `UPDATE document_versions SET status='failed', error='Processing was interrupted by a server restart. Please upload the file again.'
      WHERE status='processing'`,
  );
}
