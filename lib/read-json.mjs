// Reads a JSON request body with a size limit. Returns {value} or {error: Response}.
export async function readJson(req, limit = 32768) {
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
    return { error: Response.json({ error: "JSON required" }, { status: 415 }) };
  const chunks = [];
  let size = 0;
  for await (const chunk of req.body || []) {
    size += chunk.length;
    if (size > limit) return { error: Response.json({ error: "Request too large" }, { status: 413 }) };
    chunks.push(chunk);
  }
  try {
    return { value: JSON.parse(Buffer.concat(chunks)) };
  } catch {
    return { error: Response.json({ error: "Invalid JSON" }, { status: 400 }) };
  }
}
