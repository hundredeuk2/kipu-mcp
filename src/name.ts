// The product name, in one place: every place the name shows up in code derives from here.
// package.json "name" and "bin" cannot import this file; test/structure.test.ts keeps them in sync.

/** Change this (and package.json) to rename everything. */
export const PRODUCT_NAME = "kipu";
export const VERSION = "0.2.3";

/** npm package name */
export const PACKAGE_NAME = "@hundredeuk2/kipu-mcp";
/** the server's name in the MCP Registry: package.json "mcpName" and server.json "name" (GitHub-verified namespace) */
export const REGISTRY_NAME = `io.github.${PACKAGE_NAME.slice(1, PACKAGE_NAME.indexOf("/"))}/${PACKAGE_NAME.slice(PACKAGE_NAME.indexOf("/") + 1)}`;
/** CLI command */
export const CLI_NAME = PRODUCT_NAME;
/** stdio MCP server command */
export const MCP_BIN_NAME = `${PRODUCT_NAME}-mcp`;
/** name the MCP server reports to clients */
export const MCP_SERVER_NAME = PRODUCT_NAME;
/** store folder at the repository root */
export const STORE_DIR = `.${PRODUCT_NAME}`;
/** commit trailer that names the work a commit serves, e.g. `<Name>-Work: <id>` */
export const WORK_TRAILER = `${PRODUCT_NAME.charAt(0).toUpperCase()}${PRODUCT_NAME.slice(1)}-Work`;
/** prefix for environment variables, e.g. KIPU_ROOT */
export const ENV_PREFIX = PRODUCT_NAME.toUpperCase().replace(/[^A-Z0-9]/g, "_");

export const ENV_ROOT = `${ENV_PREFIX}_ROOT`;
export const ENV_CLIENT = `${ENV_PREFIX}_CLIENT`;
