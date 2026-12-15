import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createProvider } from "./server/provider.js";

/** Register alongside the built-in provider so existing sessions keep their owner. */
export default function contribute(server: PluginServerContext) {
  server.registerProvider(createProvider());
  return () => {};
}
