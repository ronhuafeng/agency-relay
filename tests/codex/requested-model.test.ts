import { describe, expect, it } from "vitest";
import { inspectRequestedModel, observeRequestedModel } from "../../src/codex/requested-model";

describe("Codex requested model observation", () => {
  it.each([
    {
      name: "a top-level model split across upload chunks",
      chunks: ['{"model":"gpt-', '6.2-sol","input":"synthetic"}'],
      expected: "gpt-6.2-sol"
    },
    {
      name: "a model after nested lookalikes and escaped input",
      chunks: [
        JSON.stringify({ input: [{ model: "gpt-5.4", content: '{"model":"gpt-6-luna"}' }] }).slice(0, -1),
        ',"mo\\u0064el":"gpt-6.1-terra"}'
      ],
      expected: "gpt-6.1-terra"
    },
    {
      name: "an ambiguous model",
      chunks: ['{"model":"gpt-6.2-sol","model":"gpt-6-luna"}'],
      expected: null
    },
    {
      name: "an arbitrary user-defined name",
      chunks: ['{"model":"gpt-6.2-private-value"}'],
      expected: null
    },
    {
      name: "a model beyond the observation budget",
      chunks: ['{"input":"', "x".repeat(256 * 1024), '","model":"gpt-6.2-sol"}'],
      expected: null
    }
  ])("records $name without changing any bytes", async ({ chunks, expected }) => {
    const encoder = new TextEncoder();
    let model: string | null = null;
    const upload = () => new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      }
    });

    const forwarded = observeRequestedModel(new Headers({ "Content-Type": "application/json" }), upload(), (value) => {
      model = value;
    });
    const actual = new Uint8Array(await new Response(forwarded).arrayBuffer());
    expect(actual).toEqual(encoder.encode(chunks.join("")));
    expect(model).toBe(expected);

    const inspected = await inspectRequestedModel(new Request("https://relay.example.test/v1/responses", {
      method: "POST",
      duplex: "half",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(encoder.encode(chunks.join("")).byteLength)
      },
      body: upload()
    } as RequestInit));
    expect(inspected.model).toBe(expected);
    await expect(new Response(inspected.body).text()).resolves.toBe(chunks.join(""));
  });

  it("preserves large uploads with an early model and leaves compressed uploads opaque", async () => {
    const body = JSON.stringify({ model: "gpt-6.2-sol", input: "x".repeat(256 * 1024) });
    for (const encoding of ["identity", "zstd"]) {
      const upload = encoding === "identity" ? body : '{"model":"gpt-6.2-sol"}';
      const request = new Request("https://relay.example.test/v1/responses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Encoding": encoding,
          "Content-Length": String(upload.length)
        },
        body: upload
      });
      const inspected = await inspectRequestedModel(request);
      expect(inspected.model).toBeNull();
      const replayed = await new Response(inspected.body).text();
      expect(replayed === upload).toBe(true);
    }
  });
});
