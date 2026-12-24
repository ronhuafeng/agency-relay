export type McpChoice = { connection: string; label: string; generation: string };
export type Check = { outcome: "success" | "failed" | "unknown"; started: string };
export type McpAccount = { id: string; label: string; latest?: Check };
export type McpOperation = {
  id: string;
  name: string;
  connector: string;
  group: string;
  parameters: string[];
  required: string[];
  readOnly: boolean;
  destructive: boolean;
  latest?: Check;
  ambiguous: boolean;
  accounts?: McpAccount[];
};
