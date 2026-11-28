// The product name, in one place: every place the name shows up in code derives from here.
// package.json "name" and "bin" cannot import this file; test/structure.test.ts keeps them in sync.

/** Change this (and package.json) to rename everything. */
export const PRODUCT_NAME = "kipu";
export const VERSION = "0.0.0";

/** npm package name */
export const PACKAGE_NAME = "@hundredeuk2/kipu-mcp";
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
/** folder for the live view server's address and token (default: a temp folder) */
export const ENV_LIVE_DIR = `${ENV_PREFIX}_LIVE_DIR`;
/** port the live view server tries first */
export const ENV_VIEW_PORT = `${ENV_PREFIX}_VIEW_PORT`;
/** "1": `view` never opens a browser, it only prints the address (tests, remote shells) */
export const ENV_NO_BROWSER = `${ENV_PREFIX}_NO_BROWSER`;
