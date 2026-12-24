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

function JsonSection({ label, value }: { label: string; value: unknown }) {
  return value == null ? (
    <p className="sub">{label} · 上游未提供</p>
  ) : (
    <details>
      <summary>{label}</summary>
      <pre className="code">{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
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
        keys.map((key) => {
          const field = asRecord(props?.[key]);
          return (
            <div className="catalog-reference" key={key}>
              <p>
                <strong className="mono">{key}</strong> · {tool.required.includes(key) ? "必填" : "可选"} ·{" "}
                {typeName(props?.[key])}
              </p>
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
            </div>
          );
        })
      ) : (
        <p className="sub">上游未列出用户参数</p>
      )}
      {tool.accounts || (props && Object.hasOwn(props, "link_id")) ? <p>请勿在调用参数中填写 link_id。</p> : null}
      <JsonSection label="输入 Schema" value={inputSchema} />
      <JsonSection label="输出 Schema" value={outputSchema} />
      <JsonSection label="工具元数据" value={metadata} />
    </div>
  );
}
