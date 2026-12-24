import { PUBLIC_ID_PATTERN } from "../public-id";
import { Icon } from "./icon";

/** The one field that finds a request record: by its number, or by the client's own identifier. */
export function RequestIdSearch({ name, value }: { readonly name: string; readonly value: string }) {
  return <label className="search"><Icon name="search" />
    <input type="search" name={name} defaultValue={value} placeholder="记录 ID 或请求 ID" aria-label="按记录 ID 或请求 ID 查找" maxLength={128} autoComplete="off"
      pattern={`\\s*(?:${PUBLIC_ID_PATTERN})?\\s*`} title="请输入记录 ID 或请求 ID，以字母或数字开头，可包含点、冒号、下划线和连字符。" /></label>;
}
