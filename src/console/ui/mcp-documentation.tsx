import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/tabs";
import { asRecord } from "../../records";
import type { McpOperation } from "../../verification/mcp-types";

function typeName(schema: unknown): string {
  const field = asRecord(schema);
  if (!field) return schema === false ? "不可用" : "任意类型";
  if (typeof field.type === "string") return field.type;
  if (Array.isArray(field.type)) return field.type.filter((t) => typeof t === "string").join(" | ");
  const variants = field.anyOf ?? field.oneOf;
  if (Array.isArray(variants)) return variants.map(typeName).join(" | ");
  return typeof field.$ref === "string" ? field.$ref : "见 Schema";
}

export function searchText(t: McpOperation) {
  const doc = t.documentation;
  const props = asRecord(doc.inputSchema?.properties);
  return [
    t.connector,
    t.name,
    doc.title,
    doc.description,
    doc._meta.connector_description,
    ...t.parameters,
    ...t.parameters.map((key) => asRecord(props?.[key])?.description),
  ]
    .filter((v) => typeof v === "string")
    .join(" ")
    .toLowerCase();
}

export function McpDocumentation({ tool }: { tool: McpOperation }) {
  const { title, description, inputSchema, outputSchema, ...metadata } = tool.documentation;
  const connector = metadata._meta.connector_description;
  const props = asRecord(inputSchema?.properties);
  const keys = [...new Set([...tool.required, ...tool.parameters])];
  return (
    <div className="mcp-reference">
      {title ? <h3>{title}</h3> : null}
      <p>{description || "上游未提供工具说明。"}</p>
      {typeof connector === "string" && connector ? (
        <details>
          <summary>{tool.connector} · 应用说明</summary>
          <p>{connector}</p>
        </details>
      ) : null}
      <h3>调用参数</h3>
      {keys.length ? (
        <table className="ledger">
          <thead>
            <tr>
              <th scope="col">参数</th>
              <th scope="col">类型</th>
              <th scope="col">说明与约束</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((key) => {
              const field = asRecord(props?.[key]);
              return (
                <tr key={key}>
                  <td data-phone="wide">
                    <strong className="mono">{key}</strong> · {tool.required.includes(key) ? "必填" : "可选"}
                  </td>
                  <td data-label="类型">{typeName(props?.[key])}</td>
                  <td data-phone="wide">
                    {typeof field?.description === "string" && field.description ? (
                      <p>{field.description}</p>
                    ) : (
                      <p className="sub">上游未提供参数说明</p>
                    )}
                    {field?.default !== undefined ? (
                      <p>
                        默认值 <code>{JSON.stringify(field.default)}</code>
                      </p>
                    ) : null}
                    {Array.isArray(field?.enum) ? (
                      <p>
                        可选值 <code>{JSON.stringify(field.enum)}</code>
                      </p>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="sub">上游未列出用户参数</p>
      )}
      {tool.accounts || (props && Object.hasOwn(props, "link_id")) ? <p>请勿在调用参数中填写 link_id。</p> : null}
      <Tabs defaultValue="example">
        <TabsList aria-label="调用参考">
          <TabsTrigger value="example">示例</TabsTrigger>
          <TabsTrigger value="input">输入</TabsTrigger>
          <TabsTrigger value="output">输出</TabsTrigger>
          <TabsTrigger value="meta">元数据</TabsTrigger>
        </TabsList>
        {(
          [
            [
              "example",
              "调用示例",
              {
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                  name: tool.name,
                  arguments: Object.fromEntries(tool.required.map((key) => [key, "<" + key + ">"])),
                },
              },
            ],
            ["input", "输入 Schema", inputSchema],
            ["output", "输出 Schema", outputSchema],
            ["meta", "工具元数据", metadata],
          ] as const
        ).map(([id, label, value]) => (
          <TabsContent key={id} value={id}>
            {value ? (
              <>
                <h3>{label}</h3>
                <pre className="code">{JSON.stringify(value, null, 2)}</pre>
              </>
            ) : (
              <p className="sub">{label} · 上游未提供</p>
            )}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
