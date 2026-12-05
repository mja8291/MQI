import { afterEach, describe, expect, it } from "vitest";
import { isRunning, resetJobs, runJob, useJobs } from "./jobs";
import { renderHook } from "@testing-library/react";

/** W124: one job per report; a repeated tap is ignored; separate reports each get a bar. */
describe("W124 report jobs", () => {
  afterEach(() => resetJobs());

  it("a second call with the same key starts nothing and gets the same result", async () => {
    let starts = 0;
    let finish!: () => void;
    const work = () => {
      starts++;
      return new Promise<string>((r) => (finish = () => r("file")));
    };
    const a = runJob("pdf:1", "PDF · A", work);
    const b = runJob("pdf:1", "PDF · A", work);
    expect(starts).toBe(1);
    expect(isRunning("pdf:1")).toBe(true);
    finish();
    expect(await a).toBe("file");
    expect(await b).toBe("file");
    expect(isRunning("pdf:1")).toBe(false);
  });

  it("different reports run side by side, each with its own bar and progress", async () => {
    let done1!: () => void;
    const one = runJob("pdf:1", "PDF · A", (job) => {
      job.update("Fetching photos 3 of 10", 0.4);
      return new Promise<void>((r) => (done1 = r));
    });
    const two = runJob("xls:1", "Excel · A", () => Promise.reject(new Error("offline")));
    await expect(two).rejects.toThrow("offline");
    const jobs = useJobsNow();
    expect(jobs.map((j) => [j.key, j.state])).toEqual([["pdf:1", "running"], ["xls:1", "failed"]]);
    expect(jobs[0]).toMatchObject({ stage: "Fetching photos 3 of 10", progress: 0.4 });
    done1();
    await one;
    expect(useJobsNow()[0]).toMatchObject({ state: "done", progress: 1 });
  });
});

function useJobsNow() {
  return renderHook(() => useJobs()).result.current;
}
