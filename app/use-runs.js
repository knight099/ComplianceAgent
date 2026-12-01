"use client";
import { useEffect, useState } from "react";
export default function useRuns() {
  const [runs, setRuns] = useState(null),
    [error, setError] = useState("");
  async function load() {
    try {
      const r = await fetch("/api/v1/assessments", { cache: "no-store" });
      if (!r.ok) throw Error("Access review unavailable (" + r.status + ").");
      setRuns(await r.json());
      setError("");
    } catch (e) {
      setError(e.message);
    }
  }
  useEffect(() => {
    load();
  }, []);
  return { runs, error, load };
}
