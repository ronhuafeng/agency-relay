import { buildClientSetupFiles, CLIENT_SETUP_TOKEN_PLACEHOLDER } from "../client-setup";
import { ConfigurationInstructions, type ConfigurationHelpProps } from "./configuration-instructions";

/** Public previews always use the placeholder, never newly issued or user input keys. */
export function configurationTargets(scopes: readonly string[]) {
  return buildClientSetupFiles({token:CLIENT_SETUP_TOKEN_PLACEHOLDER,scopes}).map(({client,clientLabel,filename,installTarget,content})=>({
    client,clientLabel,filename,installTarget,template:content.split("\n").filter(line=>!line.startsWith("#")).join("\n").trim()
  }));
}

export { ConfigurationInstructions, type ConfigurationHelpProps };
