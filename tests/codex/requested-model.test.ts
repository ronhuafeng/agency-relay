import { describe, expect, it } from "vitest";
import { observeRequestedModel } from "../../src/codex/requested-model";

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
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      }
    });

    const forwarded = observeRequestedModel(new Headers({ "Content-Type": "application/json" }), stream, (value) => {
      model = value;
    });
    const actual = new Uint8Array(await new Response(forwarded).arrayBuffer());
    expect(actual).toEqual(encoder.encode(chunks.join("")));
    expect(model).toBe(expected);
  });
});
